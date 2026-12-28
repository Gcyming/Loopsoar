/**
 * 上下文压缩（Pi 语义）：双阈值 + 只在消息边界切 + 摘要里剔除思考。
 *
 * 与现有 `contextCompress.compressForLoop` 的关系：
 *   · 那个是「按窗口比例触发」的滚动纪要，面向长工具轮；
 *   · 这里补的是它没有的语义（都是 Pi 在实践中踩出来的）：
 *     ① **双阈值**：`reserveTokens`（留给模型输出的空间）与 `keepRecentTokens`（必须原样保留的近期量）
 *        共同决定切点，而不是单一比例；同时支持按上一轮真实 input 触发（估算偏低时不漏压）；
 *     ② **切点只允许落在消息边界**：绝不在工具结果（role=tool）上切；
 *     ③ **摘要里剔除思考（reasoning）**：思考块重放常被上游丢弃，留着只会把摘要请求本身撑爆；
 *     ④ 上一版摘要（含持久化 /compact 写回的 assistant 摘要）只合并，不二次摘要。
 *
 * 纯函数、零 IO、零模型调用：可单测、可复现。
 */
import {
  LOOP_SUMMARY_MARKER,
  alignToolBoundary,
  clipCompressedText,
  describeToolCalls,
  estimateMessagesTokens,
  isCompressedSummaryMessage,
  mergeSummaryLines,
  summaryBodyOf,
  toolNameMap,
  type TokenizableMessage,
} from "../contextCompress.js";

export interface CompactionPlanOptions {
  /** 模型上下文窗口（tokens）。 */
  contextWindowTokens: number;
  /** 给输出预留的 token（默认 16384）：压缩后必须给模型留够生成空间。 */
  reserveTokens?: number;
  /** 必须原样保留的近期消息 token 量（默认 20000）：按"从尾部累加"计算切点。 */
  keepRecentTokens?: number;
  /** 至少要保留的最近消息条数（默认 4，防止极短消息把窗口切空）。 */
  minKeepRecent?: number;
  /** 单条早期消息在纪要里保留的字符数（默认 200）。 */
  summaryItemChars?: number;
  /** 工具结果在纪要里额外保留的字符数（默认 2000，Pi 的取值）。 */
  toolResultChars?: number;
  /** 工具 schema 占用的 token（由调用方估算后传入，计入触发判断）。 */
  toolsTokens?: number;
  /** 消息/工具之外的已知 prompt 开销 token。 */
  overheadTokens?: number;
  /** 上一轮请求返回的真实 input tokens；作为触发下界，不会小于估算。 */
  measuredInputTokens?: number;
}

export interface CompactionPlan {
  /** 是否需要压缩。 */
  needed: boolean;
  /** 切点（messages 下标）：[0, cut) 进纪要，[cut, ...) 原样保留。 */
  cut: number;
  /** 触发阈值（窗口 - reserve）。 */
  triggerTokens: number;
  /** 当前估算/实测的输入 token（取较大者）。 */
  usedTokens: number;
  /** 保留段估算 token（needed=true 时按实际尾部消息重算，不再使用回退前的旧值）。 */
  keptTokens: number;
  /** 触发判断的组成部分与来源（诊断用；旧调用方可忽略）。 */
  estimatedTokens?: number;
  measuredInputTokens?: number;
  toolsTokens?: number;
  overheadTokens?: number;
  triggerSource?: "estimated" | "measured";
}

/** 保留段切点：尾端累加 token，随后回退到工具交换边界与 system 稳定前缀之前。 */
function boundedCut(
  messages: readonly TokenizableMessage[],
  keepRecentTokens: number,
  minKeepRecent: number,
): number {
  let cut = messages.length;
  let kept = 0;
  let count = 0;
  while (cut > 0 && (kept < keepRecentTokens || count < minKeepRecent)) {
    const next = messages[cut - 1];
    if (!next) break;
    kept += estimateMessagesTokens([next]);
    cut -= 1;
    count += 1;
  }
  cut = alignToolBoundary(messages, cut);
  // 系统消息（稳定提示）永远不进纪要：它们必须字节级稳定，被折叠会直接毁掉前缀缓存。
  while (cut > 0 && messages[cut - 1]?.role === "system") cut -= 1;
  return cut;
}

/**
 * 计算压缩计划（不修改任何消息）。
 *
 * 切点算法：从尾部往前累加 token，累到 `keepRecentTokens` 或 `minKeepRecent` 条为止；
 * 然后**把切点回退到工具交换之前**（`alignToolBoundary`），保证 assistant(tool_calls) 与结果同侧。
 * 若「必须保留近期量」让切点落到 0，而消息数量仍多于 minKeepRecent，则放宽到只保留 minKeepRecent 条，
 * 避免实测/工具开销已越线却完全无法压缩；单条超长消息仍保持 cut=0（不假装压缩成功）。
 */
