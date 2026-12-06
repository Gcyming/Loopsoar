/**
 * 器魂的求索编排（soul/quest）——她"不懂就去问"的那一半。
 *
 * 分工（这是关键，别越界）：
 *   · 她负责**问什么**：从自己的未知账本（unknown_pool / 求索队列 / 自我挂起）里挑出
 *     值得查的缺口，写成一条具体的「要查 X」。
 *   · 器负责**怎么查**：web_search / web_fetch / 借来的 LLM / 记忆检索。
 *   · 答案回流后由 `acceptAnswer` 粗判够不够，够就 teach 回去成为她的阅历。
 *
 * 为什么不在 Python 里做：她原来的求索只会查一个百科 API，还只能传一个裸词。
 * 接进 Loopsoar 之后她能用的锋刃不止一条——但那属于**器的能力**，
 * 编排必须在 TS 侧，才能拿到 `ctx.executeTool` 与 `ctx.llm`。
 *
 * 纯逻辑、零 IO：执行器由调用方注入。
 */
import type { SoulDecision } from "./decide.js";

/** 一条待查的缺口。 */
export interface SoulKnowledgeQuery {
  /** 要查的对象（她已经过滤过碎片；这边不再猜词）。 */
  term: string;
  /** 原始问题，用于给模型/检索提供语境。 */
  question: string;
  /** 一句话：到底要查什么。执行方据此选工具与提示词。 */
  hint: string;
  /** 建议优先用哪一路；执行方可以无视（能力不具备时降级）。 */
  prefer: "web" | "llm";
  /** 这个缺口从哪来：四源语义不同，报告里不能混。 */
  origin: "unknown_term" | "quest_question" | "self_want" | "unverified_belief";
  /** 原始优先级（她自己排的），0–1。 */
  priority: number;
  /**
   * 这一条**不该去查**，该去找人对一下——只有 unverified_belief 会带。
   *
   * 为什么单列：她缺的不是资料，是「这条说法到底对不对」。
   * 同一个源查第二遍还是同一个源，查得越多越会错得自洽。
   * 执行方看到它就该**问用户**，而不是再发一次 web_search。
   */
  askUser?: boolean;
  /** 那条待验证信念的 id（回填时用来对上号）。 */
  beliefId?: string;
  /** 这条说法最初是从哪听来的（给用户提供判断依据）。 */
  heardFrom?: string;
}

/** 一次查询的结果。 */
export interface SoulKnowledgeAnswer {
  term: string;
  question: string;
  answer: string;
  source: "web" | "llm" | "memory";
  /** 0–1；执行方自评，未评时给 0.5。 */
  confidence: number;
  note?: string;
}

/** 未知账本的输入（与 /chuya/gaps 的返回同形）。 */
export interface SoulGaps {
  unknown_terms?: { term: string; count: number; source: string }[];
  quest_questions?: { question: string; source: string; priority?: number; status?: string }[];
  self_wants?: { question: string; why?: string; source?: string; attempts?: number }[];
  /**
   * 听来但没人作保的说法。语义与前三条**不同**：那不是"我不知道"，
   * 是"我听说 X，但没人替它作保"。前三条该去查，这一条该去问人。
   */
  unverified_beliefs?: {
    belief_id?: string;
    claim?: string;
    subject?: string;
    verb?: string;
    object?: string;
    source?: string;
    url?: string;
    confidence?: number;
    turn?: number;
  }[];
}

/**
 * 判断一个词值不值得拿去查。
 *
 * 为什么要在这一层再挡一次：Python 侧已经在入口过滤，但账本里可能还留着
 * 历史遗留的碎片（「求索模」「你只」）。查它们必然空手，还白烧一次网络或模型调用。
 */
/** 谓词性字：以它们开头且很短的片段，多半是截断，不是可查的东西。 */
const PREDICATE_HEAD = /^[飞跑叫游亮湿热冷大小高长跳唱吃喝睡哭笑走来看去有在是不没很太说想要能会可敢该让把被给对为用从向往到]/;

