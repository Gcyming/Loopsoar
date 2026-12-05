/**
 * 器魂的「认识论」层：她凭什么信一份数据，又凭什么**不信**。
 *
 * ## 这一层解决什么
 *
 * `praxis.ts` 管「算出来的档位」，但它有个隐含前提：**卡上的 expected 是对的**。
 * 这个前提本身是个假设，不是神谕。
 *
 * ## 三条学理（缺一条这套就会变成耍赖）
 *
 * ① **assumption 可以撤销**（De Kleer 1986, Assumption-Based TMS）
 *    场景卡的 expected 是 assumption，不是 fact。区别不在可信度高低，
 *    而在**能不能被撤**。不能撤的证据不是证据，是教条。
 *
 * ② **单个假设不能被孤立证伪**（Duhem–Quine）
 *    规则错了、卡错了，一次矛盾**分不出来**。
 *    所以判据不能是"矛盾了"，只能是「**哪边是少数**」。
 *
 * ③ **进步还是退化**（Lakatos 1970, 研究纲领）
 *    硬核不可攻，保护带可以改；改动有高下：
 *      · 进步 —— 改完能**预测出新事实**
 *      · 退化 —— 改完只是让旧结论不被推翻（打补丁）
 *    只有前者算「灵性」，后者是自我辩护。
 *
 * ## 三道门（灵性与任性的分界线）
 *
 *   门 1 分歧定位：同来源的卡上，她那条规则是多数还是少数。
 *         她是多数 → 卡可疑；她是少数 → **规则**可疑（不许反过来赖卡）。
 *   门 2 累积：同来源累计 `DOUBT_MIN` 次「多数里有少数」，才有资格降权。
 *         一次就降权 = 碰见反例就改数据。
 *   门 3 反预测：必须交一条**可执行的** CHX 反预测。
 *         「如果这张卡对，那 X 也该成立；我预测 X 不成立。」
 *
 * ## 质疑也要付代价
 *
 * 反预测下一轮会被真的跑一遍：
 *   · 命中 → 降权生效，`insight` 涨
 *   · 落空 → **降权回滚**，`insight` 降
 *
 * `insight` 是「灵性分」——质疑的成功率。它决定以后的**门槛**：
 * 猜得准的，累积要求降低；老猜错的，门槛升高。
 * 学出来的不是"越来越敢质疑"，是"越来越准地质疑"。
 */

import { parseChx, type PraxisCard, type PraxisRuleResult } from "./praxis.js";

// ---------------------------------------------------------------- 硬核

/**
 * Lakatos 的「硬核」：不可改。改这些不是改进，是换了一个人。
 *
 * 放在生产代码里而不是只放文档，是因为这四条一旦被改坏，
 * 坏的方式都是**静默通过**——没有报错，只有悄悄退化的判断。
 */
export const HARD_CORE = {
  H1三值: "条件缺失得 unknown，不许当成假。把「不知道」说成「不是」就是编造。",
  H2外生: "卡的 expected 来自外部观测，不许从她自己的事实库生成。",
  H3留出: "只在见过的卡上通过不许说对；留出样本是验真的硬条件。",
  H4可撤: "任何 assumption（含卡上的 expected、含用户的话）都可撤，撤了要记账。",
} as const;

// ---------------------------------------------------------------- 账本

export const BASE_RELIABILITY: Record<string, number> = {
  user_asserted: 0.8,
  external_observation: 0.8,
  external_api: 0.65,
  derived: 0.45,
  "": 0.45,
};

export const REL_MIN = 0.1;
export const REL_MAX = 0.95;
export const DOUBT_STEP = 0.12;
export const REVERT_STEP = 0.08;
export const DOUBT_MIN = 3;
export const INSIGHT_START = 0.5;
export const INSIGHT_MIN = 0;
export const INSIGHT_MAX = 1;
const MAX_LOG = 40;

export interface SourceRow {
  source: string;
  reliability: number;
  trials: number;
  /** 她是多数、只有卡反着 → **卡**可疑 */
  cardMinority: number;
  /** 她是少数 → **她的规则**可疑（praxis 那边降规则分） */
  ruleMinority: number;
  doubts: number;
  reverts: number;
  lagging: number;
  state: "normal" | "suspect" | "quarantined";
}

