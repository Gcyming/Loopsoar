/**
 * 器魂的「实践」层：让解释器当第三者。
 *
 * ## 为什么器魂需要这一层
 *
 * 前四件（decide / verify / plan / quest）合起来仍然缺一个人：
 *
 *   · `verify`    能对着标准核成败 —— 但标准是用户或她自己写的
 *   · `quest`     能去查、能问人 —— 但查到的与听到的都是「别人这么说」
 *   · `decide`    能定意向 —— 那是意志，不是判断
 *   · `guardianship`（Python 侧）能称依据的分量 —— 但用户也会错
 *
 * 缺的那个是：**能说「你错了」而且不带立场的东西**。
 *
 * 解释器就是那个人。它不听理由、不看是谁说的、不参与争论——
 * 给输入，返回 True / False / 异常 / 测试失败。它没有权威，
 * 只是**世界的阻力在代码世界里的对应物**。
 *
 * ## 核心命题（2026-11-30 那一轮定的）
 *
 * 「教她工程语言、用语法对错代替现实感受」只对了一半：
 * 语法正确的代码完全可以算错世界（`if penguin: flies = True` 完全合法）。
 * 真正能当第三者的不是语法检查，是**运行结果**。
 *
 * 而常理不能直接变成代码，中间必须经过**外生的场景卡**：
 *
 *   她写一条「可观测特征 → 结论」的规则（CHX）→ 解释器在卡上求值 →
 *   代码把预测与卡上外生的 expected 比对 → 判定档位（不由她叙述）
 *
 * 缺了「外生」这一条，整套机制就退化成循环论证：
 * 她用自己出题、用自己答题、用自己的叙述判分。
 *
 * ## 四根桩子（缺一根整套就废）
 *
 * 1. `syntaxOk` 与 `semanticVerified` 分开存 —— 语法通过不等于世界为真。
 * 2. `expected` 必须外生；规则里只能读 `features`，读不到结论本身。
 * 3. `holdout` 留出样本：只在见过的情况上通过，判 `partial` 而非 `verified`。
 * 4. 纯函数求值，无 `eval`／无 IO／无属性访问；执行权限始终留在宿主手里。
 *
 * ## 这一层在 Loopsoar 的定位
 *
 * 与 `decide`／`verify`／`plan` 同级：纯逻辑、零 IO、零 Electron。
 * **它只产出「要跑什么」与「跑出来是什么」，不自己跑。**
 * 真要在目标机子上执行代码，走的是原有工具通道与权限链——
 * 器魂不绕过任何权限判定，也不伪造工具调用。
 */

/** 受限表达式语言的语法／安全错误。和业务错误分开，便于上层区分「写错了」与「跑不了」。 */
export class ChxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChxError";
  }
}

/** 白名单谓词：每个恰好两个参数。加谓词要同步改这里与 `_eval`，别在别处散着判。 */
export const CHX_ATOMS = ["has", "can", "is", "lives", "happens"] as const;
export type ChxAtom = (typeof CHX_ATOMS)[number];

const LITERALS: Record<string, boolean | null> = {
  true: true,
  false: false,
  unknown: null,
};

// ---------------------------------------------------------------- 解析

type Node =
  | { k: "lit"; v: boolean | null }
  | { k: "atom"; name: string; args: string[] }
  | { k: "not"; a: Node }
  | { k: "and" | "or"; a: Node; b: Node }
  | { k: "if"; c: Node; a: Node; b: Node };

/**
 * 词法：标识符 / 数字 / 括号逗号。
 *
 * 允许任意非分隔符字符（含中文）：规则要引用**数据里的真实取值**，
 * 而用户的数据几乎全是中文（`is(city,上海)`）。只认 ASCII 标识符时，
 * 这些规则会在词法阶段就报"不认识的符号"，等于中文数据无法被验证。
 */
const TOKEN = /\s*([^\s(),]+|[(),])/y;

