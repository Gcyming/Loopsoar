/**
 * 器魂的成长（soul/practice）——「她上一次的质疑，这次对了吗」。
 *
 * ## 为什么需要这一层，而不是留一个"灵性分"字段
 *
 * 原来的 `episteme.ts` 里 `insight` 的定义是「质疑的成功率」，机制是：
 * 她对一张卡不满意 → 交一条**可执行的反预测** → 下一轮真跑一遍 →
 * 命中就降卡的权重，落空就把降权回滚。这套东西的意义在于它**有闭环**：
 * 猜得准的以后门槛降低，老猜错的门槛升高。学出来的不是"越来越敢质疑"，
 * 是"越来越准地质疑"。
 *
 * 但 episteme 那 698 行里，大部分是 Lakatos 的报告生成（三重门、纲领评估、
 * 自检表），真正能跑起来的只有"预测 → 验证 → 调分"这个三段。
 * 于是这一层只保留这三段，其余全部去掉：
 *
 *   · 不假装有"卡账"——卡的权重没有可观测的更新源，就不做降权（那会变成凭空造分）。
 *   · 只算**她自己**的可信度：反预测命中率。样本不到 2 次就不给分（`null`），
 *     不然第一次猜中就满分，那是运气不是灵性。
 *
 * ## Duhem–Quine 在这里怎么落地
 *
 * 规则错了、卡错了，**一次矛盾分不出来**。所以流程是：
 *   规则被反驳 → 她可以判断"问题在数据，不在规则" → 交一条反预测
 *   → 下一轮同 target 上跑反预测 → 用它来分锅。
 * 这条反预测必须是**可执行的 CHX 表达式**，不能是"我觉得数据有问题"这种话。
 */
import { ruleKey, type PraxisRuleRow, type PraxisVerdict } from "./praxis.js";

/** 一条待验证的反预测。 */
export interface PendingDoubt {
  /** 被质疑的规则（她认为它对，是数据错了）。 */
  rule: string;
  /** 反预测：如果数据确实有问题，这条规则在数据上应当成立。 */
  counterRule: string;
  /** 她的预测：反预测规则在这批数据上是否成立。 */
  expectCounter: boolean;
  /** 登记时间（ms）。 */
  at: number;
  /** 只在这一批数据（同一 target）上结算。 */
  target: string;
}

/** 已结算的反预测。 */
export interface SettledDoubt {
  rule: string;
  counterRule: string;
  predicted: boolean;
  actual: boolean;
  hit: boolean;
  at: number;
}

/**
 * 一次"这条规则在这个数据集上是什么结果"。
 *
 * 为什么要单独记、而不从 ledger 推：ledger 是按规则汇总的（verified/refuted 累加），
 * 丢掉"在哪个数据集上"这个维度。而"同一条规则在 A 成立、在 B 不成立"恰恰是最有价值的结论——
 * 它说明规则不普适，不是数据有问题。没有这个维度就只能看总数，看不出来。
 */
export interface RuleObservation {
  rule: string;
  /** 数据集标识（同一 target 的同一份数据视为同一数据集）。 */
  dataset: string;
  verdict: PraxisVerdict;
  at: number;
}

/** 跨数据集不一致：同一条规则在两个数据集上结论相反。 */
export interface Divergence {
  rule: string;
  verifiedOn: string[];
  refutedOn: string[];
}

export interface PracticeState {
  version: 1;
  /** 规则账（praxis 的 PraxisRuleRow，按 ruleKey 索引）。 */
  ledger: Record<string, PraxisRuleRow>;
  pending: PendingDoubt[];
  /** 反预测历史（keep 最近 50 条）。 */
  doubts: SettledDoubt[];
  /** 规则在各数据集上的观测（keep 最近 200 条）。 */
  observations: RuleObservation[];
}

/** 观测条数上限：只保留最近的，避免账本无限膨胀。 */
const MAX_OBSERVATIONS = 200;

export const EMPTY_PRACTICE: PracticeState = { version: 1, ledger: {}, pending: [], doubts: [], observations: [] };
const MAX_DOUBTS = 50;
const MAX_PENDING = 4;
/** 样本少于这个数就不给灵性分（一次猜中是运气）。 */
const MIN_SAMPLES = 2;

export function emptyPractice(): PracticeState {
  return { version: 1, ledger: {}, pending: [], doubts: [], observations: [] };
}

/**
 * 记一次观测（同一规则 + 同一数据集只留最新结果）。
 *
 * 为什么同数据集覆盖而不累加：她可能连续两轮在**同一份数据**上验同一条规则
 * （改了 doubt、或重跑），累加会让"A 上成立"变成"A 上成立又反驳"——那是自己造分歧。
 */