export function planCompaction(messages: readonly TokenizableMessage[], opts: CompactionPlanOptions): CompactionPlan {
  const windowTokens = Math.max(1024, Math.floor(opts.contextWindowTokens));
  const reserveTokens = Math.max(0, Math.floor(opts.reserveTokens ?? 16_384));
  const keepRecentTokens = Math.max(0, Math.floor(opts.keepRecentTokens ?? 20_000));
  const minKeepRecent = Math.max(0, Math.floor(opts.minKeepRecent ?? 4));
  const toolsTokens = Math.max(0, Math.floor(opts.toolsTokens ?? 0));
  const overheadTokens = Math.max(0, Math.floor(opts.overheadTokens ?? 0));
  const measuredInputTokens = Math.max(0, Math.floor(opts.measuredInputTokens ?? 0));
  const triggerTokens = Math.max(1, windowTokens - reserveTokens);
  const estimatedTokens = estimateMessagesTokens(messages) + toolsTokens + overheadTokens;
  const usedTokens = Math.max(estimatedTokens, measuredInputTokens);
  const triggerSource: "estimated" | "measured" = measuredInputTokens > estimatedTokens ? "measured" : "estimated";
  const diagnostic = {
    estimatedTokens,
    ...(measuredInputTokens > 0 ? { measuredInputTokens } : {}),
    toolsTokens,
    overheadTokens,
    triggerSource,
  };
  if (usedTokens <= triggerTokens) {
    return { needed: false, cut: messages.length, triggerTokens, usedTokens, keptTokens: usedTokens, ...diagnostic };
  }

  let cut = boundedCut(messages, keepRecentTokens, minKeepRecent);
  if (cut <= 0 && messages.length > minKeepRecent) {
    // 近期量阈值 / 稳定 system 前缀导致完全不切：改用「只保留 minKeepRecent 条」的兜底。
    const fallback = Math.max(0, messages.length - minKeepRecent);
    cut = alignToolBoundary(messages, fallback);
    while (cut > 0 && messages[cut - 1]?.role === "system") cut -= 1;
  }
  const keptTokens = estimateMessagesTokens(messages.slice(cut));
  return { needed: true, cut, triggerTokens, usedTokens, keptTokens, ...diagnostic };
}

/** 单条消息 → 纪要一行（思考块剔除；工具结果保留更多字符以便可追溯）。 */
export function summarizeForCompaction(
  message: TokenizableMessage,
  opts: { summaryItemChars?: number; toolResultChars?: number } = {},
  toolName?: string,
): string {
  const itemChars = Math.max(40, Math.floor(opts.summaryItemChars ?? 200));
  const toolChars = Math.max(itemChars, Math.floor(opts.toolResultChars ?? 2000));
  const label = message.role === "user" ? "用户" : message.role === "assistant" ? "助手" : message.role === "tool" ? "工具结果" : message.role;
  const raw =
    typeof message.content === "string"
      ? message.content
      : Array.isArray(message.content)
        ? (message.content as readonly { type?: string; text?: string }[])
            .map((part) => (part?.type === "text" ? part.text ?? "" : ""))
            .join("")
        : "";
  const text = raw.replace(/[ \t\r\n]+/g, " ").trim();
  const limit = message.role === "tool" ? toolChars : itemChars;
  const callBudget = Math.max(24, Math.min(160, Math.floor(limit * 0.35)));
  const calls = describeToolCalls(message.tool_calls ?? [], callBudget);
  const source =
    message.role === "tool" && toolName
      ? `（结果来自 ${clipCompressedText(toolName, 40)}）`
      : "";
  const suffix = `${calls ? `（调用 ${calls}）` : ""}${source}`;
  const clipped = clipCompressedText(text, Math.max(0, limit - suffix.length));
  return `- ${label}：${clipped}${suffix}`;
}

export interface CompactionApplyOptions {
  summaryItemChars?: number;
  toolResultChars?: number;
  maxLines?: number;
  /** 整条纪要（含固定标记）的硬字符上限。 */
  maxSummaryChars?: number;
}

export interface CompactionApplyResult {
  messages: TokenizableMessage[];
  dropped: number;
  summary: string;
  /** 压缩后消息本身估算 token（不含工具/开销；便于调用方展示真实结果）。 */
  afterTokens: number;
  /** 压缩后含工具/开销的输入估算（与 plan.triggerTokens 比较判断 stillOverBudget）。 */
  afterInputTokens: number;
  stillOverBudget?: boolean;
  /** 诊断：摘要条数统计与硬上限口径。 */
  summaryChars: number;
  summaryLines: number;
  mergedPreviousSummary: boolean;
}