export function worthQuerying(term: string): boolean {
  const t = (term ?? "").trim();
  if (t.length < 2 || t.length > 8) return false;
  // 纯代词/助词/副词拼起来的不是东西
  if (/^[你我他她它们的了着过吗呢吧啊呀哦很太都就才也还又再没不]+$/.test(t)) return false;
  // 语气短语不是实体
  if (/(喜欢这|这两句|那两句|这句|那句|是啊|对吧|是吧|好吧|算了)/.test(t)) return false;
  // 谓词性单字打头且很短（「说英语」「有中文」这类截断）
  if (t.length <= 3 && PREDICATE_HEAD.test(t)) return false;
  return true;
}

/** 形容词/状态词：单独出现时不是「东西」，查它没有意义。 */
const ADJECTIVAL = new Set([
  "漂亮", "好看", "美丽", "重要", "危险", "寒冷", "炎热", "安静", "热闹",
  "开心", "难过", "着急", "紧张", "奇怪", "复杂", "简单", "容易", "困难",
  "干净", "好吃", "好喝", "好玩", "有意思", "无聊",
]);

/**
 * 从缺口里判断"该问谁"。
 *
 * 判据很朴素但可解释：
 *   · 问"是什么/有什么用/从哪里来"这类**事实性**问题 → 先查资料（web）
 *   · 问"为什么/怎么/你觉得"这类**需要解释或判断**的问题 → 问模型（llm）
 *   · 她在语用/情感上卡住（question 里没有实体）→ 不该走这条路（由调用方处置）
 */
export function preferSource(question: string): "web" | "llm" {
  const q = question ?? "";
  if (/(为什么|怎么会|如何|怎么|你觉得|应该|建议|有没有可能)/.test(q)) return "llm";
  return "web";
}

/** 把缺口转成可执行查询；顺手挡掉碎片与重复。 */
export function planQueries(gaps: SoulGaps, limit = 6): SoulKnowledgeQuery[] {
  const out: SoulKnowledgeQuery[] = [];
  const seen = new Set<string>();

  const push = (
    term: string,
    question: string,
    origin: SoulKnowledgeQuery["origin"],
    priority: number,
  ): void => {
    const t = (term ?? "").trim();
    if (!t || seen.has(t)) return;
    if (!worthQuerying(t) || ADJECTIVAL.has(t)) return;
    seen.add(t);
    out.push({
      term: t,
      question: question || `${t}是什么`,
      hint: hintFor(t, question),
      prefer: preferSource(question),
      origin,
      priority,
    });
  };

  for (const item of gaps.unknown_terms ?? []) {
    push(item.term, `${item.term}是什么`, "unknown_term", 0.6 + Math.min(0.3, (item.count ?? 1) * 0.05));
  }
  for (const item of gaps.quest_questions ?? []) {
    if (item.status && item.status !== "pending" && item.status !== "waiting") continue;
    const term = termOf(item.question ?? "");
    push(term, item.question ?? "", "quest_question", item.priority ?? 0.7);
  }
  for (const item of gaps.self_wants ?? []) {
    const term = termOf(item.question ?? "");
    push(term, item.question ?? "", "self_want", 0.5 + Math.min(0.2, (item.attempts ?? 0) * 0.05));
  }

  // 待验证的说法单独走一条路：**不查、去问人**。
  //
  // 它不进上面那个 push（push 会把 prefer 设成 web/llm），因为去查是错的：
  // 她缺的不是资料，是「这条对不对」。同一个源查两遍还是同一个源；
  // 去问别的地方还会多出一堆互相抄的"证据"，让一条没验证的话
  // 靠"多源一致"自己升成 confirmed——那是自洽陷阱的另一种形态。
  for (const item of gaps.unverified_beliefs ?? []) {
    const claim = (item.claim ?? "").trim();
    const term = (item.subject ?? "").trim();
    if (!term || seen.has(term)) continue;
    if (!worthQuerying(term) || ADJECTIVAL.has(term)) continue;
    seen.add(term);
    out.push({
      term,
      question: claim || `${term}是什么`,
      hint: `问用户：${claim || term}这个说法对不对（是「${item.source || "某处"}」说的，没人替它作保）`,
      prefer: "llm",
      origin: "unverified_belief",
      // 比前三条都高：她手上有一条可能错的说法比"完全不知道"更危险——
      // 不知道就不会乱用，错信了会拿去推。
      priority: 0.9,
      askUser: true,
      beliefId: item.belief_id,
      heardFrom: item.source,
    });
  }

  out.sort((a, b) => b.priority - a.priority || a.term.localeCompare(b.term));
  return out.slice(0, limit);
}