export function noteObservation(
  state: PracticeState,
  input: { rule: string; dataset: string; verdict: PraxisVerdict; now: number },
): PracticeState {
  const rule = String(input.rule ?? "").trim();
  const dataset = String(input.dataset ?? "").trim();
  if (!rule || !dataset) return state;
  if (input.verdict !== "verified" && input.verdict !== "refuted") return state;
  const key = ruleKey(rule);
  const rest = state.observations.filter(
    (item) => !(ruleKey(item.rule) === key && item.dataset === dataset),
  );
  const next: RuleObservation = { rule, dataset, verdict: input.verdict, at: input.now };
  return { ...state, observations: [...rest, next].slice(-MAX_OBSERVATIONS) };
}

/**
 * 跨数据集不一致：同一条规则在一个数据集 verified、在另一个 refuted。
 *
 * 这不是"落空"，也不是"命中"——是第三种结论：**规则不普适**。
 * 把它说成任何一种都会误导：说成命中会让她以为数据错了，说成落空会让她以为规则永远对。
 */
export function divergences(state: PracticeState): Divergence[] {
  const byRule = new Map<string, { rule: string; verified: Set<string>; refuted: Set<string> }>();
  for (const item of state.observations) {
    const key = ruleKey(item.rule);
    const row = byRule.get(key) ?? { rule: item.rule, verified: new Set<string>(), refuted: new Set<string>() };
    if (item.verdict === "verified") row.verified.add(item.dataset);
    else row.refuted.add(item.dataset);
    byRule.set(key, row);
  }
  return [...byRule.values()]
    .filter((row) => row.verified.size > 0 && row.refuted.size > 0)
    .map((row) => ({ rule: row.rule, verifiedOn: [...row.verified], refutedOn: [...row.refuted] }));
}

/**
 * 登记一条反预测。
 *
 * 同一条规则只留最新一条（她改主意时不该并存两条相反的预测）。
 */
export function addDoubt(
  state: PracticeState,
  input: { rule: string; counterRule: string; expectCounter: boolean; target: string; now: number },
): PracticeState {
  const rule = String(input.rule ?? "").trim();
  const counterRule = String(input.counterRule ?? "").trim();
  if (!rule || !counterRule) return state;
  const key = ruleKey(rule);
  const pending = state.pending.filter((item) => ruleKey(item.rule) !== key && item.target !== input.target);
  pending.push({ rule, counterRule, expectCounter: input.expectCounter, at: input.now, target: input.target });
  return { ...state, pending: pending.slice(-MAX_PENDING) };
}

/**
 * 结算这一批数据上的反预测。
 *
 * `verdicts` 是本轮 runPraxis 的结果（ruleKey → verdict）。找不到结果的保持挂起
 * （数据里没有这条反预测用到的列很常见，不能当成"落空"）。
 */
export function settleDoubts(
  state: PracticeState,
  input: { target: string; verdicts: Map<string, PraxisVerdict>; now: number },
): { state: PracticeState; settled: SettledDoubt[] } {
  const settled: SettledDoubt[] = [];
  const remaining: PendingDoubt[] = [];
  for (const doubt of state.pending) {
    const verdict = doubt.target === input.target ? input.verdicts.get(ruleKey(doubt.counterRule)) : undefined;
    // 只有明确的 verified / refuted 才算结算：partial（只在训练行上过）与 unavailable 都还说不清。
    if (!verdict || (verdict !== "verified" && verdict !== "refuted")) {
      remaining.push(doubt);
      continue;
    }
    const actual = verdict === "verified";
    settled.push({
      rule: doubt.rule,
      counterRule: doubt.counterRule,
      predicted: doubt.expectCounter,
      actual,
      hit: actual === doubt.expectCounter,
      at: input.now,
    });
  }
  if (settled.length === 0) return { state: { ...state, pending: remaining }, settled };
  const doubts = [...state.doubts, ...settled].slice(-MAX_DOUBTS);
  return { state: { ...state, pending: remaining, doubts }, settled };
}

/** 灵性分：反预测命中率（0–1）；样本不足返回 null。 */
export function insightOf(state: PracticeState): number | null {
  if (state.doubts.length < MIN_SAMPLES) return null;
  const hits = state.doubts.filter((item) => item.hit).length;
  return Math.round((hits / state.doubts.length) * 100) / 100;
}

/** 规则账里被打过脸（refuted ≥ 1）的条数。 */
export function refutedRuleCount(state: PracticeState): number {
  return Object.values(state.ledger).filter((row) => (row.refuted ?? 0) > 0).length;
}

/**
 * 给模型的成长摘要（一两句话，进工具结果）。
 *
 * 为什么要给模型看：同一规则第二次被验时，如果她不知道"上次这条被打过脸"，
 * 她会把这次的 refuted 当成第一次意外，而不是"我上次也想错了"。
 */
