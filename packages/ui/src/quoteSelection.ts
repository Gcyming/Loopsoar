/**
 * 选中即引用（引用任意对话片段去提问）。
 *
 * 主流 Agent（ChatGPT / Claude / Cursor）的做法一致：在消息里选中文字后浮出小工具条，
 * 点「引用」把选中的那段话作为引用块塞进输入框，用户接着写自己的问题。
 * 这里把「从 DOM Selection 到可发送文本」的判定抽成纯函数：
 *   · 只认消息行内的选区（在侧栏/工具条里拖选不该弹引用按钮）；
 *   · 多行文本逐行加 ">"，拼成标准 Markdown 引用块（模型能稳定识别"这是在引用"）；
 *   · 附带一行来源标注（谁说的），避免模型把引用误当成用户的请求。
 */

/** 引用来源：用户自己的话 / Agent 的回复。 */
export type QuoteRole = "user" | "assistant";

export interface QuotePayload {
  /** 选中原文（已去首尾空白，保留内部换行）。 */
  text: string;
  role: QuoteRole;
  /** 触发引用的消息 id（用于去重/滚动定位；可能为空）。 */
  messageId?: string;
}

export type QuotedMessageSegment =
  | { kind: "quote"; text: string; source: string }
  | { kind: "text"; text: string };

/** 单次引用最多携带的字符数：整段复制会把输入框塞满，也会浪费上下文。 */
export const QUOTE_MAX_CHARS = 4000;

/** 消息行上的标记（ChatMessageView 打在 .msg-row 上）。 */
export const MESSAGE_ROW_SELECTOR = "[data-rail-role]";

/**
 * 从当前 Selection 提取引用内容；不满足条件返回 null。
 *
 * @param selection 浏览器 Selection（可为 null）
 * @param container 允许的选区容器（消息滚动区）；选区必须落在这个元素内
 */
export function readQuoteFromSelection(
  selection: Selection | null,
  container: HTMLElement | null,
): QuotePayload | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  if (!container) return null;
  const raw = selection.toString().trim();
  if (!raw) return null;

  const range = selection.getRangeAt(0);
  const anchorNode = range.commonAncestorContainer;
  const anchorEl =
    anchorNode.nodeType === Node.ELEMENT_NODE
      ? (anchorNode as HTMLElement)
      : anchorNode.parentElement;
  if (!anchorEl || !container.contains(anchorEl)) return null;

  // 选区必须落在某条消息行里（侧栏标题、工具条按钮不参与引用）。
  const row = anchorEl.closest(MESSAGE_ROW_SELECTOR);
  if (!row || !container.contains(row)) return null;

  const roleAttr = row.getAttribute("data-rail-role");
  const role: QuoteRole = roleAttr === "user" ? "user" : "assistant";
  const messageId = row.getAttribute("data-message-id") ?? undefined;
  const text = raw.length > QUOTE_MAX_CHARS ? `${raw.slice(0, QUOTE_MAX_CHARS)}…` : raw;
  return { text, role, ...(messageId ? { messageId } : {}) };
}

/** 选区在视口中的包围盒（工具条据此定位）；折叠/不可见时返回 null。 */
export function selectionRect(selection: Selection | null): { left: number; top: number; right: number; bottom: number } | null {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return null;
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}

/**
 * 生成塞进输入框的引用块：
 *
 *   > 第一行
 *   > 第二行
 *
 *   —— 引用自 Loopsoar 的回复
 *
 * 结尾留一个空行，用户的光标正好落在引用下面是写问题的地方。
 */
export function buildQuoteText(
  quote: QuotePayload,
  labels: { fromUser: string; fromAssistant: string },
): string {
  const quoted = quote.text
    .split(/\r?\n/)
    .map((line) => (line.trim() ? `> ${line}` : ">"))
    .join("\n");
  const source = quote.role === "user" ? labels.fromUser : labels.fromAssistant;
  return `${quoted}\n\n—— ${source}\n\n`;
}

/**
 * 把发送后的“引用块 + 来源 + 用户正文”还原成结构化展示。
 * 模型输入仍保留标准 Markdown；渲染层不再把 `>` 与来源横线当普通文字露出来。
 */
export function parseQuotedMessage(text: string): QuotedMessageSegment[] {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const segments: QuotedMessageSegment[] = [];
  let textLines: string[] = [];
  const flushText = (): void => {
    const value = textLines.join("\n").trim();
    if (value) segments.push({ kind: "text", text: value });
    textLines = [];
  };
  let i = 0;
  while (i < lines.length) {
    const first = /^\s*>\s?(.*)$/.exec(lines[i]);
    if (!first) {
      textLines.push(lines[i]);
      i += 1;
      continue;
    }
    let j = i;
    const quoted: string[] = [];
    while (j < lines.length) {
      const match = /^\s*>\s?(.*)$/.exec(lines[j]);
      if (!match) break;
      quoted.push(match[1]);
      j += 1;
    }
    let k = j;
    while (k < lines.length && !lines[k].trim()) k += 1;
    const source = k < lines.length ? /^\s*——\s*(.+?)\s*$/.exec(lines[k]) : null;
    if (!source) {
      for (let p = i; p < j; p += 1) textLines.push(lines[p]);
      i = j;
      continue;
    }
    flushText();
    segments.push({ kind: "quote", text: quoted.join("\n"), source: source[1] });
    i = k + 1;
    while (i < lines.length && !lines[i].trim()) i += 1;
  }
  flushText();
  return segments;
}
