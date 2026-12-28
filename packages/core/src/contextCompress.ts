/**
 * 上下文自动压缩（纯逻辑，无 IO/LLM 依赖）。
 *
 * 问题：长会话把所有历史都塞给模型 → 上下文爆掉 / 上游 400 / 费用失控；
 * 直接截断又会让模型"失忆"，出现莫名截断（slime 的坏经验）。
 *
 * 策略（确定性、可测试，不额外调用模型）：
 *   1. system 消息永远保留在最前面（旧摘要除外，它会被合并进唯一的一份新摘要）；
 *   2. 最近的 N 条消息原样保留（默认 14 条）；
 *   3. 更早的消息压成一段「早期对话摘要」：每条保留角色 + 关键片段，
 *      并明确标注「已自动压缩 N 条」；
 *   4. 总字符超过预算才触发；压缩后仍可能超预算时，进一步减少保留条数/摘要长度；
 *   5. 旧摘要（loop 纪要 / /compact 写回的 assistant 摘要）只合并、不二次摘要，
 *      且每条摘要都有硬性的行数与字符上限。
 * 为什么不用 LLM 总结：多一次请求 = 多一次失败/延迟/费用；确定性摘要对"记住用户需求/已做决定"足够。
 */

export interface CompactableMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: { id: string; name: string; args: unknown }[];
  tool_call_id?: string;
}

export interface ContextCompressOptions {
  /** 触发/目标预算（字符数，粗略等价于 token×3）。 */
  budgetChars?: number;
  /** 原样保留的最近消息条数。 */
  keepRecent?: number;
  /**
   * 收紧压缩时「最近消息」的下限（条数）。默认 2（允许为进预算牺牲保留条数）；
   * /compact 这类用户显式操作传 14，保证「摘要 + 最近 14 条」的可预期语义。
   */
  minKeepRecent?: number;
  /** 摘要中每条早期消息保留的字符数。 */
  summaryItemChars?: number;
  /** 摘要正文最多保留的行数（硬上限，含折叠提示行）；默认 80。 */
  maxSummaryLines?: number;
  /** 整条摘要消息（含标题/脚注）最多字符数（硬上限）；默认约预算的 50%。 */
  maxSummaryChars?: number;
}

export interface ContextCompressResult {
  messages: CompactableMessage[];
  compressed: boolean;
  droppedCount: number;
  beforeChars: number;
  afterChars: number;
  /** 压缩摘要（供 UI/日志展示；未压缩时为空）。 */
  summary: string;
  /** 尝试所有收紧策略后仍超出预算（说明历史仍可能超过模型上下文，调用方应给用户可见提示）。 */
  stillOverBudget?: boolean;
  /** 摘要正文行数 / 整条摘要字符数（诊断用；未压缩时为空）。 */
  summaryLines?: number;
  summaryChars?: number;
}

export const DEFAULT_CONTEXT_BUDGET_CHARS = 60_000;
export const DEFAULT_KEEP_RECENT = 14;
export const DEFAULT_SUMMARY_ITEM_CHARS = 240;

/** loop 压缩纪要的固定标记：后续压缩据此识别「这是上一版纪要」，合并而不是再摘要。 */
export const LOOP_SUMMARY_MARKER = "## 上下文压缩纪要（loop 自动维护，原文仍在本地会话记录中）";
/** 会话级持久化摘要的固定标记（旧版 /compact 写回的 assistant 消息可能带时间前缀）。 */
export const CONVERSATION_SUMMARY_MARKER = "## 早期对话摘要（系统自动压缩，原文仍保存在本地会话记录中）";
/** 兼容壳层早期前缀（`COMPACT_NOTE_PREFIX`）：只要前缀一致就视作旧摘要。 */
const CONVERSATION_SUMMARY_PREFIX = "## 早期对话摘要（系统自动压缩";
/** 消息时间前缀：持久化消息读回后可能以 `[YYYY-MM-DD HH:mm] ` 开头。 */
const TIME_PREFIX_RE = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\]\s*/;
const SUMMARY_FOOTER_RE = /^（以上 \d+ 条早期消息已压缩；最近 \d+ 条保留原文）$/;
const FOLD_LINE_RE = /^-\s*（.*已折叠.*）$/;
/** 换行符常量：避免在源码里写转义字符（易被编辑器/传输层二次解释）。 */
const NEWLINE = String.fromCharCode(10);

/** 估算消息字符数（含工具调用参数；用于预算判断）。 */
export function messageChars(message: CompactableMessage): number {
  let total = message.content.length;
  for (const call of message.tool_calls ?? []) {
    total += call.name.length + 32;
    try {
      total += JSON.stringify(call.args ?? {}).length;
    } catch {
      // 循环引用等异常：按 0 计
    }
  }
  return total;
}

/**
 * 把切点回退到「工具交换的边界」上。
 *
 * 为什么必须回退而不是丢弃孤儿 tool 消息：
 *   assistant(tool_calls) 与紧随其后的 tool 结果是一条原子交换。切点落在 tool 上时，
 *   旧实现直接 shift 掉孤儿 tool 消息——那是**真的丢数据**：模型再也看不到那次工具做了什么，
 *   而压缩只说「已压缩 N 条」，用户与模型都不知道丢了什么。
 *   回退切点则让整段交换一起进入纪要（工具结果仍会以一行摘要保留可追溯的痕迹）。
 */
export function alignToolBoundary(messages: readonly { role: string }[], cut: number): number {
  let index = Math.max(0, Math.min(Math.floor(cut), messages.length));
  while (index > 0 && messages[index]?.role === "tool") index -= 1;
  return index;
}

function contentTextOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && (part as { type?: unknown }).type === "text"
      ? String((part as { text?: unknown }).text ?? "")
      : ""))
    .join("");
}

