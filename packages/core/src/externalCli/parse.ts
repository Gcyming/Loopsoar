/**
 * 输出解析：把外部 CLI 的一行 stdout 归一成事件（纯函数，可单测）。
 *
 * 为什么是「宽容解析」而不是「严格按 schema」：
 *   · 这些 CLI 的 JSON 事件格式随版本变动，且没有一个承诺稳定；
 *   · 但它们有一个共同不变式：**不认识的元数据行可以忽略，纯文本行就是正文**。
 * 于是解析器分三层兜底：
 *   ① 已知 JSON 事件 → 精确提取（增量文本 / 思考 / 工具 / 会话 id / 结果）；
 *   ② 不认识但像 JSON → 尝试常见字段（text / response / message / content）后丢弃；
 *   ③ 不是 JSON → 整行当正文（Hermes 这类纯文本 CLI 走这条）。
 *
 * 唯一的状态是「本轮是否已经出现过增量」：Claude 同时给 stream_event 增量和 assistant 整块，
 * 两个都输出会让每句话重复两遍。
 */
import type { ExternalCliEvent, ExternalCliKind } from "./types.js";

export interface ParseState {
  /** 已见过增量事件（stream_event / agent_message 等）：整块消息就不再重复输出。 */
  sawDelta: boolean;
  /** 已记录的外部会话 id（避免每行都推送一次）。 */
  sessionId?: string;
}