function tokenize(expr: string): string[] {
  const out: string[] = [];
  const s = String(expr ?? "");
  let pos = 0;
  while (pos < s.length) {
    TOKEN.lastIndex = pos;
    const m = TOKEN.exec(s);
    if (!m) {
      if (!s.slice(pos).trim()) break;
      throw new ChxError("不认识的符号：" + JSON.stringify(s.slice(pos, pos + 12)));
    }
    out.push(m[1]!);
    pos = TOKEN.lastIndex;
  }
  return out;
}

class Parser {
  private i = 0;
  constructor(private readonly toks: string[]) {}

  private peek(): string | undefined {
    return this.toks[this.i];
  }

  private take(): string {
    const t = this.toks[this.i];
    if (t === undefined) throw new ChxError("表达式不完整");
    this.i += 1;
    return t;
  }

  private expect(want: string): void {
    const t = this.take();
    if (t !== want) throw new ChxError(`期望 ${want}，得到 ${t}`);
  }

  parse(): Node {
    const node = this.expr();
    if (this.peek() !== undefined) throw new ChxError("多余的内容：" + this.peek());
    return node;
  }

  private expr(): Node {
    const t = this.take();
    if (t in LITERALS) return { k: "lit", v: LITERALS[t]! };
    if (t === "not" || t === "and" || t === "or" || t === "if") {
      this.expect("(");
      const args: Node[] = [];
      if (this.peek() !== ")") {
        args.push(this.expr());
        while (this.peek() === ",") {
          this.take();
          args.push(this.expr());
        }
      }
      this.expect(")");
      const need = t === "not" ? 1 : t === "if" ? 3 : 2;
      if (args.length !== need) throw new ChxError(`${t} 需要 ${need} 个参数`);
      if (t === "not") return { k: "not", a: args[0]! };
      if (t === "if") return { k: "if", c: args[0]!, a: args[1]!, b: args[2]! };
      return { k: t, a: args[0]!, b: args[1]! };
    }
    if (/^[A-Za-z_][A-Za-z_0-9]*$/.test(t) && this.peek() === "(") {
      this.take();
      const args: string[] = [];
      if (this.peek() !== ")") {
        args.push(this.atom());
        while (this.peek() === ",") {
          this.take();
          args.push(this.atom());
        }
      }
      this.expect(")");
      if (!(CHX_ATOMS as readonly string[]).includes(t)) {
        throw new ChxError("不允许的谓词：" + t);
      }
      if (args.length !== 2) throw new ChxError(`${t} 需要 2 个参数`);
      return { k: "atom", name: t, args };
    }
    throw new ChxError("不认识的表达式：" + t);
  }

  private atom(): string {
    const t = this.take();
    /**
     * 参数是"取值"而不是"标识符"：数据里的值常常是中文（`is(city,上海)`），
     * 只认 ASCII 标识符会让中文数据完全没法验证。
     *
     * 但**点号与双下划线必须拒**：`subject.__class__` 这类是在探属性链，
     * 求值器虽然只查 features 表（不会真去访问对象），可一旦将来有人把
     * "没有就用反射兜底"加进来，这里就成了任意属性读取的入口。零容忍比事后审计便宜。
     */
    if (/^[(),]+$/.test(t)) throw new ChxError("参数不能是分隔符：" + t);
    if (t.includes(".") || t.includes("__")) throw new ChxError("参数不能含属性访问符：" + t);
    return t;
  }
}

/** 解析一条 CHX 规则。解析阶段的拒绝就是安全边界：属性访问／多语句／未知标识符全在这里挡。 */
export function parseChx(expr: string): Node {
  return new Parser(tokenize(expr)).parse();
}

// ---------------------------------------------------------------- 求值

function norm(s: string): string {
  return String(s ?? "").replace(/\s+/g, "");
}

/**
 * 三值求值（Kleene）：`true` / `false` / `null`（不知道）。
 *
 * 为什么必须是三值：条件缺失时说「假」会把「我不知道」变成「不是」——
 * 那是编造。三值逻辑让「不知道」一路传上来，最后由判定把它算成
 * `unavailable`，而不是算成反例。
 *
 * `subject` 是卡上的主角；规则里写 `subject` 就替换成它，一条规则因此可泛化到多张卡。
 */