function summaryStartText(message: { role: string; content: unknown }): string {
  return contentTextOf(message.content).trimStart().replace(TIME_PREFIX_RE, "").trimStart();
}

/** 这条消息是不是上一版 loop 纪要。 */
export function isLoopSummary(message: { role: string; content: unknown }): boolean {
  return message.role === "system" && summaryStartText(message).startsWith(LOOP_SUMMARY_MARKER);
}

/** 这条消息是不是旧版会话摘要（持久化的 assistant 摘要或遗留 system 摘要）。 */
export function isConversationSummary(message: { role: string; content: unknown }): boolean {
  if (message.role !== "assistant" && message.role !== "system") return false;
  const text = summaryStartText(message);
  return text.startsWith(CONVERSATION_SUMMARY_PREFIX);
}

/** 任一压缩摘要（两种标记都识别；role 允许 assistant/system，带时间前缀也识别）。 */
export function isCompressedSummaryMessage(message: { role: string; content: unknown }): boolean {
  return isLoopSummary(message) || isConversationSummary(message);
}

/** 去掉摘要标记、时间前缀、脚注后的正文。 */
export function summaryBodyOf(message: { role: string; content: unknown }): string {
  const text = summaryStartText(message);
  const firstNewline = text.indexOf("\n");
  if (firstNewline < 0) return "";
  const lines = text.slice(firstNewline + 1).split(/\r?\n/);
  while (lines.length > 0) {
    const last = lines[lines.length - 1]!.trim();
    if (!last || SUMMARY_FOOTER_RE.test(last)) lines.pop();
    else break;
  }
  return lines.join("\n").trim();
}

/** 单条早期消息压缩后保留的字符预算（至少 40）。 */
function clipLimit(value: number | undefined, fallback: number): number {
  return Math.max(40, Math.floor(value ?? fallback));
}

/* ─────────────────────────── 摘要关键片段 ─────────────────────────── */

/**
 * 中间片段里值得留住的形态：路径/文件名、报错、约束/目标/决定。
 * 用全局正则逐个找命中位置，再带少量上下文拼进摘要，而不是只留头尾。
 */
const KEY_TEXT_PATTERNS: RegExp[] = [
  /(?:[A-Za-z]:\\|\.{1,2}\/|\/)(?:[\w.@+~-]+[\\/])*[\w.@+~-]+(?:\.[A-Za-z0-9]+)?/g,
  /\b[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|py|go|rs|java|kt|swift|txt|yml|yaml|toml|sh|css|html)\b/g,
  /\b(?:[A-Z][A-Z0-9_]*_)?(?:ERROR|Error|Exception|FAILED|FAIL|TIMEOUT|DENIED)\b|\b(?:ENOENT|EACCES|EPERM|ETIMEDOUT|ECONNREFUSED)\b/gi,
  /(?:目标|约束|要求|验收|禁止|不要|必须|注意|结论|决定|失败|错误|超时|拒绝|保留|路径|接口|兼容|根因|边界|命令)[^\s，,。；;]{0,40}/g,
  /\b(?:goal|constraint|require(?:ment)?s?|acceptance|must|should|do not|don't|forbidden|preserve|keep|failed?|error|exception|timeout|denied|path|command)\b[^\s,.;]{0,40}/gi,
];

const KEY_LINE_RE = new RegExp(KEY_TEXT_PATTERNS.map((regex) => regex.source).join("|"), "i");

function isKeySummaryLine(line: string): boolean {
  return KEY_LINE_RE.test(line);
}

interface TextSpan {
  start: number;
  end: number;
}

function mergeSpans(spans: readonly TextSpan[]): TextSpan[] {
  const sorted = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: TextSpan[] = [];
  for (const span of sorted) {
    const last = merged[merged.length - 1];
    if (last && span.start <= last.end + 4) {
      last.end = Math.max(last.end, span.end);
    } else {
      merged.push({ ...span });
    }
  }
  return merged;
}

function extractKeySnippets(
  text: string,
  budget: number,
  headLength: number,
  tailStart: number,
): string {
  if (budget < 8) return "";
  const spans: TextSpan[] = [];
  for (const pattern of KEY_TEXT_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    let count = 0;
    while ((match = pattern.exec(text)) !== null && count < 12) {
      const raw = match[0];
      if (!raw) {
        pattern.lastIndex += 1;
        continue;
      }
      let start = Math.max(0, match.index - 16);
      let end = Math.min(text.length, match.index + raw.length + 32);
      pattern.lastIndex = Math.max(match.index + raw.length, match.index + 1);
      // 完全落在头/尾里的命中不需重复；跨界的保留完整片段（可能切断路径）。
      if (end <= headLength || start >= tailStart) continue;
      if (start < headLength) start = Math.max(0, match.index - 8);
      if (end > tailStart) end = Math.min(text.length, match.index + raw.length + 20);
      spans.push({ start, end });
      count += 1;
    }
  }
  if (spans.length === 0) return "";

  const pieces: string[] = [];
  let used = 0;
  for (const span of mergeSpans(spans)) {
    let piece = text.slice(span.start, span.end).replace(/\s+/g, " ").trim();
    if (!piece) continue;
    if (pieces.length === 0) {
      if (piece.length > budget) piece = piece.slice(0, budget);
      pieces.push(piece);
      used = piece.length;
    } else {
      const separator = " … ";
      const remain = budget - used - separator.length;
      if (remain <= 0) break;
      if (piece.length > remain) piece = piece.slice(0, remain);
      pieces.push(piece);
      used += separator.length + piece.length;
    }
    if (used >= budget) break;
  }
  return pieces.join(" … ");
}

/**
 * 摘要单条文本的硬截断：保留开头、结尾，并把中间的关键片段（路径/报错/约束）带出来。
 * 输出长度保证 <= limit（短于阈值时退化为普通头尾截断）。
 */
export function clipCompressedText(text: string, limit: number): string {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  const max = Math.max(0, Math.floor(limit));
  if (!clean || max <= 0) return "";
  if (clean.length <= max) return clean;
  if (max <= 12) return clean.slice(0, max);

  const headLength = Math.floor(max * 0.4);
  const tailLength = Math.floor(max * 0.3);
  const keyBudget = max - headLength - tailLength - 2;
  const keys = extractKeySnippets(clean, keyBudget, headLength, clean.length - tailLength);
  if (!keys) {
    const tailCount = Math.max(0, max - headLength - 1);
    return clean.slice(0, headLength) + "…" + (tailCount > 0 ? clean.slice(clean.length - tailCount) : "");
  }
  return clean.slice(0, headLength) + "…" + keys + "…" + clean.slice(clean.length - tailLength);
}

type SummarizableToolCall = { id?: string; name: string; args?: unknown };

function toolArgsText(args: unknown): string {
  if (args === undefined || args === null) return "";
  try {
    const raw = typeof args === "string" ? args : JSON.stringify(args);
    if (!raw) return "";
    const clean = raw.replace(/\s+/g, " ").trim();
    return clean === "{}" || clean === "[]" || clean === "null" ? "" : clean;
  } catch {
    return "";
  }
}

/**
 * 工具调用 → `name(关键参数)`。摘要只留工具名会丢掉「查了哪个文件/哪个词」，
 * 下一轮模型知道调用过 file_read 却不知道读了什么；参数只取头尾+路径/报错片段。
 */
export function describeToolCalls(
  calls: readonly SummarizableToolCall[],
  budgetChars = 120,
): string {
  const budget = Math.max(16, Math.floor(budgetChars));
  const each = Math.max(24, Math.floor(budget / Math.max(1, calls.length)) - 2);
  const parts: string[] = [];
  for (const call of calls) {
    const name = String(call.name ?? "").trim();
    if (!name) continue;
    const args = toolArgsText(call.args);
    parts.push(args ? `${name}(${clipCompressedText(args, each)})` : name);
  }
  return clipCompressedText(parts.join("、"), budget);
}

/** 工具调用 id → 工具名：给 tool 结果标出来源，避免摘要里只剩一段无主结果。 */
export function toolNameMap(
  messages: readonly { tool_calls?: readonly { id?: string; name?: string }[] }[],
): Map<string, string> {
  const names = new Map<string, string>();
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) {
      if (call.id && call.name) names.set(call.id, call.name);
    }
  }
  return names;
}