export interface CounterPrediction {
  expr: string;
  expect: boolean;
  /** A=观测打架（押多数那个值）；B=观测一致只有结论反着（押规律在新卡上成立） */
  route?: "A" | "B";
  why?: string;
}

export interface DoubtRecord {
  turn?: number;
  source: string;
  cardId: string;
  reason?: string;
  counterPrediction: CounterPrediction;
  /** 提出质疑那一轮她见过的卡 id：命中必须来自这些之外的新卡 */
  seen: string[];
  status: "pending" | "active" | "reverted" | "deferred" | "moot";
  gate?: string;
  why?: string;
  novel?: string[];
}

export interface EpistemeLedger {
  sources: Record<string, SourceRow>;
  doubts: DoubtRecord[];
  pending: DoubtRecord[];
  retracted: { cardId: string; why?: string; turn?: number }[];
  insight: number;
  confirmed: number;
  reverted: number;
  deferred: number;
  lastSettle?: {
    turn?: number;
    held: { card: string; expr?: string; novel?: string[] }[];
    missed: { card: string; expr?: string }[];
  };
}

/** 纯函数版的账本初始化：壳层负责持久化，这里只保证形状。 */
export function emptyLedger(): EpistemeLedger {
  return {
    sources: {},
    doubts: [],
    pending: [],
    retracted: [],
    insight: INSIGHT_START,
    confirmed: 0,
    reverted: 0,
    deferred: 0,
  };
}

function srcRow(led: EpistemeLedger, source: string): SourceRow {
  const k = source.trim().toLowerCase();
  if (!led.sources[k]) {
    led.sources[k] = {
      source,
      reliability: BASE_RELIABILITY[k] ?? BASE_RELIABILITY[""]!,
      trials: 0,
      cardMinority: 0,
      ruleMinority: 0,
      doubts: 0,
      reverts: 0,
      lagging: 0,
      state: "normal",
    };
  }
  return led.sources[k]!;
}

export function reliability(led: EpistemeLedger, source: string): number {
  return srcRow(led, source).reliability;
}

/** 她的「灵性分」：质疑的成功率。没质疑过是 `INSIGHT_START`。 */
export function insight(led: EpistemeLedger): number {
  return led.insight;
}

/** 这张卡现在能顶多少用（0–1）。被撤掉的是 0。 */
export function cardWeight(led: EpistemeLedger, card: PraxisCard): number {
  const cid = String(card?.id ?? "");
  if (led.retracted.some((x) => x.cardId === cid)) return 0;
  let base = reliability(led, String(card?.source ?? ""));
  // 被质疑过（未结算或已坐实）的卡单独再降一半。
  // **pending 也降**：质疑刚提出、反预测还没跑，此时态度就该是"存疑"。
  // 只认 active 的话，「我怀疑它」在权重上等于没说。
  if (led.doubts.some((d) => d.cardId === cid && (d.status === "pending" || d.status === "active"))) {
    base *= 0.5;
  }
  return Math.round(Math.max(0, Math.min(1, base)) * 1e4) / 1e4;
}

/** 这张卡还参不参与判定。隔离来源的卡不参与，但不算删掉。 */
export function usable(led: EpistemeLedger, card: PraxisCard): boolean {
  const cid = String(card?.id ?? "");
  if (led.retracted.some((x) => x.cardId === cid)) return false;
  return srcRow(led, String(card?.source ?? "")).state !== "quarantined";
}

// ---------------------------------------------------------------- 门 1

export interface Disagreement {
  /** minority = 她是多数、卡是少数（卡可疑）；majority = 她是少数（规则可疑） */
  verdict: "minority" | "majority" | "unclear";
  against: string[];
  for: string[];
}

/**
 * 同来源下，她的规则是多数还是少数。
 *
 * 为什么不能"一有矛盾就赖卡"：Duhem–Quine——规则错与卡错单次分不出来。
 * 唯一有信息量的是分布：
 *   她多数通过、少数反对 → 少数那几张可疑
 *   反过来 → **规则**可疑，不许赖卡
 */
