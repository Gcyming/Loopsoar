/**
 * 检索饱和检测（"转圈搜"的根治）。
 *
 * 真机症状：让它查一个问题，它换着说法搜五六轮，中间一个结论都不给。
 *
 * 为什么现有的两道防线都没拦住：
 *   · **无进度检测**只看"这一轮有没有成功的工具调用"。搜到了东西（哪怕全是同一批站点）
 *     就算有进度，于是计数永远清零，循环一路跑到 maxRounds；
 *   · **防循环守卫**按"工具名 + 完整参数"计数。换个说法再搜一次 = 全新 key，
 *     它完全看不见 —— 而这恰恰是模型最常做的事。
 *
 * 这里补的是"信息增量"这一维：同一批 URL 反复返回、或换句话问同一件事，都算**没进展**。
 * 阈值触发后由 tool_loop 注入"停止检索、立即作答"的指令，并封掉检索类工具。
 *
 * 纯逻辑、零依赖，可直接单测。
 */

/** 算作"检索"的工具：只有它们参与饱和判定（写文件、跑命令不算）。 */
export const RESEARCH_TOOLS: ReadonlySet<string> = new Set(["web_search", "web_fetch"]);

export type ResearchVerdict = "not-research" | "fresh" | "repeat-query" | "repeat-result";

export interface ResearchObservation {
  verdict: ResearchVerdict;
  /** 与哪次历史查询重复（repeat-query 时有值）。 */
  similarTo?: string;
  /** 连续无信息增量的次数（含本次）。 */
  unproductive: number;
}

export interface ResearchSaturationOptions {
  /** 两次查询的词集合相似度达到多少算"换句话问同一件事"。默认 0.8。 */
  nearDuplicateRatio?: number;
  /** 连续多少次无增量后建议停止。默认 2。 */
  stopAfter?: number;
}

/** 抽出查询文本：web_search 用 query，web_fetch 用 url（取路径主体当"标签"）。 */
function queryTextOf(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const record = args as Record<string, unknown>;
  const raw = record.query ?? record.url ?? record.q ?? "";
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * 词集合：拉丁词按 2 字以上切，中文按**二元组**切。
 *
 * 中文没有空格，按词切需要分词器；二元组在这里够用且零依赖——
 * "二分查找 时间复杂度" 与 "二分搜索 时间复杂度" 会共享 "时间/间复/复杂/杂度" 四个二元组，
 * 相似度落在 0.7 左右，正好能被判成"同一件事"。
 */
export function tokenSet(text: string): Set<string> {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const match of lower.matchAll(/[a-z0-9]{2,}/g)) out.add(match[0]);
  const cjk = lower.replace(/[^\u4e00-\u9fa5]+/g, " ");
  for (const run of cjk.split(" ")) {
    if (!run) continue;
    if (run.length === 1) out.add(run);
    for (let i = 0; i + 1 < run.length; i += 1) out.add(run.slice(i, i + 2));
  }
  return out;
}

/**
 * 相似度：短的当"核心"，看它有多少被长的覆盖（overlap coefficient）。
 *
 * 为什么不用 Jaccard：用户与模型常做的是「同一句话多加几个字」，
 * 「二分查找 时间复杂度」vs「二分查找 时间复杂度是多少」在 Jaccard 下只有 0.78 左右，
 * 会被当成新问题——而这恰恰是它绕圈子的典型形态。覆盖率对"加词"不敏感。
 *
 * 但要防反例：两三字的短查询会被任何长句完全包含（"二分" ⊂ 任何含二分的句子）。
 * 所以短集合少于 3 个 token 时退回 Jaccard，避免误杀。
 */
export function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  const smallest = Math.min(a.size, b.size);
  if (smallest < 3) {
    const union = a.size + b.size - shared;
    return union === 0 ? 0 : shared / union;
  }
  return shared / smallest;
}