export function evalChx(
  node: Node,
  features: Record<string, boolean>,
  subject?: string,
): boolean | null {
  switch (node.k) {
    case "lit":
      return node.v;
    case "atom": {
      const args = node.args.map((a) => (a === "subject" ? subject ?? "subject" : a));
      const key = norm(`${node.name}(${args.join(",")})`);
      const v = features[key];
      return v === undefined ? null : v;
    }
    case "not": {
      const v = evalChx(node.a, features, subject);
      return v === null ? null : !v;
    }
    case "and": {
      const a = evalChx(node.a, features, subject);
      const b = evalChx(node.b, features, subject);
      if (a === false || b === false) return false;
      return a === null || b === null ? null : true;
    }
    case "or": {
      const a = evalChx(node.a, features, subject);
      const b = evalChx(node.b, features, subject);
      if (a === true || b === true) return true;
      return a === null || b === null ? null : false;
    }
    case "if": {
      const c = evalChx(node.c, features, subject);
      if (c === null) return null;
      return c ? evalChx(node.a, features, subject) : evalChx(node.b, features, subject);
    }
  }
}

// ---------------------------------------------------------------- 场景卡

/**
 * 一张外生场景卡。
 *
 * `expected` 是**外部观测**给出的应当结果——它绝不能从她自己的记忆里取。
 * 卡从哪来，决定这张卡能顶多少用（见 `cardGate` 的 rank）。
 */
export interface PraxisCard {
  id: string;
  /** 规则里 `subject` 的绑定对象 */
  subject?: string;
  /** 从外部观测来的条件原子，键是规范化的 `pred(arg1,arg2)` */
  features: Record<string, boolean>;
  /** 这条假设在这张卡上应当得出的结果——必须外生 */
  expected: boolean;
  /** 是否留出样本。留出样本是「验真」的硬条件，只在训练卡上过只能算 partial */
  holdout?: boolean;
  /** 来源标记：声明这张卡是谁给的 */
  source?: string;
  /** 卡上问的是什么（如「飞」），用于出口时把方向说清楚 */
  query?: string;
  /**
   * 卡属于哪一层（physics / biology / math …）。
   * 规则声明 `layer` 时，只在该层的卡上跑、也只拿这一层做分母。
   */
  layer?: string;
}

export interface PraxisHypothesis {
  expr: string;
  why?: string;
  /**
   * 这条规则管哪一层。声明了就**只在该层的卡上跑**。
   *
   * 一层卡混在一起时，分母里全是无关的卡：生物规则最多覆盖 26%，
   * 永远过不了门槛，于是问生物问题只能拿到数学结论。
   */
  layer?: string;
}

export interface PraxisConfig {
  cards?: PraxisCard[];
  hypotheses?: (PraxisHypothesis | string)[];
  /** 中文名 → 卡上的 subject，例如 `企鹅 → penguin` */
  aliases?: Record<string, string>;
}

/**
 * 声明里出现这些词 → 这张卡是**她自己**的说法，不能当外生证据。
 *
 * 为什么必须拒收而不是降权：降权意味着「她的说法也有一点份量」，
 * 而循环论证的要害正是「自己也参与当裁判」。零容忍比打折干净。
 */
const SELF_SOURCE = /(her_?self|her_?own|her_?fact|her_?belief|initial|chuya|chuyа|self|own|初芽|她自己|自己的事实|自己的信念|自证)/i;

/** 允许的卡源，按可信度排。`expected` 是谁给的，决定这张卡能顶多少用。 */
export const SOURCE_RANK: Record<string, number> = {
  user_asserted: 3, // 用户亲手给的观测
  external_observation: 3, // 宿主从外部观测注入
  external_api: 2, // 从外部接口取的（可能过期／错）
  derived: 1, // 从别的东西推出来的，弱
  "": 1, // 没声明：收，但不能单独把规则升到 verified
};