/** 从一句话里挑出要查的词：优先取问号前最靠前的名词性片段。 */
export function termOf(question: string): string {
  const q = (question ?? "").trim();
  if (!q) return "";
  // 「X 会不会 / 能不能 / 该不该 …」→ X（先剥情态，否则会把整个谓语当词）
  const m0 = q.match(/^[「『"']?([^\s，。？?！!、；;：:「」『』"']{2,10})[」』"']?\s*(会不会|能不能|该不该|要不要|有没有|是不是)/);
  if (m0) return m0[1];
  // 「X 是什么 / X 为什么…」→ X
  const m = q.match(/^[「『"']?([^\s，。？?！!、；;：:「」『』"']{2,10})[」』"']?\s*(是什么|为什么|怎么样|有什么用|从哪里来|是什么样)/);
  if (m) return m[1];
  // 「X 会/能/要 + 谓语 + 吗」这类是非问 → X（剥掉整个谓语，否则会把「萤火虫会发光」当一个词）
  const m1 = q.match(/^[「『"']?([^\s，。？?！!、；;：:「」『』"']{2,8})[」』"']?\s*(?:会|能|要|想|是|有|在|喜欢|吃|喝|需要|害怕|记得)[^\s，。？?！!、；;：:]{0,8}\s*(?:吗|呢|？|\?)/);
  if (m1) return m1[1];
  // 「… 的 X」→ X
  const m2 = q.match(/([^\s，。？?！!、；;：:]{2,8})(是什么|为什么|有什么用)$/);
  if (m2) return m2[1];
  // 兜底：去掉疑问词与情态词后的最长片段
  const cleaned = q
    .replace(/(会不会|能不能|该不该|要不要|有没有|是不是)/g, "")
    .replace(/(是什么|为什么|怎么样|有什么用|从哪里来|吗|呢|？|\?)/g, "")
    .trim();
  return cleaned.length >= 2 && cleaned.length <= 8 ? cleaned : "";
}

/** 给执行方一句人话：到底要查什么。 */
function hintFor(term: string, question: string): string {
  if (!question) return `${term} 是什么`;
  if (question.includes("为什么")) return `${term} 为什么会这样（要原因，不要同义改写）`;
  if (question.includes("有什么用")) return `${term} 有什么用`;
  if (question.includes("从哪里来")) return `${term} 的来源`;
  if (question.includes("会不会") || question.includes("能不能")) return `${term} 能不能这样`;
  return `${term} 是什么`;
}

/**
 * 答案够不够？——粗判，宁可判"不够"也不冒充。
 *
 * 三条最低要求（任何一条不过就返回 false）：
 *   ① 非空且有实质内容（不是「我不知道」这类空话）
 *   ② 提到了要查的那个词（否则答非所问）
 *   ③ 不是把问题原样复述回来
 */
export function acceptAnswer(query: SoulKnowledgeQuery, answer: SoulKnowledgeAnswer): boolean {
  const a = (answer.answer ?? "").trim();
  if (a.length < 6) return false;
  if (/(不知道|无法回答|没有找到|抱歉|对不起)/.test(a.slice(0, 12))) return false;
  if (!a.includes(query.term)) return false;
  if (a.replace(/\s/g, "") === query.question.replace(/\s/g, "")) return false;
  return true;
}

/**
 * 这一轮要记进缺口账本的词。
 *
 * 优先用排好的查询；**账本还空着时退回本轮自己的问题**——这是账本的入口。
 *
 * 为什么必须有这个回落：`planQueries` 只从账本取词，账本空 → 没词 → 收尾没 term 可记 →
 * 账本永远空。整套闭环"通了但永远不启动"，看起来在跑，其实一次都不会触发。
 */