function summaryToolSuffix(
  message: { role: string; tool_calls?: readonly SummarizableToolCall[]; tool_call_id?: string },
  itemChars: number,
  toolName?: string,
): string {
  const callBudget = Math.max(24, Math.min(120, Math.floor(itemChars * 0.6)));
  const calls = describeToolCalls(message.tool_calls ?? [], callBudget);
  const source =
    message.role === "tool" && toolName
      ? `（结果来自 ${clipCompressedText(toolName, 40)}）`
      : "";
  return `${calls ? `（调用 ${calls}）` : ""}${source}`;
}

function summarizeMessage(message: CompactableMessage, itemChars: number, toolName?: string): string {
  const text = message.content.replace(/\s+/g, " ").trim();
  const label = message.role === "user" ? "用户" : message.role === "assistant" ? "助手" : message.role === "tool" ? "工具" : "系统";
  const suffix = summaryToolSuffix(message, itemChars, toolName);
  const clipped = clipCompressedText(text, Math.max(0, itemChars - suffix.length));
  return `- ${label}：${clipped}${suffix}`;
}

/* ─────────────────────────── 摘要合并 / 硬上限 ─────────────────────────── */

function foldNotice(count: number): string {
  return `- （更早的 ${count} 条纪要行已折叠；本地会话记录仍保留原文）`;
}

function isFoldLine(line: string): boolean {
  return FOLD_LINE_RE.test(line.trim());
}

/**
 * 合并上一版纪要正文 + 本轮新增摘要行。旧行原样保留，只做确定性裁剪：
 *   - 超行数：优先保留首行（目标/约束）+ 关键约束行 + 最近进展；
 *   - 超字符：从最低优先级行开始丢，首行与最新行尽量保留；
 *   - 折叠提示行不叠加；输出正文行数 <= maxLines、字符数 <= maxChars。
 */
