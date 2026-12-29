export type ScreenRunPhase =
  | "observing"
  | "planning"
  | "dispatching"
  | "verifying"
  | "done"
  | "blocked";

export interface ScreenRunProgress {
  readonly phase: ScreenRunPhase;
  readonly decisions: number;
  readonly actions: number;
  readonly delivery?: "not_sent" | "delivered_unverified" | "partial_unknown" | "verified";
  readonly code?: string;
}

export function emitScreenProgress(
  listener: ((event: ScreenRunProgress) => void) | undefined,
  event: ScreenRunProgress,
): void {
  try {
    listener?.(event);
  } catch {
    // 进度只是旁路观测，失败不能改变动作安全。
  }
}

export interface ScreenProgressMemory {
  readonly constraints: readonly string[];
  readonly verified: readonly string[];
  readonly pending: readonly string[];
  readonly recent: readonly string[];
}

function safeLine(value: string, max: number): string {
  return value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function section(label: string, values: readonly string[], budget: number): string {
  const text = values.map((value) => safeLine(value, 160)).filter(Boolean).join("；");
  return text ? `${label}${text}`.slice(0, Math.max(label.length, budget)) : "";
}

/** 语义进度块：只保留固定约束、已证实事实、未决副作用与最近动作，不含旧图和推理。 */
export function screenProgressText(memory: ScreenProgressMemory): string {
  return [
    section("约束：", memory.constraints, 700),
    section("已证实：", memory.verified, 700),
    section("未决：", memory.pending, 700),
    section("最近：", memory.recent, 1_400),
  ].filter(Boolean).join("\n");
}

/**
 * 达到预算 90% 时压到 50%：优先保住用户约束和未决副作用，最近步骤只保留末尾若干条。
 * 压缩结果仍是纯文本，不携带旧截屏、ref 或模型推理。
 */
export function compactScreenProgress(
  memory: ScreenProgressMemory,
  budgetChars: number,
): ScreenProgressMemory {
  const normalized: ScreenProgressMemory = {
    constraints: memory.constraints.map((item) => safeLine(item, 160)).filter(Boolean).slice(0, 16),
    verified: memory.verified.map((item) => safeLine(item, 160)).filter(Boolean).slice(-16),
    pending: memory.pending.map((item) => safeLine(item, 160)).filter(Boolean).slice(-12),
    recent: memory.recent.map((item) => safeLine(item, 160)).filter(Boolean).slice(-24),
  };
  const budget = Math.max(80, Math.floor(budgetChars));
  if (screenProgressText(normalized).length <= Math.floor(budget * 0.9)) return normalized;

  const target = Math.max(40, Math.floor(budget * 0.5));
  const recent = [...normalized.recent].reverse();
  const verified = [...normalized.verified].reverse();
  const constraints = section("约束：", normalized.constraints, Math.floor(target * 0.24));
  const pending = section("未决：", normalized.pending, Math.floor(target * 0.24));
  const facts = section("已证实：", verified.slice(0, 4), Math.floor(target * 0.16));
  const history = section("最近：", recent.slice(0, 4), Math.floor(target * 0.30));
  let text = [constraints, pending, facts, history].filter(Boolean).join("\n");
  if (text.length > target) text = text.slice(0, target);
  // 重新拆回结构化槽，保证后续继续压缩时不会把整段文本重复塞回同一数组。
  return {
    constraints: constraints ? [constraints.replace(/^约束：/, "")] : [],
    pending: pending ? [pending.replace(/^未决：/, "")] : [],
    verified: facts ? [facts.replace(/^已证实：/, "")] : [],
    recent: history ? [history.replace(/^最近：/, "")] : [],
  };
}

/**
 * 无进展动作序列的循环判据：同签名连续三次，或 A/B 往返两轮。
 * ref 的语义归一由宿主提供，调用方不得传入 frame/observation 号。
 */
export function shouldBreakScreenLoop(signatures: readonly string[]): boolean {
  if (signatures.length < 3) return false;
  const last3 = signatures.slice(-3);
  if (last3[0] && last3.every((value) => value === last3[0])) return true;
  if (signatures.length >= 4) {
    const last4 = signatures.slice(-4);
    return Boolean(
      last4[0] &&
      last4[1] &&
      last4[0] === last4[2] &&
      last4[1] === last4[3] &&
      last4[0] !== last4[1],
    );
  }
  return false;
}