export function questEntryTerms(planned: readonly string[], message: string): string[] {
  const fromPlan = planned.map((term) => (term ?? "").trim()).filter(Boolean);
  if (fromPlan.length > 0) return fromPlan;
  const own = termOf(message);
  return own && worthQuerying(own) ? [own] : [];
}

/**
 * 这一轮该不该去求索。
 *
 * 与 `decide()` 的 quest 模式呼应：`delegate`（要干活）不顺手查资料，
 * `companion`（闲聊）不查，只有 `quest` 与"她答不上来"时才查。
 */
export function shouldQuest(decision: SoulDecision | null, answeredFromMemory: boolean): boolean {
  if (answeredFromMemory) return false;
  if (!decision) return false;
  return decision.mode === "quest";
}

/**
 * 求索轮要说给执行方听的那句话（注入 volatile 段）。
 *
 * 为什么需要它：`quest` 模式的工具面已经包含 research 两把锋刃，
 * 但模型看不见"这一轮为什么给我这两把"——它会凭自己的记忆直接答，
 * 于是"她去查了"变成"她说她查过"。这段指令把意图说清楚，
 * 并要求**结论必须带可核验来源**，查不到就如实说查不到。
 *
 * 三条硬要求（与 session.ts 的 HONESTY_PROTOCOL 一致）：
 *   ① 先查再答，不许凭记忆补全
 *   ② 区分「页面声称」与「已核验事实」
 *   ③ 查不到就说查不到，不要用一个像样的答案填空
 */
export function questDirective(queries: SoulKnowledgeQuery[]): string {
  // 三条要求只有一份（两个分支共用），否则"通用版"与"具体版"会慢慢漂移，
  // 用户看到的纪律就会取决于是否注入了账本——那是不该有的差异。
  const rules = [
    "要求：",
    "· 先查再答：用 web_search / web_fetch 找到可核验的来源，不要凭记忆补全。",
    "· 查不到、或需要另一种理解时，可以问模型：delegate_research 起一个只读子代理，它有自己的上下文与推理。",
    "  它给的是「另一个模型的判断」，不是来源——引用时必须标明是模型说法，不能当成已核验事实。",
    "· 区分「页面这么说」与「已核验」；来源要给出来。",
    "· 查不到就说查不到，不要用一个像样的答案填空。",
  ];
  // 待验证的说法是另一套要求：不许去查，要问人。
  // 去查反而更糟——同一来源查两遍还是同一个来源，不同来源还常常互相抄，
  // 于是"多源一致"会把一条没人核过的话自己升成可信。
  const ask = queries.filter((q) => q.askUser);
  const look = queries.filter((q) => !q.askUser);
  if (queries.length === 0) {
    return [
      "【求索】这一轮是在补一个知识缺口，不是闲聊。",
      "先用可检索的手段把事实查清，再回答。",
      ...rules,
    ].join("\n");
  }
  const parts: string[] = [];
  if (look.length > 0) {
    parts.push("【求索】这一轮要补的是这些具体的知识缺口：");
    parts.push(...look.map((q, i) => `${i + 1}. ${q.hint}（原问：${q.question}）`));
    parts.push("");
    parts.push(...rules);
  }
  if (ask.length > 0) {
    parts.push("");
    parts.push("【该问人，不该去查】她心里有几条「听来的说法」，没人替它作保：");
    parts.push(...ask.map((q, i) =>
      `${i + 1}. ${q.question}${q.heardFrom ? `（${q.heardFrom}这么写）` : ""}`));
    parts.push("");
    parts.push("要求：");
    parts.push("· 这几条不要再拿 web_search 去「验证」：同一个源查两遍还是同一个源，"
      + "不同来源常常互相抄，「多源一致」会把没人核过的话自己升成可信。");
    parts.push("· 把她说不准的那句原话摆出来，问用户「是不是这样」。");
    parts.push("· 用户确认了才算她知道；用户说不对，就把那条扔掉并记住错在哪。");
  }
  return parts.join("\n");
}