export interface CardGate {
  ok: boolean;
  why: string;
  /** 0–3：这张卡能顶多少用 */
  rank: number;
}

/**
 * 一张卡能不能当外生证据。
 *
 * **宁可信度低也不信自证**：这是整层唯一一条硬拒收的规则。
 * 拒了不静默——调用方要把它记进 trace，将来才查得到「为什么这条规则没被验出来」。
 */
export function cardGate(card: PraxisCard | null | undefined): CardGate {
  if (!card || typeof card !== "object") return { ok: false, why: "不是一张卡", rank: 0 };
  const src = String(card.source ?? "").trim();
  if (src && SELF_SOURCE.test(src)) {
    return { ok: false, why: `卡源自她自己（${src}），自证不算验证`, rank: 0 };
  }
  if (card.expected !== true && card.expected !== false) {
    return { ok: false, why: "卡上没有布尔 expected，没法当裁判", rank: 0 };
  }
  if (!card.features || typeof card.features !== "object" || !Object.keys(card.features).length) {
    return { ok: false, why: "卡上没有 features，规则无从求值", rank: 0 };
  }
  const rank = SOURCE_RANK[src.toLowerCase()] ?? 1;
  return { ok: true, why: "", rank };
}

// ---------------------------------------------------------------- 判定

export type PraxisVerdict = "verified" | "refuted" | "partial" | "unavailable";

export interface PraxisRuleResult {
  expr: string;
  why: string;
  /** 语言合法（不等于世界为真） */
  syntaxOk: boolean;
  /** 世界为真（只有 verified 才是） */
  semanticVerified: boolean;
  verdict: PraxisVerdict;
  verified: number;
  refuted: number;
  unavailableCount: number;
  trainVerified: number;
  trainRefuted: number;
  holdoutVerified: number;
  holdoutRefuted: number;
  /** 通过的卡 id，可倒查 */
  evidence: string[];
  /** 反例卡 id，可倒查 */
  counterexamples: string[];
  note: string;
  /** 这批卡整体能顶多少用（0–1） */
  sourceWeight: number;
  /** 规则账里的历史置信度（0–1）；没跑过是 `RULE_START` */
  prior: number;
  /** 这条规则以前被打过脸吗 */
  refutedBefore: boolean;
  /**
   * 这条规则对这批卡**说了多少**（判过 / 全部）。
   *
   * 与 `accuracy` 分开，是因为原来只有一个「覆盖率」把三件事混成一个数，
   * 于是出现两种荒谬：
   *   ① 一条**条条都错**的规则覆盖率也是 1.0，排第一
   *   ② 一张卡上"读不到这条特征"（unavailable）与"读到了、而且相反"
   *      进了同一个分母——前者是**这条规则不管它**，后者是**管它、而且错了**
   */
  reach: number;
  /** 它说过的里面**对了多少**（对 / 判过；unavailable 不进分子也不进分母） */
  accuracy: number;
  /** Laplace 平滑后的把握：(对+1)/(判过+2)。样本少时自动向 0.5 收缩 */
  strength: number;
  /** 综合分：把握为主，覆盖面给一点加成（0.5–1.0 倍） */
  score: number;
  /** 「有没有话说」的门槛：max(2, 10%×这批卡数)，随规模缩放 */
  minJudged: number;
  /** 达不达得到"有话说"的门槛 */
  applicable: boolean;
}

export const MAX_CARDS = 64;

/**
 * 反例罚得比正例奖得重：反例是硬证据（那张卡上就是错的），
 * 正例只是「还没被推翻」。这是归纳法本身的偏向，不是偏好。
 */
export const GAIN_VERIFIED = 0.15;
export const GAIN_PARTIAL = 0.02;
export const PENALTY_REFUTED = 0.3;
export const RULE_START = 0.35;

/**
 * 「有没有话说」的门槛：`max(2, ceil(10% × 这批卡数))`，随规模缩放。
 *
 * 不再是拍的 30%：120 张卡的批次里，一条只覆盖 2 张的规则不配代表全局；
 * 19 张卡的批次里，2 张就够——因为它本来就只在这几个身上说过话。
 */