export function mergeSummaryLines(
  previousBody: string,
  newLines: readonly string[],
  maxLines: number,
  maxChars: number,
): string {
  const charCap = Math.max(0, Math.floor(maxChars));
  const lineCap = Math.max(1, Math.floor(maxLines));
  if (charCap <= 0) return "";
  // 旧/新纪要按整行精确去重；折叠提示行由本次重算，不叠加上一版的旧提示。
  const source: string[] = [];
  const seenLines = new Set<string>();
  for (const raw of [...previousBody.split(/\r?\n/), ...newLines]) {
    const line = raw.trimEnd();
    const key = line.trim();
    if (!key || isFoldLine(line) || seenLines.has(key)) continue;
    seenLines.add(key);
    source.push(line);
  }
  if (source.length === 0) return "";
  const full = source.join(NEWLINE);
  if (source.length <= lineCap && full.length <= charCap) return full;

  const first = source[0]!;
  if (source.length === 1) return clipCompressedText(first, charCap);
  if (lineCap === 1) return clipCompressedText(first, charCap);

  // 行数裁剪：首行、最新行、关键约束行优先，余量从最近的消息往前补。
  // 仅 >=3 行时为折叠提示预留位；只有 2 行上限时必须保住首行 + 最新行。
  const maxActual = Math.max(1, lineCap >= 3 ? lineCap - 1 : lineCap);
  const keySlots = Math.max(1, Math.floor(Math.max(0, maxActual - 2) / 2));
  const keyIndices: number[] = [];
  for (let index = source.length - 2; index >= 1 && keyIndices.length < keySlots; index -= 1) {
    if (isKeySummaryLine(source[index]!)) keyIndices.push(index);
  }
  const priority: number[] = [0];
  const seen = new Set<number>([0]);
  const add = (index: number): void => {
    if (index < 0 || index >= source.length || seen.has(index)) return;
    seen.add(index);
    priority.push(index);
  };
  add(source.length - 1);
  for (const index of keyIndices) add(index);
  for (let index = source.length - 2; index >= 1; index -= 1) add(index);

  const chosen: number[] = priority.slice(0, maxActual).sort((a, b) => a - b);
  const render = (indices: readonly number[], withFold = true): string => {
    const ordered = source.filter((_, index) => indices.includes(index));
    const omitted = source.length - ordered.length;
    if (!withFold || omitted <= 0 || lineCap < 2 || ordered.length > lineCap - 1) {
      return ordered.join(NEWLINE);
    }
    return [ordered[0] ?? first, foldNotice(omitted), ...ordered.slice(1)].join(NEWLINE);
  };

  let text = render(chosen);
  let removedForChars = false;
  while (text.length > charCap && chosen.length > 1) {
    // 折叠提示优先级低于真实纪要行：先去掉提示，仍超字符再按优先级丢行。
    const compactText = render(chosen, false);
    if (compactText.length <= charCap) {
      text = compactText;
      break;
    }
    let removeIndex = -1;
    let removeRank = -1;
    for (const index of chosen) {
      if (index === 0) continue;
      const rank = priority.indexOf(index);
      if (rank > removeRank) {
        removeRank = rank;
        removeIndex = index;
      }
    }
    if (removeIndex < 0) break;
    const next = chosen.filter((index) => index !== removeIndex);
    if (next.length === chosen.length) break;
    chosen.splice(0, chosen.length, ...next);
    removedForChars = true;
    text = render(chosen);
  }
  if (removedForChars || text.length > charCap) {
    // 已经为字符预算牺牲过真实行，就不要再引入「已折叠」提示；
    // 若真实行仍放不下才裁掉首行尾部（至少保证 marker 能识别）。
    const compactText = render(chosen, false);
    if (compactText.length <= charCap) return compactText;
    return clipCompressedText(first, charCap);
  }
  return text;
}

/**
 * 压缩会话历史。
 * 新消息（本轮 user 消息、volatile 注入）不应传进来——只压缩历史部分。
 */
export function compressConversation(
  messages: CompactableMessage[],
  options: ContextCompressOptions = {},
): ContextCompressResult {
  const budgetChars = Math.max(4000, Math.floor(options.budgetChars ?? DEFAULT_CONTEXT_BUDGET_CHARS));
  const beforeChars = messages.reduce((sum, message) => sum + messageChars(message), 0);
  // 旧摘要不进入 systemMessages/conversation：正文提取后与新摘要合并，保证只有一个摘要。
  const previousLines = messages
    .filter((message) => isCompressedSummaryMessage(message))
    .map((message) => summaryBodyOf(message))
    .filter(Boolean)
    .join(NEWLINE);
  const systemMessages = messages.filter((message) => message.role === "system" && !isCompressedSummaryMessage(message));
  const conversation = messages.filter((message) => message.role !== "system" && !isCompressedSummaryMessage(message));
  const unchanged = (stillOverBudget: boolean): ContextCompressResult => ({
    // 未触发压缩：保持原数组引用（调用方/测试会据此确认零改动、零切片）。
    messages,
    compressed: false,
    droppedCount: 0,
    beforeChars,
    afterChars: beforeChars,
    summary: "",
    ...(stillOverBudget ? { stillOverBudget: true } : {}),
  });
  if (beforeChars <= budgetChars) return unchanged(false);
  if (conversation.length <= 1) return unchanged(true);

  const minKeepRecent = Math.max(1, Math.floor(options.minKeepRecent ?? 2));
  let keepRecent = Math.min(
    conversation.length - 1,
    Math.max(
      1,
      minKeepRecent,
      Math.floor(options.keepRecent ?? DEFAULT_KEEP_RECENT),
    ),
  );
  let summaryItemChars = clipLimit(options.summaryItemChars, DEFAULT_SUMMARY_ITEM_CHARS);
  const maxSummaryLines = Math.max(1, Math.floor(options.maxSummaryLines ?? 80));
  // 标记行是后续识别旧摘要、合并去重的唯一依据：上限过小时仍至少保留完整标记。
  const maxSummaryChars = Math.max(
    CONVERSATION_SUMMARY_MARKER.length + 1,
    Math.floor(options.maxSummaryChars ?? Math.max(600, Math.floor(budgetChars * 0.5))),
  );
  const toolNames = toolNameMap(messages);

  // 尽量收紧直到进入预算；最近 N 条消息**永远不会被截断**（只减少保留条数/压缩更早的摘要），
  // 因为那才是模型继续任务所需的上下文。若穷尽策略仍超预算，返回 stillOverBudget 让调用方可见提示。
  for (let attempt = 0; attempt < 8; attempt += 1) {
    // 切点回退到工具交换边界：assistant(tool_calls) 与它的结果必须同侧（回退而非丢弃，见 alignToolBoundary）。
    // cut=0 是合法状态（最近消息本身就超预算）：不丢消息、不制造空纪要，如实报 stillOverBudget。
    const cut = alignToolBoundary(conversation, conversation.length - keepRecent);
    if (cut <= 0) {
      // 初始切点可能正好落在工具交换中间，被回退到 0。此时继续减少保留条数，
      // 让切点越过这个工具交换再试；只有收紧到下限仍无解时才放弃。
      const nextKeep = Math.min(
        conversation.length - 1,
        Math.max(minKeepRecent, Math.floor(keepRecent * 0.6)),
      );
      if (nextKeep >= keepRecent) return unchanged(true);
      keepRecent = nextKeep;
      summaryItemChars = clipLimit(Math.floor(summaryItemChars * 0.7), 40);
      continue;
    }
    const older = conversation.slice(0, cut);
    const recent = conversation.slice(cut);
    const summaryLines = older.map((message) =>
      summarizeMessage(
        message,
        summaryItemChars,
        message.tool_call_id ? toolNames.get(message.tool_call_id) : undefined,
      ),
    );
    const footer = `（以上 ${older.length} 条早期消息已压缩；最近 ${recent.length} 条保留原文）`;
    const header = CONVERSATION_SUMMARY_MARKER;
    const bodyBudget = maxSummaryChars - header.length - footer.length - 2;
    const body = mergeSummaryLines(previousLines, summaryLines, maxSummaryLines, bodyBudget);
    const actualSummaryLines = body ? body.split(/\r?\n/).filter((line) => line.trim()).length : 0;
    let summaryContent = [header, body, footer].filter(Boolean).join(NEWLINE);
    if (summaryContent.length > maxSummaryChars) summaryContent = summaryContent.slice(0, maxSummaryChars);
    const compacted: CompactableMessage[] = [
      ...systemMessages,
      { role: "system", content: summaryContent },
      ...recent,
    ];
    const afterChars = compacted.reduce((sum, message) => sum + messageChars(message), 0);
    if (afterChars <= budgetChars || attempt === 7) {
      return {
        messages: compacted,
        compressed: true,
        droppedCount: older.length,
        beforeChars,
        afterChars,
        summary: `已自动压缩 ${older.length} 条早期消息（${beforeChars} → ${afterChars} 字符）`,
        ...(afterChars > budgetChars ? { stillOverBudget: true } : {}),
        summaryChars: summaryContent.length,
        summaryLines: actualSummaryLines,
      };
    }
    keepRecent = Math.min(
      conversation.length - 1,
      Math.max(minKeepRecent, Math.floor(keepRecent * 0.6)),
    );
    summaryItemChars = clipLimit(Math.floor(summaryItemChars * 0.7), 40);
  }
  // 理论不可达
  return unchanged(true);
}