export function createParseState(): ParseState {
  return { sawDelta: false };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 从 Claude 的 message.content 数组里取文本（只取 text 块，工具结果不算正文）。 */
function claudeContentText(message: unknown): string {
  const record = asRecord(message);
  const content = record?.content;
  if (!Array.isArray(content)) return "";
  let out = "";
  for (const block of content) {
    const item = asRecord(block);
    if (!item) continue;
    if (item.type === "text") out += textOf(item.text);
  }
  return out;
}

/** Claude Code stream-json 的一行。 */
function parseClaudeLine(record: Record<string, unknown>, state: ParseState): ExternalCliEvent[] {
  const events: ExternalCliEvent[] = [];
  const sessionId = textOf(record.session_id);
  if (sessionId && state.sessionId !== sessionId) {
    state.sessionId = sessionId;
    events.push({ type: "session", sessionId });
  }

  const type = textOf(record.type);
  if (type === "stream_event") {
    const event = asRecord(record.event);
    if (!event) return events;
    if (event.type === "content_block_delta") {
      const delta = asRecord(event.delta);
      if (!delta) return events;
      if (delta.type === "text_delta") {
        const text = textOf(delta.text);
        if (text) {
          state.sawDelta = true;
          events.push({ type: "text", text });
        }
      } else if (delta.type === "thinking_delta") {
        const text = textOf(delta.thinking);
        if (text) events.push({ type: "reasoning", text });
      }
    }
    return events;
  }

  if (type === "assistant") {
    // 有增量则不重复；没有增量（用户没开 --include-partial-messages）才用整块。
    if (!state.sawDelta) {
      const text = claudeContentText(record.message);
      if (text) events.push({ type: "text", text });
    }
    return events;
  }

  if (type === "result") {
    const failure = record.is_error === true || textOf(record.subtype) !== "success";
    const finalText = textOf(record.result);
    if (failure) {
      events.push({ type: "error", message: finalText || "Claude Code 返回失败" });
    }
    events.push({ type: "done", ...(finalText ? { finalText } : {}) });
    return events;
  }

  // system / user(tool_result) / 其它元数据：忽略。
  return events;
}

/** Codex exec --json 的一行：事件包在 msg 里。 */
function parseCodexLine(record: Record<string, unknown>, state: ParseState): ExternalCliEvent[] {
  const events: ExternalCliEvent[] = [];
  const sessionId = textOf(record.session_id) || textOf(record.conversation_id);
  if (sessionId && state.sessionId !== sessionId) {
    state.sessionId = sessionId;
    events.push({ type: "session", sessionId });
  }
  const msg = asRecord(record.msg) ?? record;
  const type = textOf(msg.type);

  if (type === "agent_message" || type === "assistant_message") {
    const text = textOf(msg.message) || textOf(msg.text) || claudeContentText(msg);
    if (text) {
      state.sawDelta = true;
      events.push({ type: "text", text });
    }
    return events;
  }
  if (type === "agent_reasoning" || type === "reasoning") {
    const text = textOf(msg.text) || textOf(msg.message);
    if (text) events.push({ type: "reasoning", text });
    return events;
  }
  if (type === "exec_command_begin" || type === "mcp_tool_call_begin" || type === "tool_call") {
    const name = textOf(msg.command) || textOf(msg.tool) || textOf(msg.name) || "tool";
    events.push({ type: "tool", name: name.slice(0, 120) });
    return events;
  }
  if (type === "task_complete" || type === "turn_complete") {
    events.push({ type: "done" });
    return events;
  }
  if (type === "error" || type === "stream_error") {
    events.push({ type: "error", message: textOf(msg.message) || "Codex 返回错误" });
    return events;
  }
  return events;
}

/** OpenCode run --format json 的一行。 */
function parseOpencodeLine(record: Record<string, unknown>, state: ParseState): ExternalCliEvent[] {
  const events: ExternalCliEvent[] = [];
  const sessionId = textOf(record.sessionID) || textOf(record.sessionId) || textOf(record.session_id);
  if (sessionId && state.sessionId !== sessionId) {
    state.sessionId = sessionId;
    events.push({ type: "session", sessionId });
  }
  const part = asRecord(record.part) ?? asRecord(record.properties) ?? record;
  const type = textOf(record.type) || textOf(part.type);

  if (type === "text" || part.type === "text") {
    // OpenCode 的 text 事件带的是「累计后的整段」：只取增量尾巴，避免整段重复。
    const text = textOf(part.text) || textOf(record.text);
    if (text) {
      state.sawDelta = true;
      events.push({ type: "text", text });
    }
    return events;
  }
  if (type === "reasoning" || type === "thinking") {
    const text = textOf(part.text) || textOf(record.text);
    if (text) events.push({ type: "reasoning", text });
    return events;
  }
  if (type === "tool" || type === "tool_use") {
    const name = textOf(part.tool) || textOf(record.tool) || "tool";
    events.push({ type: "tool", name });
    return events;
  }
  if (type === "step_finish" || type === "done" || type === "finish") {
    events.push({ type: "done" });
    return events;
  }
  if (type === "error") {
    events.push({ type: "error", message: textOf(part.message) || textOf(record.message) || "OpenCode 返回错误" });
    return events;
  }
  return events;
}

/** Gemini --output-format json 的整块结果（单对象，不是 NDJSON）。 */
function parseGeminiLine(record: Record<string, unknown>, state: ParseState): ExternalCliEvent[] {
  const events: ExternalCliEvent[] = [];
  const response = textOf(record.response) || textOf(record.text);
  if (response) {
    state.sawDelta = true;
    events.push({ type: "text", text: response });
    events.push({ type: "done", finalText: response });
    return events;
  }
  const error = asRecord(record.error);
  if (error) {
    events.push({ type: "error", message: textOf(error.message) || "Gemini 返回错误" });
    return events;
  }
  return events;
}

/**
 * 解析一行。返回空数组 = 这一行没有可用内容（元数据 / 空行）。
 *
 * 注意 state 会被就地修改：调用方应为「一次调用」复用一个 state。
 */
export function parseExternalCliLine(
  kind: ExternalCliKind,
  line: string,
  state: ParseState,
): ExternalCliEvent[] {
  const raw = line.replace(/\r$/, "");
  if (!raw.trim()) return [];

  const trimmed = raw.trim();
  const looksJson = trimmed.startsWith("{") || trimmed.startsWith("[");
  if (!looksJson) {
    // 纯文本 CLI（hermes 等）：整行就是正文。
    state.sawDelta = true;
    return [{ type: "text", text: raw.endsWith("\n") ? raw : `${raw}\n` }];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // 看着像 JSON 但解析失败：当成正文（CLI 可能打印了带 { 的日志行）。
    state.sawDelta = true;
    return [{ type: "text", text: `${raw}\n` }];
  }

  const events: ExternalCliEvent[] = [];
  const records = Array.isArray(parsed) ? parsed.map(asRecord).filter((item): item is Record<string, unknown> => item !== null) : [];
  if (records.length > 0) {
    for (const record of records) events.push(...dispatch(kind, record, state));
    return events;
  }

  const record = asRecord(parsed);
  if (!record) return [];
  events.push(...dispatch(kind, record, state));

  // 兜底：这一行按 kind 没解析出任何东西，但里面有明显的文本字段（未知格式/新版本）。
  if (events.length === 0) {
    for (const key of ["text", "response", "message", "content", "output"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) {
        state.sawDelta = true;
        events.push({ type: "text", text: value });
        break;
      }
    }
  }
  return events;
}

function dispatch(kind: ExternalCliKind, record: Record<string, unknown>, state: ParseState): ExternalCliEvent[] {
  switch (kind) {
    case "claude":
      return parseClaudeLine(record, state);
    case "codex":
      return parseCodexLine(record, state);
    case "opencode":
      return parseOpencodeLine(record, state);
    case "gemini":
      return parseGeminiLine(record, state);
    case "hermes":
    case "custom":
    default: {
      // hermes/custom 默认是纯文本，但若打了 JSON 就按通用规则提取。
      const type = textOf(record.type);
      if (type === "result" || type === "done" || type === "complete") return [{ type: "done" }];
      if (type === "error") return [{ type: "error", message: textOf(record.message) || "外部 CLI 返回错误" }];
      return [];
    }
  }
}
