/**
 * 一轮请求的消息装配（system 稳定段 + 历史（可压缩）+ 本轮用户消息）。
 *
 * 为什么从 chat.ts 抽出来：它是**纯装配**（拼接 + 压缩 + 附件挂载），
 * 与"这一轮怎么跑"无关；混在 stream 里会让那个函数越来越长，
 * 也让压缩/附件的边界难以单独测。
 */
import { applyCompaction, planCompaction } from "loopsoar-core/engine";
import type { LlmMessage } from "loopsoar-core/llm";

export interface AssembleTurnInput {
  /** 稳定段（system）：角色、规则、技能清单…本轮不变的部分。 */
  stableContent: string;
  /** 会话历史（user/assistant/tool）。 */
  history: readonly LlmMessage[];
  /** 本轮用户文本（已带时间前缀与 volatile 段）。 */
  userText: string;
  /** 图片附件；有则把用户消息改成多段内容。 */
  attachment?: { parts: unknown[] };
  /** 上下文窗口；<=0 或未给则不做压缩。 */
  contextWindow: number;
  /** 压缩比例（1 - reserve/window）。 */
  compressRatio?: number;
  targetRatio?: number;
  /** 当前可见工具 schema 的 token（计入触发/结果口径）。 */
  toolsTokens?: number;
  /** 稳定段 / 当前输入 / 附件等未在 history 中体现的已知 token 开销。 */
  overheadTokens?: number;
  /** 上一轮实际 input tokens；仅作为触发下界，不小于估算。 */
  measuredInputTokens?: number;
  /** 压缩参数透传（均保持旧默认值）。 */
  summaryItemChars?: number;
  toolResultChars?: number;
  maxSummaryLines?: number;
  maxSummaryChars?: number;
  /**
   * 压缩即将开始（可选）。
   *
   * 为什么要它：压缩是同步的，onCompact 只有"结束"这一个时机。
   * 想在思考历程里像 bash 那样看到「开始压缩 → 压缩完成」两个节点，
   * 就必须在**动手前**先报一次；调用方据此落一条 start 事件。
   */
  onCompactStart?: (info: {
    beforeTokens: number;
    windowTokens: number;
    estimatedTokens?: number;
    measuredInputTokens?: number;
    toolsTokens?: number;
    overheadTokens?: number;
    triggerTokens?: number;
    triggerSource?: "estimated" | "measured";
  }) => void;
  /** 压缩相关的旁白（可选）：由调用方决定怎么说。 */
  onCompact?: (info: {
    summary: string;
    dropped: number;
    beforeTokens: number;
    /** 压缩后整份输入的 token 估算/实测口径（含工具 schema 与已知开销），可直接与 beforeTokens 比较。 */
    afterTokens: number;
    /** 压缩后消息本身 token（不含工具/开销，诊断用）。 */
    afterMessageTokens?: number;
    /** cut=0 表示无可压缩空间：调用方应提示"近期消息本身已超预算"。 */
    unstoppable: boolean;
    /** 压缩后仍高于触发阈值。 */
    stillOverBudget?: boolean;
    summaryChars?: number;
    summaryLines?: number;
    mergedPreviousSummary?: boolean;
    triggerTokens?: number;
    triggerSource?: "estimated" | "measured";
  }) => void;
}

export interface AssembleTurnOutput {
  messages: LlmMessage[];
  /** 是否真的压缩过（调用方据此决定是否额外提示）。 */
  compacted: boolean;
}

/**
 * 装配本轮消息。
 *
 * 压缩只在超阈值时发生；`cut === 0` 是"近期消息本身已超预算"，
 * 必须让调用方知道（它要提示用户，而不是让上游静默截断）。
 */
export function assembleTurn(input: AssembleTurnInput): AssembleTurnOutput {
  const history = [...input.history];
  let compactedHistory = history;
  let compacted = false;

  if (input.contextWindow > 0 && history.length > 0) {
    const plan = planCompaction(history, {
      contextWindowTokens: input.contextWindow,
      ...(input.compressRatio !== undefined
        ? { reserveTokens: Math.max(0, Math.round(input.contextWindow * (1 - input.compressRatio))) }
        : {}),
      ...(input.targetRatio !== undefined && input.compressRatio !== undefined
        ? { keepRecentTokens: Math.max(0, Math.round(input.contextWindow * (input.compressRatio - input.targetRatio))) }
        : {}),
      minKeepRecent: 4,
      ...(input.toolsTokens !== undefined ? { toolsTokens: input.toolsTokens } : {}),
      ...(input.overheadTokens !== undefined ? { overheadTokens: input.overheadTokens } : {}),
      ...(input.measuredInputTokens !== undefined ? { measuredInputTokens: input.measuredInputTokens } : {}),
    });
    if (plan.needed) {
      input.onCompactStart?.({
        beforeTokens: plan.usedTokens,
        windowTokens: input.contextWindow,
        ...(plan.estimatedTokens !== undefined ? { estimatedTokens: plan.estimatedTokens } : {}),
        ...(plan.measuredInputTokens !== undefined ? { measuredInputTokens: plan.measuredInputTokens } : {}),
        ...(plan.toolsTokens !== undefined ? { toolsTokens: plan.toolsTokens } : {}),
        ...(plan.overheadTokens !== undefined ? { overheadTokens: plan.overheadTokens } : {}),
        triggerTokens: plan.triggerTokens,
        ...(plan.triggerSource ? { triggerSource: plan.triggerSource } : {}),
      });
      const applied = applyCompaction(history, plan, {
        summaryItemChars: input.summaryItemChars ?? 240,
        toolResultChars: input.toolResultChars ?? 2_000,
        ...(input.maxSummaryLines !== undefined ? { maxLines: input.maxSummaryLines } : {}),
        ...(input.maxSummaryChars !== undefined ? { maxSummaryChars: input.maxSummaryChars } : {}),
      });
      compactedHistory = applied.messages as LlmMessage[];
      // cut=0（或只剩 system、无内容可折叠）时消息没有变化：不能对外声称「真的压缩过」。
      const didCompact = applied.dropped > 0 || (plan.cut > 0 && applied.mergedPreviousSummary);
      compacted = didCompact;
      input.onCompact?.({
        summary: applied.summary,
        dropped: applied.dropped,
        beforeTokens: plan.usedTokens,
        afterTokens: applied.afterInputTokens,
        afterMessageTokens: applied.afterTokens,
        unstoppable: plan.cut === 0 || !didCompact,
        ...(applied.stillOverBudget ? { stillOverBudget: true } : {}),
        summaryChars: applied.summaryChars,
        summaryLines: applied.summaryLines,
        mergedPreviousSummary: applied.mergedPreviousSummary,
        triggerTokens: plan.triggerTokens,
        ...(plan.triggerSource ? { triggerSource: plan.triggerSource } : {}),
      });
    }
  }

  const parts = input.attachment?.parts ?? [];
  return {
    compacted,
    messages: [
      { role: "system", content: input.stableContent },
      ...compactedHistory,
      {
        role: "user",
        content: parts.length > 0 ? [{ type: "text", text: input.userText }, ...(parts as never[])] : input.userText,
      },
    ] as LlmMessage[],
  };
}