/**
 * 由模型上下文窗口（token）推导历史预算字符数。
 * 口径：历史占上下文窗口 ~60%（其余留给 system/工具结果/输出），中英混合约 2 字符/token；
 * 未探测到窗口时用保守默认 6 万字符（≈ 2.4~3 万 token），宁可多压缩，也不让上游静默截断提示词。
 * 注意：旧实现有 32k 字符下限，对 8k/16k 窗口的小模型会把历史撑爆 → 上游 400 或静默丢上下文。
 */
export function historyBudgetChars(contextWindowTokens?: number): number {
  if (!contextWindowTokens || contextWindowTokens <= 0) return DEFAULT_CONTEXT_BUDGET_CHARS;
  return Math.max(8_000, Math.min(600_000, Math.floor(contextWindowTokens * 1.2)));
}

/* ═══════════════════════════════════════════════════════════════════════════
 * token 估算 + loop 内上下文压缩
 *
 * 为什么单独一套：上半部分的 compressConversation 是「一轮对话开始前」对持久化历史做的
 * 一次性压缩（字符口径）；而工具循环里每一轮都会追加 assistant 工具调用 + 工具结果，
 * 一轮对话内部就可能把窗口撑爆。因此需要：
 *   1. 按 **token** 口径估算整份 prompt（含工具 schema + 已知额外开销），与模型上下文窗口对齐；
 *   2. 有上一轮真实 usage 时以真实输入作下界（估算偏低就先触发），阈值上不再盲信估算；
 *   3. 每轮请求前滚动压缩，且**不反复咀嚼上一版摘要**（否则信息逐轮衰减）；
 *   4. 压缩边界不能切开 assistant(tool_calls) / tool 结果这一对，否则上游直接 400。
 * 纯逻辑、零 IO、零模型调用：可单测、可复现。
 * ═══════════════════════════════════════════════════════════════════════════ */

/** 单条消息的模板开销（角色标记 / 分隔符），各家 chat 模板不同，取保守值。 */
const MESSAGE_OVERHEAD_TOKENS = 4;
/** 一张图片按低细节估算的 token（不真实解码，避免为估算做 IO）。 */
const IMAGE_TOKENS = 1_200;

/** 可参与 token 估算的内容块（兼容 LlmContentPart 的文本/图片两种形态）。 */
export type TokenContentPart = { type: string; text?: string; base64?: string };
export interface TokenizableMessage {
  role: string;
  content: string | readonly TokenContentPart[];
  tool_calls?: readonly { id?: string; name: string; args?: unknown }[];
  tool_call_id?: string;
}

/** CJK / 全角字符：多数分词器接近 1 字 1 token。 */
function isCjkCodePoint(cp: number): boolean {
  return (
    (cp >= 0x3040 && cp <= 0x30ff) || // 日文假名
    (cp >= 0x3400 && cp <= 0x4dbf) || // 汉字扩展 A
    (cp >= 0x4e00 && cp <= 0x9fff) || // 汉字基本区
    (cp >= 0xac00 && cp <= 0xd7af) || // 谚文
    (cp >= 0xf900 && cp <= 0xfaff) || // 兼容汉字
    (cp >= 0xff00 && cp <= 0xffef) // 全角标点/字母
  );
}

/**
 * 文本 → token 估算（确定性，不引入分词器依赖）。
 *
 * 口径：CJK ≈ 1 字/token；其余 ≈ 3.6 字符/token（英文/代码/JSON 的经验均值）。
 * 旧实现统一按「4 字符 = 1 token」：中文会被低估约 3.5 倍 —— 上下文进度环偏低，
 * 压缩迟迟不触发，直到上游 400 才暴露。这里按字符类别分别计。
 */
