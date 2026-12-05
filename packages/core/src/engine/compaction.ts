/**
 * 上下文压缩（Pi 语义）：双阈值 + 只在消息边界切 + 摘要里剔除思考。
 *
 * 与现有 `contextCompress.compressForLoop` 的关系：
 *   · 那个是「按窗口比例触发」的滚动纪要，面向长工具轮，行为已验证、保留不动；
 *   · 这里补的是三种它没有的语义（都是 Pi 在实践中踩出来的）：
 *     ① **双阈值**：`reserveTokens`（留给模型输出的空间）与 `keepRecentTokens`（必须原样保留的近期量）
 *        共同决定切点，而不是单一比例——比例在长输出模型上会切得太晚，在上游 400 前才压缩；
 *     ② **切点只允许落在消息边界**：绝不在工具结果（role=tool）上切；
 *     ③ **摘要里剔除思考（reasoning）**：思考块重放常被上游丢弃，留着只会把摘要请求本身撑爆。
 *
 * 纯函数、零 IO、零模型调用：可单测、可复现。
 */
import { LOOP_SUMMARY_MARKER, alignToolBoundary, estimateMessagesTokens, type TokenizableMessage } from "./../contextCompress.js";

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
}

export interface CompactionPlan {
  /** 是否需要压缩。 */
  needed: boolean;
  /** 切点（messages 下标）：[0, cut) 进纪要，[cut, ...) 原样保留。 */
  cut: number;
  /** 触发阈值（窗口 - reserve）。 */
  triggerTokens: number;
  /** 当前估算 token。 */
  usedTokens: number;
  /** 保留段估算 token。 */
  keptTokens: number;
}

/**
 * 计算压缩计划（不修改任何消息）。
 *
 * 切点算法：从尾部往前累加 token，累到 `keepRecentTokens` 或 `minKeepRecent` 条为止；
 * 然后**把切点回退到工具交换之前**（`alignToolBoundary`），保证 assistant(tool_calls) 与结果同侧。
 * 若切点落到 0（近期消息本身就超预留量），needed=true 但 cut=0 —— 调用方据此提示
 * "无法再压缩，建议新建会话"，而不是假装压缩成功。
 */
export function planCompaction(messages: readonly TokenizableMessage[], opts: CompactionPlanOptions): CompactionPlan {
  const windowTokens = Math.max(1024, Math.floor(opts.contextWindowTokens));
  const reserveTokens = Math.max(0, Math.floor(opts.reserveTokens ?? 16_384));
  const keepRecentTokens = Math.max(0, Math.floor(opts.keepRecentTokens ?? 20_000));
  const minKeepRecent = Math.max(0, Math.floor(opts.minKeepRecent ?? 4));
  const triggerTokens = Math.max(1, windowTokens - reserveTokens);
  const usedTokens = estimateMessagesTokens(messages);
  if (usedTokens <= triggerTokens) {
    return { needed: false, cut: messages.length, triggerTokens, usedTokens, keptTokens: usedTokens };
  }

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
  // 边界回退：不在工具交换中间切（否则保留段以孤儿 tool 开头 → 上游 400）。
  cut = alignToolBoundary(messages, cut);
  // 系统消息（稳定提示）永远不进纪要：它们必须字节级稳定，被折叠会直接毁掉前缀缓存。
  while (cut > 0 && messages[cut - 1]?.role === "system") cut -= 1;
  return { needed: true, cut, triggerTokens, usedTokens, keptTokens: kept };
}

/** 单条消息 → 纪要一行（思考块剔除；工具结果保留更多字符以便可追溯）。 */
export function summarizeForCompaction(
  message: TokenizableMessage,
  opts: { summaryItemChars?: number; toolResultChars?: number } = {},
): string {
  const itemChars = Math.max(40, Math.floor(opts.summaryItemChars ?? 200));
  const toolChars = Math.max(itemChars, Math.floor(opts.toolResultChars ?? 2000));
  const label = message.role === "user" ? "用户" : message.role === "assistant" ? "助手" : message.role === "tool" ? "工具结果" : message.role;
  const raw = typeof message.content === "string" ? message.content : "";
  const text = raw.replace(/[ \t\r\n]+/g, " ").trim();
  const limit = message.role === "tool" ? toolChars : itemChars;
  const clipped = text.length > limit ? `${text.slice(0, limit)}…` : text;
  const calls = (message.tool_calls ?? []).map((call) => call.name).join("、");
  const suffix = calls ? `（调用 ${calls}）` : "";
  return `- ${label}：${clipped}${suffix}`;
}

/**
 * 执行压缩：返回新的消息数组（原数组不变）。
 *
 * 压缩结果固定为：system 段（原样）→ 一条纪要（带 `LOOP_SUMMARY_MARKER` 标记，便于下次识别并合并）
 * → 保留段（原样）。
 * 注意：**上一版纪要会被合并进来而不是重新摘要**（重新摘要会让信息每轮打折，几轮后用户目标消失）。
 */
export function applyCompaction(
  messages: readonly TokenizableMessage[],
  plan: CompactionPlan,
  opts: { summaryItemChars?: number; toolResultChars?: number; maxLines?: number } = {},
): { messages: TokenizableMessage[]; dropped: number; summary: string } {
  if (!plan.needed || plan.cut <= 0) {
    return { messages: [...messages], dropped: 0, summary: "" };
  }
  const head = messages.slice(0, plan.cut);
  const tail = messages.slice(plan.cut);
  const systems = head.filter((message) => message.role === "system" && !isSummary(message));
  const previous = head.filter(isSummary).map(summaryBody).filter(Boolean).join("\n");
  const lines = head.filter((message) => !isSummary(message) && message.role !== "system").map((message) => summarizeForCompaction(message, opts));
  const maxLines = Math.max(8, Math.floor(opts.maxLines ?? 60));
  let body = [previous, ...lines].filter(Boolean).join("\n");
  if (body) {
    const rows = body.split("\n");
    if (rows.length > maxLines) {
      const headCount = Math.min(5, Math.floor(maxLines / 3));
      const tailCount = Math.max(1, maxLines - headCount - 1);
      body = [
        ...rows.slice(0, headCount),
        `- （更早的 ${rows.length - headCount - tailCount} 行已折叠；本地会话记录仍保留原文）`,
        ...rows.slice(rows.length - tailCount),
      ].join("\n");
    }
  }
  const summaryMessage: TokenizableMessage = {
    role: "system",
    content: `${LOOP_SUMMARY_MARKER}\n${body}`,
  };
  const next = [...systems, summaryMessage, ...tail];
  return { messages: next, dropped: lines.length, summary: `上下文压缩：${lines.length} 条早期消息 → 纪要` };
}

function isSummary(message: TokenizableMessage): boolean {
  return typeof message.content === "string" && message.content.startsWith(LOOP_SUMMARY_MARKER);
}

function summaryBody(message: TokenizableMessage): string {
  if (typeof message.content !== "string") return "";
  const index = message.content.indexOf("\n");
  return index >= 0 ? message.content.slice(index + 1) : "";
}
