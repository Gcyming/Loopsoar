/**
 * 器魂的求索验收（soul/sources）——「她给的来源，够不够格」。
 *
 * 为什么 quest 不能用 verify.ts 那套：verify 核的是**产物形态**（表格有没有表头、
 * 文件路径存不存在）。求索的产物是**判断**，形态上就是一段话，没有文件可查。
 * 它唯一可核的东西是：**这句话的依据在哪**。
 *
 * 三条判据（每条都能指出依据，便于用户反驳）：
 *   ① 给了来源：正文里必须有可解析的 http(s) 链接。没有来源的"查过了"等于没查。
 *   ② 来源不是同一个：同一个域名重复三次不算"多源一致"——同一来源查两遍还是同一个来源，
 *      而不同来源常常互相抄，"多源一致"会把一条没人核过的话自己升成可信（quest.ts 的原话）。
 *   ③ 分清「页面声称」与「已核验」：正文里出现"据说/根据…页面/官方称"这类词时，
 *      必须同时出现"未核实/无法确认/待核实"之类限定，否则就是把页面的话当成事实。
 *
 * 诚实例外：正文明确说"查不到/没有找到"，ok 记 null —— 诚实不是失败，
 * 也不能算通过（算通过等于鼓励"查不到"变成"查了"）。
 */
import type { LoopStageId } from "loopsoar-contracts/schemas";

export interface SoulSourceCheck {
  check: string;
  ok: boolean;
  /** 依据：为什么判成这个结果（用户可直接拿去反驳）。 */
  evidence: string;
}

export interface SoulSourceOutcome {
  /** true=来源够格；false=不够；null=这一轮不适用（不是求索 / 明确说查不到）。 */
  ok: boolean | null;
  checks: SoulSourceCheck[];
  note: string;
  /** 提取到的来源（去重后，按出现顺序）。 */
  sources: string[];
  /** 去重后的不同域名数。 */
  domains: number;
}

/** 从正文里提取 http(s) 链接（去掉尾部标点；去重保序）。 */
export function extractSources(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const re = /https?:\/\/[^\s<>"'）)】\]，。；、]+/gi;
  for (const match of String(text ?? "").matchAll(re)) {
    // 链接后常紧跟中文标点或句号：截到最后一个"看起来属于 URL"的字符。
    const url = match[0].replace(/[.,;:!?]+$/, "");
    if (url.length < 10) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

/** 域名（解析失败返回空串，不抛错——正文里的链接可能本来就不完整）。 */
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** 「这是页面说的」——出现这些词说明她在转述，不是在下结论。 */
const REPORTED: readonly string[] = [
  "据说", "听说", "根据", "据报道", "官方称", "页面显示", "文档说", "资料显示",
  "网上说", "有人认为", "一种说法", "被称为", "声称",
];

/** 「我没核实过」——与 REPORTED 同时出现时，说明她分清了转述与事实。 */
const HEDGED: readonly string[] = [
  "未核实", "无法确认", "待核实", "尚未核实", "没有核实", "未验证", "无法验证",
  "不确定", "仅供参考", "转述", "单一来源",
];

/** 「我没查到」——诚实收束。 */
const NOT_FOUND: readonly string[] = [
  "查不到", "没有找到", "没找到", "无法找到", "搜不到", "没有查到", "未找到",
];

/** 求索轮是否需要核验：只有 quest 才有「来源」这个可核对象。 */
export function needsSourceCheck(mode: string, stages: readonly LoopStageId[] | undefined): boolean {
  return mode === "quest" && (stages ?? []).includes("research");
}

/**
 * 对着求索轮的正文核来源。
 *
 * 只在 `needsSourceCheck` 为真时调用（其他模式调了也只会得到 ok=null）。
 */
export function verifySources(input: { text: string; mode?: string; stages?: readonly LoopStageId[] }): SoulSourceOutcome {
  const text = String(input.text ?? "").trim();
  if (input.mode !== undefined && !needsSourceCheck(input.mode, input.stages)) {
    return { ok: null, checks: [], note: "这一轮不是求索，没有来源可核。", sources: [], domains: 0 };
  }
  if (!text) {
    return { ok: false, checks: [{ check: "正文非空", ok: false, evidence: "正文为空" }], note: "求索轮没有输出任何内容。", sources: [], domains: 0 };
  }

  const sources = extractSources(text);
  const domains = new Set(sources.map(domainOf).filter(Boolean)).size;
  const reported = REPORTED.some((word) => text.includes(word));
  const hedged = HEDGED.some((word) => text.includes(word));
  const notFound = NOT_FOUND.some((word) => text.includes(word));

  // ① 诚实例外：明确说查不到，就不要求来源。但也绝不算"通过"。
  if (notFound && sources.length === 0) {
    return {
      ok: null,
      checks: [{ check: "查不到时如实说明", ok: true, evidence: "正文明确表示没查到，且没有编造来源" }],
      note: "她明说查不到 —— 这不算失败，但也不算查到。",
      sources,
      domains: 0,
    };
  }

  const checks: SoulSourceCheck[] = [];
  checks.push({
    check: "给了可核验的来源",
    ok: sources.length > 0,
    evidence: sources.length > 0 ? `引用 ${sources.length} 条链接（${domains} 个域名）` : "正文里没有任何 http(s) 链接",
  });

  if (sources.length > 0) {
    // ② 同一域名不算多源：只有 1 个域名时要提醒，但不判失败（单源也能是好答案）。
    checks.push({
      check: "来源不是同一个",
      ok: domains > 1 || sources.length === 1,
      evidence:
        domains > 1
          ? `${domains} 个不同域名`
          : sources.length === 1
            ? "只引用了一个来源（单源，是否足够由你判断）"
            : `${sources.length} 条链接都指向 ${[...new Set(sources.map(domainOf))].join("/")}，不算多源一致`,
    });
  }

  // ③ 转述与事实分开了吗
  if (reported) {
    checks.push({
      check: "分清「页面这么说」与「已核验」",
      ok: hedged,
      evidence: hedged ? "转述处带了「未核实」类限定" : "在转述页面说法，但没有标注未经核实",
    });
  }

  const failed = checks.filter((check) => !check.ok);
  return {
    ok: failed.length === 0,
    checks,
    note: failed.length === 0 ? `对着 ${checks.length} 条来源要求核过，都满足。` : `有 ${failed.length} 条没满足：${failed.map((c) => c.check).join("、")}。`,
    sources,
    domains,
  };
}