export function estimateTokens(text: string): number {
  const value = typeof text === "string" ? text : "";
  if (!value) return 0;
  let cjk = 0;
  let other = 0;
  for (const char of value) {
    if (isCjkCodePoint(char.codePointAt(0) ?? 0)) cjk += 1;
    else other += 1;
  }
  return Math.max(1, Math.ceil(cjk + other / 3.6));
}

/** 内容 → 纯文本（图片按固定 token 计，不把 base64 当文本算）。 */
function contentText(content: string | readonly TokenContentPart[] | undefined): string {
  if (typeof content === "string") return content;
  if (!content) return "";
  return content
    .map((part) => (part.type === "text" ? part.text ?? "" : ""))
    .join("");
}

/** 内容里的图片张数。 */
function contentImages(content: string | readonly TokenContentPart[] | undefined): number {
  if (!content || typeof content === "string") return 0;
  return content.reduce((count, part) => count + (part.type === "image" ? 1 : 0), 0);
}

/** 单条消息的 token 估算（含工具调用参数）。 */
export function estimateMessageTokens(message: TokenizableMessage): number {
  let total = estimateTokens(contentText(message.content)) + MESSAGE_OVERHEAD_TOKENS;
  total += contentImages(message.content) * IMAGE_TOKENS;
  for (const call of message.tool_calls ?? []) {
    total += estimateTokens(call.name);
    try {
      total += estimateTokens(JSON.stringify(call.args ?? {}));
    } catch {
      // 循环引用等异常：参数按 0 计，不阻断压缩
    }
  }
  return total;
}

/** 整段消息的 token 估算。 */
export function estimateMessagesTokens(messages: readonly TokenizableMessage[]): number {
  return messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
}

/**
 * 工具 schema 的 token 估算：工具面本身也占 prompt（Loopsoar 内置 + MCP 可达数万 token），
 * 不计入就会「估算很宽松、实际已爆窗」。
 */
export function estimateToolsTokens(
  tools: readonly { name: string; description?: string; parameters?: unknown }[],
): number {
  let total = 0;
  for (const tool of tools) {
    total += estimateTokens(tool.name) + estimateTokens(tool.description ?? "");
    try {
      total += estimateTokens(JSON.stringify(tool.parameters ?? {}));
    } catch {
      // 忽略不可序列化的 schema
    }
    total += MESSAGE_OVERHEAD_TOKENS;
  }
  return total;
}

/** 消息的字符数（与 token 估算同一份内容口径：文本 + 工具参数 JSON）。 */
export function estimateMessageChars(message: TokenizableMessage): number {
  let total = contentText(message.content).length;
  for (const call of message.tool_calls ?? []) {
    try {
      total += JSON.stringify(call.args ?? {}).length;
    } catch {
      // 忽略不可序列化参数
    }
  }
  return total;
}

/**
 * 把「token 目标」换算成 compressConversation 需要的**字符预算**。
 *
 * 为什么必须按当前这批消息换算：中文 ≈1 字/token、英文/代码 ≈3.6 字符/token。
 * 旧实现固定按 4 字符/token 反推（historyBudgetChars = window×1.2 字符），
 * 对中文相当于允许 1.2×窗口 token 的历史 —— 压缩永远不触发，直到上游 400。
 * 这里用这批消息自己的 token/字符比缩放，中英混排都能落在目标附近。
 */
export function budgetCharsForTokenTarget(
  messages: readonly TokenizableMessage[],
  targetTokens: number,
  options: { floorChars?: number } = {},
): number {
  const floorChars = Math.max(1000, Math.floor(options.floorChars ?? 4000));
  const tokens = estimateMessagesTokens(messages);
  const chars = messages.reduce((sum, message) => sum + estimateMessageChars(message), 0);
  if (tokens <= 0 || chars <= 0) return Math.max(floorChars, Math.floor(targetTokens));
  // 比例做防御性夹取：异常内容（纯符号/超长 base64）不应把预算算到天上或地下。
  const ratio = Math.max(0.25, Math.min(4, chars / tokens));
  return Math.max(floorChars, Math.floor(targetTokens * ratio));
}

/** loop 压缩选项（全部可选，默认值面向「128k 上下文 + 中文会话」调过）。 */
export interface LoopCompressOptions {
  /** 模型上下文窗口（tokens）；必填，压缩阈值都按它算。 */
  contextWindowTokens: number;
  /** 触发压缩的占比（占窗口，默认 0.75）。 */
  triggerRatio?: number;
  /**
   * 压缩目标占比（占窗口，默认 0.55，软目标）：尽量压到它以下；
   * stillOverBudget 仍以触发阈值为准（高于目标但未高于触发线不算溢出）。
   */
  targetRatio?: number;
  /** 首次原样保留的最近消息条数（默认 12）。 */
  keepRecent?: number;
  /** 收紧时的保留下限（默认 4）：再少就会丢掉「刚做完什么」。 */
  minKeepRecent?: number;
  /** 纪要里每条早期消息保留的字符数（默认 200）。 */
  summaryItemChars?: number;
  /** 纪要最多保留的行数（默认 60）：超出时优先保留目标/约束与最近进展。 */
  maxSummaryLines?: number;
  /** 整条纪要（含标记）的硬字符上限；默认取目标 token 的 50%。 */
  maxSummaryChars?: number;
  /** 工具 schema 的 token 数（由调用方用 estimateToolsTokens 计算）。 */
  toolsTokens?: number;
  /** 消息与工具之外的已知开销 token（如未写入 messages 的稳定段/当前输入）。 */
  overheadTokens?: number;
  /** 上一轮请求返回的真实 input tokens（由调用方记录）；仅作为触发下界，绝不小于估算。 */
  measuredInputTokens?: number;
}