export function locateDisagreement(
  results: PraxisRuleResult[],
  source: string,
  cards: PraxisCard[],
): Disagreement {
  const src = source.trim().toLowerCase();
  const ids = new Set(cards.filter((c) => String(c.source ?? "").trim().toLowerCase() === src).map((c) => String(c.id)));
  const forIds: string[] = [];
  const againstIds: string[] = [];
  for (const r of results) {
    for (const cid of r.evidence) if (ids.has(String(cid))) forIds.push(String(cid));
    for (const cid of r.counterexamples) if (ids.has(String(cid))) againstIds.push(String(cid));
  }
  if (!forIds.length && !againstIds.length) return { verdict: "unclear", against: [], for: [] };
  if (!againstIds.length) return { verdict: "minority", against: [], for: forIds };
  if (forIds.length >= againstIds.length * 2) {
    return { verdict: "minority", against: againstIds, for: forIds };
  }
  return { verdict: "majority", against: againstIds, for: forIds };
}

export function noteTrial(led: EpistemeLedger, source: string, verdict: "minority" | "majority"): SourceRow {
  const row = srcRow(led, source);
  row.trials += 1;
  if (verdict === "minority") row.cardMinority += 1;
  else row.ruleMinority += 1;
  return row;
}

// ---------------------------------------------------------------- 门 3 构造

const ATOM = /^([A-Za-z_][A-Za-z_0-9]*)\(([^,]+),([^)]+)\)$/;

/**
 * 给一张被质疑的卡造一条**能被下一轮打死**的反预测。
 *
 * 路线 A（观测不符）：卡上的 features 与同来源其他卡不同向 → 押多数的值。
 * 路线 B（结论不符）：features 完全一致、只有 expected 反着 →
 *   押「我这轮最可信的那条规则，在**没见过的卡**上仍然成立」。
 *
 * 实际数据里 B 比 A 常见：宿主抄错、用户看错，错的往往是**结论**，不是观测。
 *
 * 为什么 B 不算自证：验证用的是下一轮宿主新给的卡，不是这一轮推出它的那批。
 * `doubt()` 会把这一轮见过的卡记进 `seen`，`settlePredictions()` 要求
 * 命中来自 `seen` 之外。**没有新卡就一直挂着，不算数。**
 *
 * 造不出来就返回 `null`——宁可质疑不了，也不许编一条押注。
 */
export function conjecture(
  card: PraxisCard,
  cards: PraxisCard[],
  rule?: string,
): CounterPrediction | null {
  const src = String(card?.source ?? "").trim().toLowerCase();
  const cid = String(card?.id ?? "");
  const feats = card?.features ?? {};
  const others = cards.filter(
    (c) => String(c.source ?? "").trim().toLowerCase() === src && String(c.id) !== cid,
  );
  if (!others.length) return null;

  let best: { score: number; pred: string; a2: string; maj: boolean; n: number } | null = null;
  for (const [k, v] of Object.entries(feats)) {
    const m = ATOM.exec(String(k).replace(/\s+/g, ""));
    if (!m) continue;
    const [, pred, , a2] = m as unknown as [string, string, string, string];
    if (a2 === "subject") continue;
    const vals: boolean[] = [];
    for (const c of others) {
      for (const [k2, v2] of Object.entries(c.features ?? {})) {
        const m2 = ATOM.exec(String(k2).replace(/\s+/g, ""));
        if (m2 && m2[1] === pred && m2[3] === a2) vals.push(!!v2);
      }
    }
    if (!vals.length) continue;
    const trues = vals.filter(Boolean).length;
    const maj = trues * 2 >= vals.length;
    if (!!v === maj) continue;
    const margin = Math.abs(trues - (vals.length - trues));
    const score = margin / Math.max(1, vals.length);
    if (!best || score > best.score) best = { score, pred, a2, maj, n: vals.length };
  }
  if (best) {
    return {
      expr: `${best.pred}(subject,${best.a2})`,
      expect: best.maj,
      route: "A",
      why: `同来源另 ${best.n} 张卡上，${best.pred}(*,${best.a2}) 多数是${best.maj ? "真" : "假"}；这张卡的观测是反的。`,
    };
  }
  if (rule) {
    try {
      parseChx(rule);
    } catch {
      return null;
    }
    return {
      expr: rule,
      expect: true,
      route: "B",
      why: `这张卡的观测跟同来源另 ${others.length} 张一样，只有结论反着。那我押：我这条规律在**新卡**上仍然成立。`,
    };
  }
  return null;
}