export const MIN_REACH = 0.1;
export const MIN_JUDGED_ABS = 2;
/** Laplace 先验：对 1、错 1。等价于"没证据时当作五五开" */
export const PRIOR_HIT = 1;
export const PRIOR_MISS = 1;
export const RULE_MIN = 0.02;
export const RULE_MAX = 0.98;

/** 规则账：同一条规则被哪些卡验过、被哪张卡打过脸、现在多少置信度。 */
export interface PraxisRuleRow {
  expr: string;
  why: string;
  trials: number;
  verified: number;
  refuted: number;
  partial: number;
  unavailable: number;
  confidence: number;
  lastVerdict: PraxisVerdict | "";
  evidence: string[];
  counterexamples: string[];
}

export function ruleKey(expr: string): string {
  return String(expr ?? "").replace(/\s+/g, "");
}

/** 把「这批卡整体能顶多少用」算成一个 0–1 的权重，用来决定 verified 该加多少分。 */
function sourceWeightOf(ranks: Map<string, number>, used: string[]): number {
  if (!used.length) return 0;
  const sum = used.reduce((acc, id) => acc + (ranks.get(id) ?? 1), 0);
  return Math.min(1, sum / (3 * used.length) + 0.34);
}

export interface RunPraxisOptions {
  cards: PraxisCard[];
  hypotheses: (PraxisHypothesis | string)[];
  /** 规则账（上一轮的置信度）。传进来才做历史加权与「以前被打过」的提示 */
  ledger?: Record<string, PraxisRuleRow>;
}

export interface RunPraxisOutput {
  /** 按「置信度 → 本轮证据」排好序，第一个可用的是最该采信的那条 */
  results: PraxisRuleResult[];
  /** 被卡源守门挡掉的卡及其原因——不静默丢弃 */
  rejected: { id: string | null; why: string }[];
  /** 更新后的规则账（调用方存回去） */
  ledger: Record<string, PraxisRuleRow>;
}

/**
 * 跑一轮：所有候选规则在**过完守门的卡**上求值，判定档位，更新规则账。
 *
 * **排序按规则账的置信度，不按本轮证据条数。**
 * 只按本轮证据排，一条错规则只要能凑够卡就能排到前面——
 * 这恰恰是「用自己挑的例子证明自己」的那种错。
 */