/** 一次上下文快照（UI 进度环直接消费）。 */
export interface LoopContextStats {
  /** 估算/实测的 prompt 总量 = 消息 + 工具 schema + 已知开销；有实测时取较大者。 */
  usedTokens: number;
  messageTokens: number;
  toolsTokens: number;
  windowTokens: number;
  /** usedTokens / windowTokens（0~1+）。 */
  ratio: number;
  /** 已知额外开销（当调用方提供时）。 */
  overheadTokens?: number;
  /** 上一轮真实 input tokens（当调用方提供时）。 */
  measuredInputTokens?: number;
  /** 触发这次判断的阈值 / 目标阈值（诊断用）。 */
  triggerTokens?: number;
  targetTokens?: number;
  /** 本次判断以估算还是上一轮实测为准（诊断用）。 */
  triggerSource?: "estimated" | "measured";
}

export interface LoopCompressResult<T extends TokenizableMessage> {
  /** 压缩后的消息（未压缩时是原数组的浅拷贝）。 */
  messages: T[];
  compressed: boolean;
  /** 进入纪要的早期消息条数。 */
  droppedCount: number;
  /** 实际保留的最近消息条数。 */
  keepRecent: number;
  beforeTokens: number;
  afterTokens: number;
  /** 压缩后的上下文快照（未压缩时也给出，UI 用它画进度环）。 */
  stats: LoopContextStats;
  /** 穷尽收紧后仍高于触发阈值（调用方应给出可见提示）。 */
  stillOverBudget?: boolean;
  /** 一句人读摘要（未压缩时为空串）。 */
  summary: string;
  /** 触发/结果诊断（新增字段均可选，保持旧消费者兼容）。 */
  triggerSource?: "estimated" | "measured";
  estimatedTokens?: number;
  measuredInputTokens?: number;
  toolsTokens?: number;
  overheadTokens?: number;
  triggerTokens?: number;
  targetTokens?: number;
  summaryChars?: number;
  summaryLines?: number;
  maxSummaryChars?: number;
}

/** 单条早期消息 → 一行纪要（工具调用保留工具名与关键参数）。 */
function summarizeForLoop(message: TokenizableMessage, itemChars: number, toolName?: string): string {
  const role =
    message.role === "user"
      ? "用户"
      : message.role === "assistant"
        ? "助手"
        : message.role === "tool"
          ? "工具结果"
          : message.role;
  const text = contentText(message.content);
  const suffix = summaryToolSuffix(message, itemChars, toolName);
  const clipped = clipCompressedText(text, Math.max(0, itemChars - suffix.length));
  return `- ${role}：${clipped}${suffix}`;
}

/** 参与折叠的消息条数（排除旧摘要合成消息，它不计入「被压缩的原始消息」）。 */
function countDropped(messages: readonly TokenizableMessage[]): number {
  return messages.filter((message) => !isCompressedSummaryMessage(message)).length;
}

/**
 * loop 内上下文压缩：每轮 LLM 请求前调用（纯函数）。
 *
 * 策略：
 *   1. system 消息（稳定提示 + 上一版纪要之外的系统段）永远保留在最前；
 *   2. 最近 N 条原样保留；边界若落在 tool 消息上，回头补齐它的 assistant(tool_calls)，
 *      保证「assistant 调用 → tool 结果」不被切开；
 *   3. 更早的消息折叠进滚动纪要（上一版纪要原样带过来，不二次摘要）；
 *   4. 有上一轮真实 usage 时，以真实输入作为触发下界；一次进入目标就返回；
 *      否则逐步收紧保留条数/纪要长度，最多 8 轮；仍超阈值 → stillOverBudget。
 */
