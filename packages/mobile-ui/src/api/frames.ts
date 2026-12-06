/**
 * WS 帧解析（内核 + 审批 + 终端），以及 /api/view 投影的宽容校验。
 *
 * 硬约束：
 *   · 坏帧返回 null，绝不抛异常打断连接（错误由调用方提示，而不是让界面白屏）；
 *   · 只接受宿主真实发出的字段形状；测试用真实帧形状驱动，防止与 host 协议漂移；
 *   · 终端帧与内核帧共用一个 socket 吗？不——终端是独立 /ws/terminal，但解析入口
 *     复用同一个函数（按 type 分派），调用方按自己关心的子集过滤。
 */
import type { KernelProjectionSource, KernelWireEvent } from "loopsoar-ui/kernelStreamState";

import type {
  ApprovalRequestView,
  AskRequestView,
  HostServerFrame,
  MobileLlmInfo,
  ShellAvailability,
  TerminalInfo,
  TerminalServerFrame,
  TodoItem,
} from "./types.js";

type JsonRecord = Record<string, unknown>;

export function asRecord(value: unknown): JsonRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null;
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** 宿主 WS 帧总入口：坏 JSON / 未知 type → null。 */
export function parseHostServerFrame(raw: string): HostServerFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  return asHostServerFrame(value);
}

export function asHostServerFrame(value: unknown): HostServerFrame | null {
  const record = asRecord(value);
  if (!record) return null;
  switch (record.type) {
    case "hello":
      return asHelloFrame(record);
    case "events":
      return asEventsFrame(record);
    case "approval/request": {
      const request = asApprovalRequest(record.request);
      return request ? { type: "approval/request", request } : null;
    }
    case "approval/resolved": {
      const requestId = nonEmptyString(record.requestId);
      return requestId ? { type: "approval/resolved", requestId } : null;
    }
    case "approval/result": {
      const requestId = nonEmptyString(record.requestId);
      const resolved = asBoolean(record.resolved);
      return requestId && resolved !== undefined
        ? { type: "approval/result", requestId, resolved }
        : null;
    }
    case "ask/request": {
      const request = asAskRequest(record.request);
      return request ? { type: "ask/request", request } : null;
    }
    case "ask/resolved": {
      const requestId = nonEmptyString(record.requestId);
      return requestId ? { type: "ask/resolved", requestId } : null;
    }
    case "todos/updated": {
      const todos = asTodos(record.todos);
      if (!todos) return null;
      return { type: "todos/updated", sessionId: asString(record.sessionId) ?? "", todos };
    }
    case "session/updated": {
      const sessionId = nonEmptyString(record.sessionId);
      return sessionId ? { type: "session/updated", sessionId } : null;
    }
    case "pong":
      return { type: "pong", ts: asNumber(record.ts) ?? Date.now() };
    case "error":
      return { type: "error", message: asString(record.message) ?? "宿主返回未知错误" };
    default:
      return asTerminalServerFrame(record);
  }
}

function asHelloFrame(record: JsonRecord): HostServerFrame | null {
  // protocol/instanceId 是排障最小信息；缺失说明不是本宿主的 hello，直接丢弃。
  const protocol = asNumber(record.protocol);
  const instanceId = asString(record.instanceId);
  if (protocol === undefined || instanceId === undefined) return null;
  const sessionIdRaw = record.sessionId;
  const sessionId =
    sessionIdRaw === null ? null : nonEmptyString(sessionIdRaw) ?? null;
  return {
    type: "hello",
    protocol,
    instanceId,
    sessionId,
    cursor: asNumber(record.cursor) ?? 0,
    lastSeq: asNumber(record.lastSeq) ?? 0,
    retainedFrom: asNumber(record.retainedFrom) ?? 0,
    needsResync: asBoolean(record.needsResync) ?? false,
    llm: asLlmInfo(record.llm),
  };
}

function asLlmInfo(value: unknown): MobileLlmInfo {
  const record = asRecord(value);
  if (!record) return { mode: "mock", configured: false };
  const mode = record.mode;
  const normalizedMode =
    mode === "openai" || mode === "anthropic" || mode === "mock" || mode === "demo" ? mode : "mock";
  const llm: MobileLlmInfo = { mode: normalizedMode, configured: asBoolean(record.configured) ?? false };
  const model = asString(record.model);
  const baseUrl = asString(record.baseUrl);
  if (model !== undefined) llm.model = model;
  if (baseUrl !== undefined) llm.baseUrl = baseUrl;
  return llm;
}