/**
 * 执行压缩：返回新的消息数组（原数组不变）。
 *
 * 压缩结果固定为：system 段（原样）→ 一条纪要（带 `LOOP_SUMMARY_MARKER` 标记，便于下次识别并合并）
 * → 保留段（原样）。
 * 注意：**上一版纪要 / 持久化旧摘要会被合并进来而不是重新摘要**（重新摘要会让信息每轮打折，
 * 几轮后用户目标消失）；摘要正文同时受 maxLines 与 maxSummaryChars 硬限制。
 */
export function applyCompaction(
  messages: readonly TokenizableMessage[],
  plan: CompactionPlan,
  opts: CompactionApplyOptions = {},
): CompactionApplyResult {
  const afterUnchanged = estimateMessagesTokens(messages);
  const extras = (plan.toolsTokens ?? 0) + (plan.overheadTokens ?? 0);
  if (!plan.needed || plan.cut <= 0) {
    return {
      messages: [...messages],
      dropped: 0,
      summary: "",
      afterTokens: afterUnchanged,
      afterInputTokens: afterUnchanged + extras,
      ...(plan.needed && afterUnchanged + extras > plan.triggerTokens ? { stillOverBudget: true } : {}),
      summaryChars: 0,
      summaryLines: 0,
      mergedPreviousSummary: false,
    };
  }
  const head = messages.slice(0, plan.cut);
  const tail = messages.slice(plan.cut);
  const previousMessages = messages.filter((message) => isCompressedSummaryMessage(message));
  const previous = previousMessages
    .map((message) => summaryBodyOf(message))
    .filter(Boolean)
    .join("\n");
  const systems = head.filter(
    (message) => message.role === "system" && !isCompressedSummaryMessage(message),
  );
  const toolNames = toolNameMap(messages);
  const lines = head
    .filter((message) => !isCompressedSummaryMessage(message) && message.role !== "system")
    .map((message) =>
      summarizeForCompaction(
        message,
        opts,
        message.tool_call_id ? toolNames.get(message.tool_call_id) : undefined,
      ),
    );
  if (lines.length === 0 && !previous) {
    return {
      messages: [...messages],
      dropped: 0,
      summary: "",
      afterTokens: afterUnchanged,
      afterInputTokens: afterUnchanged + extras,
      ...(plan.needed && afterUnchanged + extras > plan.triggerTokens ? { stillOverBudget: true } : {}),
      summaryChars: 0,
      summaryLines: 0,
      mergedPreviousSummary: false,
    };
  }
  // 旧摘要若落在保留段，也必须取出合并，避免新旧两份摘要同时存在。
  const tailWithoutSummaries = tail.filter((message) => !isCompressedSummaryMessage(message));
  const maxLines = Math.max(1, Math.floor(opts.maxLines ?? 60));
  // 标记行必须完整保留（识别旧摘要/避免被当成普通 system）；过小上限仍保底到标记长度。
  const maxSummaryChars = Math.max(
    LOOP_SUMMARY_MARKER.length + 1,
    Math.floor(opts.maxSummaryChars ?? Math.max(600, Math.floor(plan.triggerTokens * 0.4))),
  );
  const bodyBudget = maxSummaryChars - LOOP_SUMMARY_MARKER.length - 1;
  const body = mergeSummaryLines(previous, lines, maxLines, bodyBudget);
  const bodyLines = body ? body.split(/\r?\n/).filter((line) => line.trim()).length : 0;
  let summaryContent = `${LOOP_SUMMARY_MARKER}\n${body}`;
  if (summaryContent.length > maxSummaryChars) summaryContent = summaryContent.slice(0, maxSummaryChars);
  const summaryMessage: TokenizableMessage = {
    role: "system",
    content: summaryContent,
  };
  const next = [...systems, summaryMessage, ...tailWithoutSummaries];
  const afterTokens = estimateMessagesTokens(next);
  const afterInputTokens = afterTokens + extras;
  return {
    messages: next,
    dropped: lines.length,
    summary: `上下文压缩：${lines.length} 条早期消息 → 纪要`,
    afterTokens,
    afterInputTokens,
    ...(afterInputTokens > plan.triggerTokens ? { stillOverBudget: true } : {}),
    summaryChars: summaryContent.length,
    summaryLines: bodyLines,
    mergedPreviousSummary: previous.length > 0,
  };
}