export function runPraxis(opts: RunPraxisOptions): RunPraxisOutput {
  const cards = (opts.cards ?? []).slice(0, MAX_CARDS);
  const rejected: { id: string | null; why: string }[] = [];
  const usable: PraxisCard[] = [];
  const ranks = new Map<string, number>();
  for (const c of cards) {
    const g = cardGate(c);
    if (!g.ok) {
      rejected.push({ id: c?.id ?? null, why: g.why });
      continue;
    }
    usable.push(c);
    ranks.set(String(c.id), g.rank);
  }
  const ledger: Record<string, PraxisRuleRow> = { ...(opts.ledger ?? {}) };
  const results: PraxisRuleResult[] = [];

  for (const h of opts.hypotheses ?? []) {
    const expr = typeof h === "string" ? h : h.expr;
    const why = typeof h === "string" ? "" : h.why ?? "";
    if (!expr) continue;
    const key = ruleKey(expr);
    const priorRow = ledger[key];
    // 规则可以声明自己管哪一层；声明了就只在这一层的卡上跑、也只拿这一层做分母。
    const layer = typeof h === "string" ? undefined : h.layer;
    const scoped = layer ? usable.filter((c) => c.layer === layer) : usable;
    if (layer && !scoped.length) continue;
    const r: PraxisRuleResult = {
      expr,
      why,
      syntaxOk: false,
      semanticVerified: false,
      verdict: "unavailable",
      verified: 0,
      refuted: 0,
      unavailableCount: 0,
      trainVerified: 0,
      trainRefuted: 0,
      holdoutVerified: 0,
      holdoutRefuted: 0,
      evidence: [],
      counterexamples: [],
      note: "",
      sourceWeight: 0,
      prior: priorRow ? priorRow.confidence : RULE_START,
      refutedBefore: !!priorRow && priorRow.refuted > 0,
      reach: 0,
      accuracy: 0,
      strength: 0,
      score: 0,
      minJudged: MIN_JUDGED_ABS,
      applicable: false,
    };

    let node: Node;
    try {
      node = parseChx(expr);
      r.syntaxOk = true;
    } catch (err) {
      r.note = err instanceof Error ? err.message : String(err);
      results.push(r);
      continue;
    }
    if (!usable.length) {
      r.note = "没有可用的外生场景卡，不能判定";
      results.push(r);
      continue;
    }

    for (const c of scoped) {
      const pred = evalChx(node, c.features ?? {}, c.subject);
      if (pred === null) {
        r.unavailableCount += 1;
        continue;
      }
      const hold = !!c.holdout;
      if (pred === c.expected) {
        r.verified += 1;
        if (hold) r.holdoutVerified += 1;
        else r.trainVerified += 1;
        r.evidence.push(String(c.id));
      } else {
        r.refuted += 1;
        if (hold) r.holdoutRefuted += 1;
        else r.trainRefuted += 1;
        r.counterexamples.push(String(c.id));
      }
    }

    // 判定顺序：反例优先 → 训练+留出全过 → 只在训练过 → 覆盖不全 → 无观测
    if (r.refuted > 0) {
      r.verdict = "refuted";
      r.note = "有反例：" + r.counterexamples.slice(0, 5).join(",");
    } else if (r.verified > 0 && r.unavailableCount === 0) {
      if (r.holdoutVerified > 0) {
        r.verdict = "verified";
        r.note = "训练与留出样本都通过";
      } else {
        r.verdict = "partial";
        r.note = "只在见过的情况上通过，没有留出样本，不许说「对」";
      }
    } else if (r.verified > 0) {
      r.verdict = "partial";
      r.note = "有覆盖不到的情况，不能说「对」";
    } else {
      r.verdict = "unavailable";
      r.note = "没有任何可用观测";
    }
    r.semanticVerified = r.verdict === "verified";
    r.sourceWeight = sourceWeightOf(
      ranks,
      [...r.evidence, ...r.counterexamples],
    );

    // 判定回流：只记不罚等于「我知道错了但我不改」。
    const row: PraxisRuleRow = priorRow
      ? { ...priorRow, evidence: [...priorRow.evidence], counterexamples: [...priorRow.counterexamples] }
      : {
          expr,
          why,
          trials: 0,
          verified: 0,
          refuted: 0,
          partial: 0,
          unavailable: 0,
          confidence: RULE_START,
          lastVerdict: "",
          evidence: [],
          counterexamples: [],
        };
    row.trials += 1;
    row[r.verdict] += 1;
    row.lastVerdict = r.verdict;
    if (why) row.why = why;
    for (const id of r.evidence) if (!row.evidence.includes(id)) row.evidence.push(id);
    for (const id of r.counterexamples) if (!row.counterexamples.includes(id)) row.counterexamples.push(id);
    row.evidence = row.evidence.slice(-20);
    row.counterexamples = row.counterexamples.slice(-20);
    if (r.verdict === "verified") row.confidence += GAIN_VERIFIED * r.sourceWeight;
    else if (r.verdict === "partial") row.confidence += GAIN_PARTIAL;
    else if (r.verdict === "refuted") row.confidence -= PENALTY_REFUTED;
    row.confidence = Math.round(Math.max(RULE_MIN, Math.min(RULE_MAX, row.confidence)) * 1e4) / 1e4;
    ledger[key] = row;

    // ===== 三个量，各回答一个不同的问题 =====
    //   reach    这条规则对这批卡**说了多少**   = 判过 / 全部
    //   accuracy 它说过的里面**对了多少**       = 对 / 判过
    //   strength 平滑后的把握（Laplace）       = (对+1)/(判过+2)
    //
    // 平滑就是「门槛随证据量自适应」：2 张全对 → 0.75；100 张全对 → 0.99；
    // 100 张对一半 → 0.5。不再需要拍一个 0.30 出来。
    const judged = r.verified + r.refuted;
    const total = scoped.length;
    r.reach = total ? judged / total : 0;
    r.accuracy = judged ? r.verified / judged : 0;
    r.strength = (r.verified + PRIOR_HIT) / (judged + PRIOR_HIT + PRIOR_MISS);
    r.score = r.strength * (0.5 + 0.5 * r.reach);
    r.minJudged = Math.max(MIN_JUDGED_ABS, Math.ceil(MIN_REACH * total));
    r.applicable = judged >= r.minJudged;

    results.push(r);
  }

  results.sort(
    (a, b) =>
      Number(b.applicable) - Number(a.applicable) ||
      b.score - a.score ||
      b.reach - a.reach ||
      b.prior - a.prior ||
      a.counterexamples.length - b.counterexamples.length,
  );
  return { results, rejected, ledger };
}