function asEventsFrame(record: JsonRecord): HostServerFrame | null {
  const events = asKernelEvents(record.events);
  if (!events) return null;
  return {
    type: "events",
    events,
    cursor: asNumber(record.cursor) ?? 0,
    lastSeq: asNumber(record.lastSeq) ?? 0,
  };
}

/** 事件数组校验：seq/type/sessionId/ts 是 reducer 的硬依赖，缺一个就整帧丢弃（可重拉）。 */
export function asKernelEvents(value: unknown): KernelWireEvent[] | null {
  if (!Array.isArray(value)) return null;
  const events: KernelWireEvent[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) return null;
    const seq = asNumber(record.seq);
    const type = asString(record.type);
    const sessionId = asString(record.sessionId);
    const ts = asNumber(record.ts);
    if (seq === undefined || type === undefined || sessionId === undefined || ts === undefined) {
      return null;
    }
    const event: KernelWireEvent = { seq, type, sessionId, ts };
    if (record.data !== undefined) event.data = record.data;
    const turn = asNumber(record.turn);
    const step = asNumber(record.step);
    if (turn !== undefined) event.turn = turn;
    if (step !== undefined) event.step = step;
    events.push(event);
  }
  return events;
}

export function asApprovalRequest(value: unknown): ApprovalRequestView | null {
  const record = asRecord(value);
  if (!record) return null;
  const requestId = nonEmptyString(record.requestId);
  if (!requestId) return null;
  const request: ApprovalRequestView = {
    requestId,
    toolName: nonEmptyString(record.toolName) ?? "未知工具",
  };
  const sessionId = asString(record.sessionId);
  const target = asString(record.target);
  const kind = asString(record.kind);
  const category = asString(record.category);
  const reason = asString(record.reason);
  if (sessionId !== undefined) request.sessionId = sessionId;
  if (target !== undefined) request.target = target;
  if (kind !== undefined) request.kind = kind;
  if (category !== undefined) request.category = category;
  if (reason !== undefined) request.reason = reason;
  return request;
}

/** 询问卡：requestId/question 必需，options 只保留非空字符串。 */
export function asAskRequest(value: unknown): AskRequestView | null {
  const record = asRecord(value);
  if (!record) return null;
  const requestId = nonEmptyString(record.requestId);
  const question = asString(record.question);
  if (!requestId || question === undefined) return null;
  const request: AskRequestView = {
    requestId,
    question,
    sessionId: asString(record.sessionId) ?? "",
  };
  const header = asString(record.header);
  if (header !== undefined && header.length > 0) request.header = header;
  if (Array.isArray(record.options)) {
    const options = record.options.filter(
      (item): item is string => typeof item === "string" && item.length > 0,
    );
    if (options.length > 0) request.options = options;
  }
  return request;
}

/** 待办清单：坏条目跳过（不是坏帧），status 归一为三态。 */
export function asTodos(value: unknown): TodoItem[] | null {
  if (!Array.isArray(value)) return null;
  const todos: TodoItem[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const content = asString(record.content);
    if (!content) continue;
    const status = record.status;
    todos.push({
      content,
      status: status === "in_progress" || status === "completed" ? status : "pending",
    });
  }
  return todos;
}

/* ------------------------------- 终端帧 ------------------------------- */

export function asTerminalServerFrame(value: unknown): TerminalServerFrame | null {
  const record = asRecord(value);
  if (!record) return null;
  switch (record.type) {
    case "terminal.profiles": {
      const profiles = asShellProfiles(record.profiles);
      if (!profiles) return null;
      const frame: TerminalServerFrame = { type: "terminal.profiles", profiles };
      const requestId = asString(record.requestId);
      if (requestId !== undefined) frame.requestId = requestId;
      return frame;
    }
    case "terminal.opened": {
      const terminal = asTerminalInfo(record.terminal);
      if (!terminal) return null;
      const frame: TerminalServerFrame = { type: "terminal.opened", terminal };
      const requestId = asString(record.requestId);
      if (requestId !== undefined) frame.requestId = requestId;
      return frame;
    }
    case "terminal.state": {
      const terminal = asTerminalInfo(record.terminal);
      return terminal ? { type: "terminal.state", terminal } : null;
    }
    case "terminal.data":
    case "terminal.history": {
      const terminalId = nonEmptyString(record.terminalId);
      const data = asString(record.data);
      if (!terminalId || data === undefined) return null;
      return record.type === "terminal.data"
        ? { type: "terminal.data", terminalId, data }
        : { type: "terminal.history", terminalId, data };
    }
    case "terminal.exit": {
      const terminalId = nonEmptyString(record.terminalId);
      if (!terminalId) return null;
      const code = record.code === null ? null : asNumber(record.code);
      if (code === undefined) return null;
      const frame: TerminalServerFrame = { type: "terminal.exit", terminalId, code };
      const signal = record.signal === null ? null : asString(record.signal);
      if (signal !== undefined) frame.signal = signal;
      return frame;
    }
    case "terminal.resize_ack": {
      const terminalId = nonEmptyString(record.terminalId);
      const applied = asBoolean(record.applied);
      const cols = asNumber(record.cols);
      const rows = asNumber(record.rows);
      if (!terminalId || applied === undefined || cols === undefined || rows === undefined) {
        return null;
      }
      return { type: "terminal.resize_ack", terminalId, applied, cols, rows };
    }
    case "terminal.error": {
      const code = asString(record.code) ?? "unknown";
      const frame: TerminalServerFrame = {
        type: "terminal.error",
        code,
        message: asString(record.message) ?? `终端错误（${code}）`,
      };
      const requestId = asString(record.requestId);
      if (requestId !== undefined) frame.requestId = requestId;
      return frame;
    }
    default:
      return null;
  }
}

