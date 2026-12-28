/**
 * 推理强度 / 思考预算的厂商无关映射。
 *
 * 宿主只配置一个 `reasoningEffort`（或显式 `thinkingBudget`）；OpenAI 兼容端用
 * effort 字段，Anthropic 用 thinking.budget_tokens，因此把归一化与换算集中在这里，
 * 避免两端各写一套别名与 clamp 规则。
 */

export const CANONICAL_REASONING_EFFORTS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

export type CanonicalReasoningEffort = (typeof CANONICAL_REASONING_EFFORTS)[number];

const EFFORT_ALIASES: Record<string, string> = {
  minimal: "minimal",
  min: "minimal",
  low: "low",
  medium: "medium",
  med: "medium",
  high: "high",
  xhigh: "xhigh",
  "extra-high": "xhigh",
  "extra high": "xhigh",
  max: "max",
  maximum: "max",
  highest: "max",
  none: "none",
  off: "none",
  disabled: "none",
  disable: "none",
};

// 与现有 OpenAI 兼容上游的行为一致：未知字符串按小写原样透传（部分供应商有自定义档位）。
export function normalizeReasoningEffort(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const key = raw.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (!key) return undefined;
  return EFFORT_ALIASES[key] ?? EFFORT_ALIASES[key.replace(/-/g, "")] ?? key;
}

export function isThinkingDisabled(effort: unknown): boolean {
  const normalized = normalizeReasoningEffort(effort);
  if (!normalized) return false;
  return normalized === "none" || normalized === "off" || normalized === "disabled";
}

/** effort → 供应商无关的思考预算（tokens）；none/off/空返回 0。 */
export function effortToThinkingBudget(effort: unknown): number {
  const normalized = normalizeReasoningEffort(effort);
  if (!normalized || isThinkingDisabled(normalized)) return 0;
  switch (normalized) {
    case "minimal":
      return 1024;
    case "low":
      return 2048;
    case "medium":
      return 4096;
    case "high":
      return 8192;
    case "xhigh":
      return 16384;
    case "max":
      return 24576;
    default:
      return 4096;
  }
}

/**
 * 把请求预算 clamp 到 Anthropic 接受的区间：>= minBudget 且 <= maxTokens - reserveTokens。
 * 不足或无法容纳时返回 0（= 关闭 extended thinking，避免上游 400）。
 */
export function clampThinkingBudget(
  requested: number,
  maxTokens?: number,
  options: { minBudget?: number; reserveTokens?: number } = {},
): number {
  const minBudget = options.minBudget ?? 1024;
  const reserveTokens = options.reserveTokens ?? 1024;
  if (!Number.isFinite(requested) || requested < minBudget) return 0;
  let cap = Number.MAX_SAFE_INTEGER;
  if (typeof maxTokens === "number" && Number.isFinite(maxTokens) && maxTokens > 0) {
    cap = Math.floor(maxTokens) - reserveTokens;
  }
  if (cap < minBudget) return 0;
  return Math.min(Math.floor(requested), cap);
}

/** 预算反推 effort 桶（仅当宿主只给了 thinkingBudget 时用于 OpenAI 兼容端）。 */
export function effortFromThinkingBudget(budget: unknown): string | undefined {
  if (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0) return undefined;
  if (budget < 2048) return "minimal";
  if (budget < 4096) return "low";
  if (budget < 8192) return "medium";
  if (budget < 16384) return "high";
  if (budget < 24576) return "xhigh";
  return "max";
}

/** 归一化 OpenAI 的 reasoning_effort；关闭思考时返回 undefined（不下发该字段）。 */
export function openAiReasoningEffort(req: {
  reasoningEffort?: string;
  thinkingBudget?: number;
}): string | undefined {
  if (req.reasoningEffort !== undefined) {
    const normalized = normalizeReasoningEffort(req.reasoningEffort);
    if (!normalized || isThinkingDisabled(normalized)) return undefined;
    return normalized;
  }
  if (typeof req.thinkingBudget === "number" && req.thinkingBudget > 0) {
    return effortFromThinkingBudget(req.thinkingBudget);
  }
  return undefined;
}