/**
 * 结果指纹：优先用"返回了哪些站点"，没有 URL 时退回正文前 300 字。
 *
 * 为什么用 URL 集合而不是全文：搜索结果正文里的时间戳、序号、广告语每次都不一样，
 * 按全文比对会把"同一批结果"误判成"新信息"。用户真正关心的是"有没有新来源"。
 */
export function resultFingerprint(text: string): string {
  const urls = [...(text ?? "").matchAll(/https?:\/\/[^\s"'<>)\]]+/g)]
    .map((match) => match[0].replace(/[),.;]+$/, ""))
    .filter((url) => !/\/(?:search|s)\?/.test(url));
  if (urls.length >= 2) return [...new Set(urls)].sort().join("|");
  return (text ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
}

/** 检索饱和跟踪器：喂进每次检索的查询与结果，得到"这次有没有带来新信息"。 */
export class ResearchSaturation {
  private readonly nearDuplicateRatio: number;
  private readonly stopAfter: number;
  /** 历史查询（原文 + 词集合），用于判"换句话问同一件事"。 */
  private readonly queries: { text: string; tokens: Set<string> }[] = [];
  /** 历史结果指纹，用于判"又是同一批站点"。 */
  private readonly fingerprints = new Set<string>();
  private unproductive = 0;

  constructor(options: ResearchSaturationOptions = {}) {
    this.nearDuplicateRatio = Math.min(1, Math.max(0.5, options.nearDuplicateRatio ?? 0.8));
    this.stopAfter = Math.max(1, Math.floor(options.stopAfter ?? 2));
  }

  observe(toolName: string, args: unknown, resultText: string): ResearchObservation {
    if (!RESEARCH_TOOLS.has(toolName)) {
      return { verdict: "not-research", unproductive: this.unproductive };
    }
    const text = queryTextOf(args);
    const tokens = tokenSet(text);

    // ① 换句话问同一件事：词集合高度重合
    let best: { text: string; score: number } | null = null;
    for (const previous of this.queries) {
      const score = similarity(tokens, previous.tokens);
      if (!best || score > best.score) best = { text: previous.text, score };
    }
    if (best && best.score >= this.nearDuplicateRatio) {
      this.unproductive += 1;
      return { verdict: "repeat-query", similarTo: best.text, unproductive: this.unproductive };
    }

    // ② 查询是新的，但结果还是同一批来源
    const fingerprint = resultFingerprint(resultText);
    if (fingerprint.length > 0 && this.fingerprints.has(fingerprint)) {
      this.queries.push({ text, tokens });
      this.unproductive += 1;
      return { verdict: "repeat-result", unproductive: this.unproductive };
    }

    // ③ 真·新信息：记账并清零连击
    this.queries.push({ text, tokens });
    if (fingerprint.length > 0) this.fingerprints.add(fingerprint);
    this.unproductive = 0;
    return { verdict: "fresh", unproductive: 0 };
  }

  /** 是否已经该停止检索了（连续无增量达到阈值）。 */
  shouldStop(): boolean {
    return this.unproductive >= this.stopAfter;
  }

  streak(): number {
    return this.unproductive;
  }
}

/** 饱和后注入给模型的指令（要说清"为什么停"和"下一步做什么"）。 */
export function saturationDirective(streak: number, lastVerdict: ResearchVerdict): string {
  const reason =
    lastVerdict === "repeat-query"
      ? "你刚才的检索与之前的查询几乎是同一个问题"
      : lastVerdict === "repeat-result"
        ? "这次检索返回的来源与之前完全相同"
        : "检索已经连续多轮没有带来新信息";
  return [
    `（系统提示）${reason}，已连续 ${streak} 次没有信息增量。`,
    "请**立即停止检索**，用已经拿到的信息直接回答用户的问题：",
    "1) 明确写出你掌握的结论与依据来源；",
    "2) 对确实没查到的部分，如实说明「没查到」以及你尝试过的查询；",
    "3) 不要再发起搜索或抓取——检索类工具已在本轮关闭。",
  ].join("\n");
}