export function asShellProfiles(value: unknown): ShellAvailability[] | null {
  if (!Array.isArray(value)) return null;
  const profiles: ShellAvailability[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) return null;
    const key = nonEmptyString(record.key);
    if (!key) return null;
    const profile: ShellAvailability = {
      key,
      label: asString(record.label) ?? key,
      command: asString(record.command) ?? key,
      available: asBoolean(record.available) ?? false,
    };
    const reason = asString(record.reason);
    const suggestion = asString(record.suggestion);
    if (reason !== undefined) profile.reason = reason;
    if (suggestion !== undefined) profile.suggestion = suggestion;
    profiles.push(profile);
  }
  return profiles;
}

export function asTerminalInfo(value: unknown): TerminalInfo | null {
  const record = asRecord(value);
  if (!record) return null;
  const terminalId = nonEmptyString(record.terminalId);
  const state = record.state;
  if (!terminalId) return null;
  if (state !== "starting" && state !== "ready" && state !== "exited" && state !== "error") {
    return null;
  }
  const terminal: TerminalInfo = {
    terminalId,
    sessionId: asString(record.sessionId) ?? "",
    profile: asString(record.profile) ?? "",
    label: asString(record.label) ?? "",
    cwd: asString(record.cwd) ?? "",
    state,
    startedAt: asNumber(record.startedAt) ?? 0,
  };
  const pid = asNumber(record.pid);
  const reason = asString(record.reason);
  if (pid !== undefined) terminal.pid = pid;
  if (reason !== undefined) terminal.reason = reason;
  return terminal;
}

/* ---------------------------- /api/view 投影 ---------------------------- */

export function asKernelProjection(value: unknown): KernelProjectionSource | null {
  const record = asRecord(value);
  if (!record) return null;
  const sessionId = nonEmptyString(record.sessionId);
  if (!sessionId) return null;
  const tools: KernelProjectionSource["tools"] = [];
  if (Array.isArray(record.tools)) {
    for (const item of record.tools) {
      const tool = asRecord(item);
      if (!tool) continue;
      const toolCallId = nonEmptyString(tool.toolCallId);
      const toolName = nonEmptyString(tool.toolName);
      if (!toolCallId || !toolName) continue;
      const projectionTool: KernelProjectionSource["tools"][number] = {
        toolCallId,
        toolName,
        status: asString(tool.status) ?? "ok",
      };
      const content = asString(tool.content);
      const error = asString(tool.error);
      if (content !== undefined) projectionTool.content = content;
      if (error !== undefined) projectionTool.error = error;
      if (tool.args !== undefined) projectionTool.args = tool.args;
      tools.push(projectionTool);
    }
  }
  const projection: KernelProjectionSource = {
    sessionId,
    status: asString(record.status) ?? "idle",
    finalText: asString(record.finalText) ?? "",
    turn: asNumber(record.turn) ?? 0,
    tools,
    lastSeq: asNumber(record.lastSeq) ?? 0,
  };
  const reasoning = asString(record.reasoning);
  if (reasoning !== undefined) projection.reasoning = reasoning;
  if (Array.isArray(record.progress)) projection.progress = record.progress;
  if (record.context !== undefined) projection.context = record.context;
  return projection;
}

function nonEmptyString(value: unknown): string | undefined {
  const text = asString(value);
  return text && text.length > 0 ? text : undefined;
}