// ---------------------------------------------------------------- 说出口

/**
 * 判定 → 诚实中文。**绝不把 refuted／unavailable 说成「对」。**
 *
 * 三处必须说清：
 *   ① 只在**这些卡**上对上，不是「现实恒真」
 *   ② 留出样本过没过（只在训练卡上过不许说对）
 *   ③ 以前被打过脸的话，这次对上了也要说
 */
export function praxisVerdictText(r: PraxisRuleResult | null, claim = ""): string {
  if (!r) return "";
  const prefix = claim ? claim + "：" : "";
  const rule = r.expr ? `规则「${r.expr}」` : "这条规则";
  switch (r.verdict) {
    case "verified": {
      let body =
        `${prefix}我拿场景卡跑过：${rule}在 ${r.evidence.length} 张卡上都对上了，留出样本也过了。`;
      if (r.refutedBefore) body += "不过这条规则早先被一张卡打过脸，我是改过之后才对上的。";
      body += "（卡是外面给的，我只能说在这几张卡上成立，不敢说现实里处处如此。）";
      return body;
    }
    case "refuted":
      return `${prefix}有个反例我绕不过去（${r.counterexamples.join("、")}），这条不能说对，我先记下。`;
    case "partial":
      return `${prefix}只在见过的情况上对上了，留出样本没过，我不说对。`;
    default:
      return `${prefix}我没法拿场景卡验证（${r.note || "没有可用观测"}），老实说不知道。`;
  }
}

/**
 * 注入 volatile 的那一段：把「这一轮手里的规则跑出了什么」摆给她看。
 *
 * 为什么必须进 volatile 而不是 stable：卡是**这一轮**宿主给的，
 * 下一轮可能就变了；写进 stable 会污染 KV 缓存前缀，且会让旧卡一直挂着。
 */