// ---------------------------------------------------------------- 门 2 + 质疑

/**
 * 门 2 的累积要求。灵性分高的门槛低，老猜错的门槛高。
 * 这就是「灵性」可累积的形态：不是越来越敢质疑，是越来越准地质疑。
 */
export function doubtThreshold(led: EpistemeLedger): number {
  return Math.max(2, Math.round(DOUBT_MIN + (0.5 - led.insight) * 2));
}

export interface GateResult {
  ok: boolean;
  gate: "" | "gate2" | "gate3";
  why: string;
}

export function canDoubt(
  led: EpistemeLedger,
  source: string,
  counterPrediction?: CounterPrediction | null,
): GateResult {
  const row = srcRow(led, source);
  const need = doubtThreshold(led);
  if (row.cardMinority < need) {
    return {
      ok: false,
      gate: "gate2",
      why: `我在这个来源上多数时候是对的（${row.cardMinority} 次多数里只有少数卡反着），但要 ${need} 次才够怀疑数据。现在还只是碰见反例，不是数据错了。`,
    };
  }
  if (!counterPrediction) {
    return {
      ok: false,
      gate: "gate3",
      why: "我可以怀疑这张卡，但得先说出「如果它是对的，那什么也该成立」——说不出这句，我就是在替自己找台阶。",
    };
  }
  if (!counterPrediction.expr || typeof counterPrediction.expect !== "boolean") {
    return { ok: false, gate: "gate3", why: "反预测得是一条能跑的规则 + 我预测它会得出的结果。" };
  }
  try {
    parseChx(counterPrediction.expr);
  } catch (err) {
    return {
      ok: false,
      gate: "gate3",
      why: "这条反预测写不成规则：" + (err instanceof Error ? err.message : String(err)),
    };
  }
  return { ok: true, gate: "", why: "" };
}

export function doubt(
  led: EpistemeLedger,
  source: string,
  cardId: string,
  opts: { reason?: string; counterPrediction?: CounterPrediction | null; turn?: number; seenCards?: string[] } = {},
): { ok: boolean; why: string; rec: DoubtRecord } {
  const g = canDoubt(led, source, opts.counterPrediction);
  const cp = opts.counterPrediction as CounterPrediction;
  if (!g.ok) {
    led.deferred += 1;
    const rec: DoubtRecord = {
      turn: opts.turn,
      source,
      cardId,
      gate: g.gate,
      why: g.why,
      counterPrediction: cp ?? { expr: "", expect: false },
      seen: opts.seenCards ?? [],
      status: "deferred",
    };
    led.doubts.push(rec);
    led.doubts = led.doubts.slice(-MAX_LOG);
    return { ok: false, why: g.why, rec };
  }
  const row = srcRow(led, source);
  const before = row.reliability;
  row.reliability = Math.round(Math.max(REL_MIN, before - DOUBT_STEP) * 1e4) / 1e4;
  const rec: DoubtRecord = {
    turn: opts.turn,
    source,
    cardId: String(cardId),
    reason: opts.reason,
    counterPrediction: cp,
    seen: (opts.seenCards ?? []).map(String),
    status: "pending",
  };
  led.doubts.push(rec);
  led.doubts = led.doubts.slice(-MAX_LOG);
  led.pending.push(rec);
  return { ok: true, why: "", rec };
}

/**
 * 下一轮：把反预测**真的跑一遍**。
 *
 * 命中必须来自**新卡**（`seen` 之外）。证据全在旧卡上时不算——
 * 同一批卡上再跑一遍当然赢，那叫自证。没新卡就一直挂着，不坐实。
 *
 * 落空 → 降权回滚 + 灵性分下降。质疑不是免费的。
 */