export function practiceNote(state: PracticeState): string {
  const insight = insightOf(state);
  const parts: string[] = [];
  const refuted = refutedRuleCount(state);
  const trials = Object.values(state.ledger).reduce((sum, row) => sum + (row.trials ?? 0), 0);
  if (trials > 0) parts.push(`累计验证 ${trials} 次，其中 ${refuted} 条规则被打过脸`);
  if (insight !== null) parts.push(`质疑命中率 ${Math.round(insight * 100)}%（${state.doubts.length} 次）`);
  if (state.pending.length > 0) parts.push(`${state.pending.length} 条反预测待验证`);
  return parts.length > 0 ? parts.join("；") : "";
}

/** 一条规则的历史（用于在结果里点出"这条以前错了"）。 */
export function rowNote(state: PracticeState, rule: string): string {
  const row = state.ledger[ruleKey(rule)];
  if (!row || (row.trials ?? 0) === 0) return "";
  const bits = [`历史 ${row.trials} 次：verified ${row.verified} / refuted ${row.refuted}`];
  if (row.confidence !== undefined) bits.push(`置信度 ${Math.round(row.confidence * 100)}%`);
  return bits.join("，");
}

/** 解析落盘 JSON（宽松：坏条目跳过并回报，账本坏了不能让验证功能整体不可用）。 */
export function parsePractice(text: string | null | undefined): { state: PracticeState; corrupt: Array<{ index: number; reason: string }> } {
  if (!text || !text.trim()) return { state: emptyPractice(), corrupt: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { state: emptyPractice(), corrupt: [{ index: -1, reason: err instanceof Error ? err.message : "JSON 解析失败" }] };
  }
  const value = (raw ?? {}) as { ledger?: unknown; pending?: unknown; doubts?: unknown; observations?: unknown };
  const corrupt: Array<{ index: number; reason: string }> = [];

  const ledger: Record<string, PraxisRuleRow> = {};
  if (value.ledger && typeof value.ledger === "object") {
    for (const [key, row] of Object.entries(value.ledger as Record<string, unknown>)) {
      if (!row || typeof row !== "object") {
        corrupt.push({ index: -1, reason: `规则账条目 ${key} 不是对象` });
        continue;
      }
      const item = row as Partial<PraxisRuleRow>;
      if (typeof item.expr !== "string") {
        corrupt.push({ index: -1, reason: `规则账条目 ${key} 缺少 expr` });
        continue;
      }
      ledger[key] = {
        expr: item.expr,
        why: typeof item.why === "string" ? item.why : "",
        trials: Number(item.trials) || 0,
        verified: Number(item.verified) || 0,
        refuted: Number(item.refuted) || 0,
        partial: Number(item.partial) || 0,
        unavailable: Number(item.unavailable) || 0,
        confidence: Number(item.confidence) || 0,
        lastVerdict: (item.lastVerdict ?? "") as PraxisVerdict | "",
        evidence: Array.isArray(item.evidence) ? item.evidence.filter((x): x is string => typeof x === "string") : [],
        counterexamples: Array.isArray(item.counterexamples)
          ? item.counterexamples.filter((x): x is string => typeof x === "string")
          : [],
      };
    }
  }

  const pending = Array.isArray(value.pending)
    ? value.pending.filter((item): item is PendingDoubt => {
        if (!item || typeof item !== "object") return false;
        const row = item as Partial<PendingDoubt>;
        return typeof row.rule === "string" && typeof row.counterRule === "string" && typeof row.target === "string";
      })
    : [];

  const doubts = Array.isArray(value.doubts)
    ? value.doubts.filter((item): item is SettledDoubt => {
        if (!item || typeof item !== "object") return false;
        const row = item as Partial<SettledDoubt>;
        return typeof row.counterRule === "string" && typeof row.hit === "boolean";
      })
    : [];

  const observations = Array.isArray((value as { observations?: unknown }).observations)
    ? ((value as { observations: unknown[] }).observations.filter((item): item is RuleObservation => {
        if (!item || typeof item !== "object") return false;
        const row = item as Partial<RuleObservation>;
        return (
          typeof row.rule === "string" &&
          typeof row.dataset === "string" &&
          (row.verdict === "verified" || row.verdict === "refuted")
        );
      }) as RuleObservation[]).slice(-MAX_OBSERVATIONS)
    : [];

  return { state: { version: 1, ledger, pending, doubts: doubts.slice(-MAX_DOUBTS), observations }, corrupt };
}

/** 序列化（键排序，同一状态永远同一字节串）。 */
export function serializePractice(state: PracticeState): string {
  const ledger: Record<string, PraxisRuleRow> = {};
  for (const key of Object.keys(state.ledger).sort()) ledger[key] = state.ledger[key]!;
  return (
    JSON.stringify(
      {
        version: 1,
        ledger,
        pending: state.pending,
        doubts: state.doubts.slice(-MAX_DOUBTS),
        observations: state.observations.slice(-MAX_OBSERVATIONS),
      },
      null,
      2,
    ) + "\n"
  );
}