export function praxisDirective(out: RunPraxisOutput): string {
  const usable = out.results.filter((r) => r.verdict !== "unavailable");
  if (!usable.length) return "";
  const lines: string[] = ["【实践】这一轮有外生场景卡，判定由解释器给出，不由叙述决定："];
  for (const r of usable.slice(0, 4)) {
    const tag =
      r.verdict === "verified"
        ? "在对上的卡上成立"
        : r.verdict === "refuted"
          ? "被反例打掉"
          : "只对上一部分";
    lines.push(`· ${r.expr} → ${tag}（通过 ${r.evidence.length} 张，反例 ${r.counterexamples.length} 张）`);
  }
  const dead = out.results.filter((r) => r.verdict === "refuted").length;
  lines.push("· 说结论时必须带口径：这不是「现实恒真」，是「在这些卡上成立」。");
  if (dead) lines.push(`· 有 ${dead} 条规则被反例打掉，不要再拿它当依据。`);
  if (out.rejected.length) {
    lines.push(`· 有 ${out.rejected.length} 张卡因来源是她自己而被拒收——自证不算验证。`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------- 自检

/**
 * 自检：八条不变量，跑一遍就知道这层还能不能信。
 *
 * 放在生产代码里（而不是只放测试里），是因为这几条一旦被改坏，
 * 坏的方式都是「静默通过」——没有报错，只有悄悄退化的判定。
 */
export function praxisSelfCheck(): { ok: boolean; rows: { ok: boolean; name: string; got?: string }[] } {
  const rows: { ok: boolean; name: string; got?: string }[] = [];
  const ck = (name: string, ok: boolean, got?: string) => rows.push({ ok, name, got });

  const card = (over: Partial<PraxisCard> = {}): PraxisCard => ({
    id: "a",
    subject: "eagle",
    features: { "is(eagle,bird)": true },
    expected: true,
    source: "external_observation",
    ...over,
  });

  ck("外生观测的卡收", cardGate(card()).ok);
  ck(
    "**自己事实库的卡拒收**（自证不算验证）",
    !cardGate(card({ source: "her_facts" })).ok,
  );
  ck("「初芽自己的信念」这种声明也拒", !cardGate(card({ source: "初芽自己的信念" })).ok);
  ck("没声明来源的卡只算弱", cardGate(card({ source: "" })).rank <= 1);

  const cards: PraxisCard[] = [
    card({ id: "eagle", subject: "eagle", features: { "is(eagle,bird)": true, "lives(eagle,antarctic)": false } }),
    card({ id: "sparrow", subject: "sparrow", features: { "is(sparrow,bird)": true, "lives(sparrow,antarctic)": false } }),
    card({
      id: "penguin",
      subject: "penguin",
      features: { "is(penguin,bird)": true, "lives(penguin,antarctic)": true },
      expected: false,
      holdout: true,
    }),
  ];

  const bad = runPraxis({
    cards,
    hypotheses: [{ expr: "is(subject,bird)", why: "鸟都会飞" }],
  });
  const r0 = bad.results[0]!;
  ck("有反例就判 refuted（不看作对了几张）", r0.verdict === "refuted", r0.verdict);
  ck("反例卡被点名", r0.counterexamples.includes("penguin"), r0.counterexamples.join(","));
  ck("语法对但世界不对：两个标志分开", r0.syntaxOk && !r0.semanticVerified);

  const good = runPraxis({
    cards,
    hypotheses: [{ expr: "not(lives(subject,antarctic))" }],
  });
  const g0 = good.results[0]!;
  ck("无反例 + 留出过 → verified", g0.verdict === "verified", g0.verdict);

  const trainOnly = runPraxis({
    cards: cards.filter((c) => !c.holdout),
    hypotheses: [{ expr: "is(subject,bird)" }],
  });
  ck("只在训练卡过（没留出）→ partial", trainOnly.results[0]!.verdict === "partial", trainOnly.results[0]!.verdict);

  const miss = runPraxis({ cards, hypotheses: [{ expr: "can(subject,swim)" }] });
  ck("条件缺失得 unknown，不误判为假 → unavailable", miss.results[0]!.verdict === "unavailable", miss.results[0]!.verdict);

  let refused = false;
  try {
    parseChx("__import__('os')");
  } catch {
    refused = true;
  }
  ck("拒绝任意代码执行", refused);

  const selfOnly = runPraxis({
    cards: [card({ id: "her", source: "her_own" })],
    hypotheses: [{ expr: "is(subject,bird)" }],
  });
  ck("全是自证卡时不产生任何结论", selfOnly.results.length === 1 && selfOnly.results[0]!.verdict === "unavailable");
  ck("被拒的卡留在 rejected 里（不静默）", selfOnly.rejected.length === 1);

  const t = praxisVerdictText(g0, "企鹅会飞吗");
  ck("verified 说的是「在这几张卡上」，不说「现实恒真」", t.includes("卡上") && t.includes("现实"), t.slice(0, 40));

  return { ok: rows.every((r) => r.ok), rows };
}