export function settlePredictions(
  led: EpistemeLedger,
  results: PraxisRuleResult[],
  turn?: number,
): { held: DoubtRecord[]; missed: DoubtRecord[] } {
  const byExpr = new Map(results.map((r) => [r.expr.replace(/\s+/g, ""), r]));
  const held: DoubtRecord[] = [];
  const missed: DoubtRecord[] = [];
  for (const rec of [...led.pending]) {
    const cp = rec.counterPrediction;
    const r = byExpr.get(String(cp.expr ?? "").replace(/\s+/g, ""));
    if (!r || r.verdict === "unavailable") continue;
    const seen = new Set(rec.seen ?? []);
    // 「新卡」要连反例一起看：落空时 verdict 是 refuted，evidence 可以是空的，
    // 真正推翻她的证据在 counterexamples 里。只看 evidence，落空永远判不出来。
    const novel = [...r.evidence, ...r.counterexamples].map(String).filter((x) => !seen.has(x));
    if (cp.route === "B" && !novel.length) continue;
    const actual = r.verdict === "verified";
    if (actual === cp.expect) {
      rec.status = "active";
      rec.novel = novel;
      const row = srcRow(led, rec.source);
      row.doubts += 1;
      led.confirmed += 1;
      led.insight = Math.round(Math.min(INSIGHT_MAX, led.insight + 0.1) * 1e4) / 1e4;
      held.push(rec);
    } else {
      const row = srcRow(led, rec.source);
      row.reliability =
        Math.round(Math.min(REL_MAX, row.reliability + DOUBT_STEP - REVERT_STEP) * 1e4) / 1e4;
      row.reverts += 1;
      rec.status = "reverted";
      led.reverted += 1;
      led.insight = Math.round(Math.max(INSIGHT_MIN, led.insight - 0.15) * 1e4) / 1e4;
      missed.push(rec);
    }
    led.pending = led.pending.filter((p) => p !== rec);
  }
  if (held.length || missed.length) {
    led.lastSettle = {
      turn,
      held: held.map((h) => ({ card: h.cardId, expr: h.counterPrediction.expr, novel: h.novel })),
      missed: missed.map((m) => ({ card: m.cardId, expr: m.counterPrediction.expr })),
    };
  }
  return { held, missed };
}

// ---------------------------------------------------------------- 退化检测

/**
 * Lakatos 的判据：改动之后**有没有预测出新事实**。
 *
 * 只是让旧结论不被推翻（`progressed=false`）= 打补丁 = 退化。
 * 连续三次 → 该来源被隔离：不再参与判定，但**留在账本里可回滚**。
 * 隔离而不是删，因为删了就查不到"为什么当年不信这份数据"。
 */
export function markLagging(led: EpistemeLedger, source: string, progressed: boolean): SourceRow {
  const row = srcRow(led, source);
  if (progressed) {
    row.lagging = 0;
    if (row.state === "suspect") row.state = "normal";
    return row;
  }
  row.lagging += 1;
  if (row.lagging >= 3 && row.state !== "quarantined") row.state = "quarantined";
  else if (row.state === "normal") row.state = "suspect";
  return row;
}

/**
 * 撤掉一张卡。**这是用户的权力，不是她的。**
 *
 * 她能做的只有降权与质疑。允许她撤卡 = 允许她自己删证据。
 */
export function retractCard(
  led: EpistemeLedger,
  cardId: string,
  why = "",
  turn?: number,
): { cardId: string; why?: string; turn?: number } {
  const rec = { cardId: String(cardId), why, turn };
  led.retracted.push(rec);
  led.retracted = led.retracted.slice(-MAX_LOG);
  for (const d of led.doubts) {
    if (d.cardId === rec.cardId && (d.status === "pending" || d.status === "active")) {
      d.status = "moot";
    }
  }
  led.pending = led.pending.filter((p) => p.cardId !== rec.cardId);
  return rec;
}

// ---------------------------------------------------------------- 说出口

/**
 * 质疑**真的生效**时她该说的话。三句必须齐：凭什么是它、我怕什么、我拿什么挨检验。
 *
 * 没生效返回空串——**不该开口**。「我还没到能怀疑数据的份上」每轮说一遍是噪音，
 * 她该在沉默里积累，够格了才吭声。
 */
export function sayDoubt(rec: DoubtRecord | null, ok: boolean): string {
  if (!ok) return "";
  const cp = rec?.counterPrediction;
  return (
    "不过这张卡我存疑，先降它的分。凭的是：" +
    (rec?.reason || "它跟我在这批卡上的多数结果对不上") +
    "。我不白说——我押一句能被打死的话：「" + String(cp?.expr) + "」我预测它" +
    (cp?.expect ? "成立" : "不成立") +
    "。下一轮照着跑，跑不对，这条质疑我自己撤回，还把那半分加回去。"
  );
}