export function compressForLoop<T extends TokenizableMessage>(
  messages: readonly T[],
  options: LoopCompressOptions,
): LoopCompressResult<T> {
  const windowTokens = Math.max(1024, Math.floor(options.contextWindowTokens));
  const triggerRatio = Math.min(0.98, Math.max(0.3, options.triggerRatio ?? 0.75));
  const targetRatio = Math.min(triggerRatio, Math.max(0.2, options.targetRatio ?? 0.55));
  const triggerTokens = Math.floor(windowTokens * triggerRatio);
  const targetTokens = Math.floor(windowTokens * targetRatio);
  const toolsTokens = Math.max(0, Math.floor(options.toolsTokens ?? 0));
  const overheadTokens = Math.max(0, Math.floor(options.overheadTokens ?? 0));
  const measuredInputTokens = Math.max(0, Math.floor(options.measuredInputTokens ?? 0));
  let itemChars = Math.max(40, Math.floor(options.summaryItemChars ?? 200));
  const maxLines = Math.max(1, Math.floor(options.maxSummaryLines ?? 60));
  // 纪要硬上限：默认占目标 token 的 50%（chars≈tokens 对中文成立；英文下这只会更保守）。
  const maxSummaryChars = Math.max(
    LOOP_SUMMARY_MARKER.length + 1,
    Math.floor(options.maxSummaryChars ?? Math.max(400, Math.floor(targetTokens * 0.5))),
  );
  const minKeepRecent = Math.max(2, Math.floor(options.minKeepRecent ?? 4));

  const messageTokens = estimateMessagesTokens(messages);
  const estimatedTokens = messageTokens + toolsTokens + overheadTokens;
  const usedInputTokens = Math.max(estimatedTokens, measuredInputTokens);
  const triggerSource: "estimated" | "measured" = measuredInputTokens > estimatedTokens ? "measured" : "estimated";
  const beforeTokens = usedInputTokens;
  const snapshot = (used: number, messageTokenCount = messageTokens): LoopContextStats => ({
    usedTokens: used,
    // messageTokens 是「消息本身」的口径，始终按当前消息估算，不能用 used - extras：
    // 实测 input 大于估算时，后者会把测量差额外算成消息 token。
    messageTokens: messageTokenCount,
    toolsTokens,
    windowTokens,
    ratio: windowTokens > 0 ? used / windowTokens : 0,
    ...(overheadTokens > 0 ? { overheadTokens } : {}),
    ...(measuredInputTokens > 0 ? { measuredInputTokens } : {}),
    triggerTokens,
    targetTokens,
    triggerSource,
  });

  const unchanged = (): LoopCompressResult<T> => ({
    messages: [...messages],
    compressed: false,
    droppedCount: 0,
    keepRecent: 0,
    beforeTokens: usedInputTokens,
    afterTokens: usedInputTokens,
    stats: snapshot(usedInputTokens),
    summary: "",
    triggerSource,
    estimatedTokens,
    ...(measuredInputTokens > 0 ? { measuredInputTokens } : {}),
    toolsTokens,
    overheadTokens,
    triggerTokens,
    targetTokens,
    maxSummaryChars,
  });

  // 没到触发线 / 消息太少：不动（压缩本身也有信息损耗，不能无谓触发）。
  // 若实测/开销已经越线但确实只有 <=2 条消息，则如实标记 stillOverBudget（无可压缩空间）。
  if (usedInputTokens <= triggerTokens || messages.length <= 2) {
    const unchangedResult = unchanged();
    return usedInputTokens > triggerTokens ? { ...unchangedResult, stillOverBudget: true } : unchangedResult;
  }

  const systems = messages.filter(
    (message) => message.role === "system" && !isCompressedSummaryMessage(message),
  ) as T[];
  const previousSummary = messages
    .filter((message) => isCompressedSummaryMessage(message))
    .map((message) => summaryBodyOf(message))
    .filter(Boolean)
    .join(NEWLINE);
  const conversation = messages.filter(
    (message) => message.role !== "system" && !isCompressedSummaryMessage(message),
  ) as T[];
  if (conversation.length <= 1) return { ...unchanged(), stillOverBudget: true };
  const toolNames = toolNameMap(messages);

  let keepRecent = Math.min(
    Math.max(minKeepRecent, Math.floor(options.keepRecent ?? 12)),
    Math.max(minKeepRecent, conversation.length - 1),
  );

  for (let attempt = 0; attempt < 8; attempt += 1) {
    // 边界落在 tool 消息上：回退到工具交换之前（不丢弃结果，整段交换一起进纪要）。
    const cut = alignToolBoundary(conversation, conversation.length - keepRecent);
    if (cut <= 0) {
      // 与 compressConversation 同理：初始切点落在工具交换中间被回退到 0 时，
      // 继续收紧保留条数/纪要长度，越过这个工具交换再试，穷尽后再报告无法压缩。
      const nextKeep = Math.min(
        Math.max(minKeepRecent, Math.floor(keepRecent * 0.7)),
        Math.max(minKeepRecent, conversation.length - 1),
      );
      if (nextKeep >= keepRecent) return { ...unchanged(), stillOverBudget: true };
      keepRecent = nextKeep;
      itemChars = Math.max(60, Math.floor(itemChars * 0.7));
      continue;
    }

    const older = conversation.slice(0, cut);
    const recent = conversation.slice(cut);
    const lines = older.map((message) =>
      summarizeForLoop(
        message,
        itemChars,
        message.tool_call_id ? toolNames.get(message.tool_call_id) : undefined,
      ),
    );
    const bodyBudget = maxSummaryChars - LOOP_SUMMARY_MARKER.length - 1;
    const body = mergeSummaryLines(previousSummary, lines, maxLines, bodyBudget);
    let summaryContent = `${LOOP_SUMMARY_MARKER}\n${body}`;
    if (summaryContent.length > maxSummaryChars) summaryContent = summaryContent.slice(0, maxSummaryChars);
    const summaryMessage = {
      role: "system" as const,
      content: summaryContent,
    } as unknown as T;
    const next = [...systems, summaryMessage, ...recent];
    const nextMessageTokens = estimateMessagesTokens(next);
    const afterTokens = nextMessageTokens + toolsTokens + overheadTokens;
    const actualSummaryLines = body ? body.split(/\r?\n/).filter((line) => line.trim()).length : 0;

    if (afterTokens <= targetTokens || attempt === 7) {
      return {
        messages: next,
        compressed: true,
        droppedCount: countDropped(older),
        keepRecent: recent.length,
        beforeTokens,
        afterTokens,
        stats: snapshot(afterTokens, nextMessageTokens),
        ...(afterTokens > triggerTokens ? { stillOverBudget: true } : {}),
        summary: `loop 上下文压缩：${countDropped(older)} 条早期消息 → 纪要（${beforeTokens} → ${afterTokens} tokens）`,
        triggerSource,
        estimatedTokens,
        ...(measuredInputTokens > 0 ? { measuredInputTokens } : {}),
        toolsTokens,
        overheadTokens,
        triggerTokens,
        targetTokens,
        summaryChars: summaryContent.length,
        summaryLines: actualSummaryLines,
        maxSummaryChars,
      };
    }
    // 两个收紧杠杆：保留条数（最近消息本身过大时）与每条纪要长度（早期消息过多时）。
    // 只收 keepRecent 会在「早期消息很多」时越压越大（更多消息进入纪要），所以必须同时收 itemChars。
    keepRecent = Math.min(
      Math.max(minKeepRecent, Math.floor(keepRecent * 0.7)),
      Math.max(minKeepRecent, conversation.length - 1),
    );
    itemChars = Math.max(60, Math.floor(itemChars * 0.7));
  }

  // 理论不可达（循环内 attempt===7 必返回）
  return { ...unchanged(), stillOverBudget: true };
}