export interface EpistemeReport {
  insight: number;
  doubtThreshold: number;
  confirmed: number;
  reverted: number;
  deferred: number;
  sources: {
    source: string;
    reliability: number;
    state: string;
    cardMinority: number;
    doubts: number;
    reverts: number;
    lagging: number;
  }[];
  retracted: string[];
  pending: number;
}

/** 人看的账：谁可信、她质疑过谁、猜准了几次。 */
export function epistemeReport(led: EpistemeLedger): EpistemeReport {
  return {
    insight: led.insight,
    doubtThreshold: doubtThreshold(led),
    confirmed: led.confirmed,
    reverted: led.reverted,
    deferred: led.deferred,
    sources: Object.values(led.sources).map((r) => ({
      source: r.source || "(未声明)",
      reliability: r.reliability,
      state: r.state,
      cardMinority: r.cardMinority,
      doubts: r.doubts,
      reverts: r.reverts,
      lagging: r.lagging,
    })),
    retracted: led.retracted.map((x) => x.cardId),
    pending: led.pending.length,
  };
}

// ---------------------------------------------------------------- 自检

export interface SelfCheckRow {
  ok: boolean;
  name: string;
  got?: string;
}

/** 认识论自检：这套东西坏的方式都是静默通过，所以它得能自己验一遍。 */
export function epistemeSelfCheck(): { ok: boolean; rows: SelfCheckRow[] } {
  const rows: SelfCheckRow[] = [];
  const ck = (name: string, ok: boolean, got?: string) => rows.push({ ok, name, got });

  const card = (over: Partial<PraxisCard> = {}): PraxisCard => ({
    id: "a",
    subject: "eagle",
    features: { "is(eagle,bird)": true, "lives(eagle,antarctic)": false },
    expected: true,
    source: "user_asserted",
    ...over,
  });

  ck("硬核四条在场", Object.keys(HARD_CORE).length === 4);

  const led = emptyLedger();
  ck("用户给的观测起点高但不是满分", reliability(led, "user_asserted") < 1, String(reliability(led, "user_asserted")));
  ck("没声明来源的弱", reliability(led, "") < 0.5);

  const cards = [card({ id: "a" }), card({ id: "b" }), card({ id: "c" })];
  const major = [
    { evidence: ["a", "b"], counterexamples: ["c"] },
  ] as unknown as PraxisRuleResult[];
  ck("她多数通过 → 少数那张卡可疑", locateDisagreement(major, "user_asserted", cards).verdict === "minority");
  const minor = [{ evidence: ["a"], counterexamples: ["b", "c"] }] as unknown as PraxisRuleResult[];
  ck("她是少数 → 规则可疑，不许赖卡", locateDisagreement(minor, "user_asserted", cards).verdict === "majority");

  const h = emptyLedger();
  for (let i = 0; i < DOUBT_MIN - 1; i += 1) noteTrial(h, "user_asserted", "minority");
  ck("不到次数不许质疑（碰见反例 ≠ 数据错了）", canDoubt(h, "user_asserted", { expr: "is(subject,bird)", expect: true }).gate === "gate2");
  noteTrial(h, "user_asserted", "minority");
  ck("次数够了但没反预测 → 仍不许", canDoubt(h, "user_asserted", null).gate === "gate3");
  ck("反预测不是合法规则 → 不许", canDoubt(h, "user_asserted", { expr: "__import__('os')", expect: true }).gate === "gate3");

  const before = reliability(h, "user_asserted");
  const d = doubt(h, "user_asserted", "c", {
    reason: "跟多数对不上",
    counterPrediction: { expr: "is(subject,bird)", expect: true, route: "B" },
    seenCards: ["a", "b", "c"],
  });
  ck("质疑生效并降权", d.ok && reliability(h, "user_asserted") < before);
  ck("被质疑的卡权重跟着掉",
    cardWeight(h, card({ id: "c" })) < cardWeight(h, card({ id: "a" })));

  // 旧卡结算 → 不算数（自证）
  const oldRes = [{ expr: "is(subject,bird)", evidence: ["a", "b"], counterexamples: [] }] as unknown as PraxisRuleResult[];
  const s1 = settlePredictions(h, oldRes, 2);
  ck("拿同一批旧卡结算是自证 → 挂着不算", !s1.held.length && !s1.missed.length && h.pending.length === 1);

  // 新卡结算 → 命中
  const newRes = [
    { expr: "is(subject,bird)", evidence: ["n1", "n2"], counterexamples: [], verdict: "verified" },
  ] as unknown as PraxisRuleResult[];
  const s2 = settlePredictions(h, newRes, 3);
  ck("新卡上命中 → 坐实", s2.held.length === 1 && !s2.missed.length, String(s2.held.length));
  ck("灵性分涨", insight(h) > INSIGHT_START, String(insight(h)));

  // 落空 → 回滚
  const h2 = emptyLedger();
  for (let i = 0; i < DOUBT_MIN; i += 1) noteTrial(h2, "external_api", "minority");
  const rel0 = reliability(h2, "external_api");
  doubt(h2, "external_api", "x", {
    counterPrediction: { expr: "can(subject,fly)", expect: true, route: "A" },
    seenCards: ["x"],
  });
  const rel1 = reliability(h2, "external_api");
  const s3 = settlePredictions(
    h2,
    [{ expr: "can(subject,fly)", evidence: [], counterexamples: ["y"] }] as unknown as PraxisRuleResult[],
    2,
  );
  ck("落空 → 降权回滚", s3.missed.length === 1 && reliability(h2, "external_api") > rel1);
  ck("回滚后仍比原值低（罚一次猜错）", reliability(h2, "external_api") < rel0);
  ck("灵性分降", insight(h2) < INSIGHT_START);

  // 退化
  const h3 = emptyLedger();
  markLagging(h3, "external_api", false);
  markLagging(h3, "external_api", false);
  ck("连续打补丁两次 → suspect", h3.sources["external_api"]!.state === "suspect");
  markLagging(h3, "external_api", false);
  ck("第三次 → 隔离", h3.sources["external_api"]!.state === "quarantined");
  ck("隔离后卡不参与判定", !usable(h3, card({ id: "z", source: "external_api" })));
  markLagging(h3, "external_api", true);
  ck("预测出新事实 → 退化计数清零", h3.sources["external_api"]!.lagging === 0);

  // 撤卡
  const h4 = emptyLedger();
  retractCard(h4, "bad", "用户说看错了", 5);
  ck("撤掉的卡权重归零", cardWeight(h4, card({ id: "bad" })) === 0);
  ck("撤卡留痕可回滚", h4.retracted.some((x) => x.cardId === "bad"));

  // 门 3 构造
  const cs = [
    card({ id: "e1", subject: "eagle", features: { "is(eagle,bird)": true, "lives(eagle,antarctic)": false } }),
    card({ id: "e2", subject: "sparrow", features: { "is(sparrow,bird)": true, "lives(sparrow,antarctic)": false } }),
    card({ id: "e3", subject: "crow", features: { "is(crow,bird)": true, "lives(crow,antarctic)": false } }),
  ];
  const weird = card({ id: "w", subject: "penguin", features: { "is(penguin,bird)": true, "lives(penguin,antarctic)": true }, expected: false });
  const cpA = conjecture(weird, [...cs, weird], "is(subject,bird)");
  ck("观测打架 → 路线 A，押多数那个值", cpA?.route === "A" && cpA.expr === "lives(subject,antarctic)");
  const concl = card({ id: "c2", subject: "robin", features: { "is(robin,bird)": true, "lives(robin,antarctic)": false }, expected: false });
  const cpB = conjecture(concl, [...cs, concl], "is(subject,bird)");
  ck("观测一致只有结论反着 → 路线 B", cpB?.route === "B" && cpB.expr === "is(subject,bird)");
  ck("同来源没别的卡时不编押注", conjecture(weird, [weird]) === null);

  // 出口
  ck("质疑生效时三句齐", (() => {
    const t = sayDoubt(d.rec, true);
    return t.includes("存疑") && t.includes("凭的是") && t.includes("预测") && t.includes("撤回");
  })());
  ck("没够格时不开口", sayDoubt(null, false) === "");

  return { ok: rows.every((r) => r.ok), rows };
}
