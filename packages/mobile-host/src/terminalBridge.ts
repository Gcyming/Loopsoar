/**
 * 终端 WS 桥：把 mobile-terminal 的协议帧与 TerminalManager 接起来。
 *
 * 宿主只做搬运与安全分片，不另起进程（ExecEngine/TerminalManager 是唯一执行源）。
 *
 * 关键坑：协议层 terminal.input 允许 64KB，但管理器执行层硬上限 16KB（TERMINAL_INPUT_MAX_BYTES）；
 * 这里按 UTF-8 字节切分，且不把 CRLF 拆到两个分片（拆了会把回车行拆坏）。
 */
import type { RawData, WebSocket } from "ws";
import {
  TerminalProtocolError,
  encodeTerminalServerMessage,
  parseTerminalClientMessage,
  type ShellProfileRegistry,
  type TerminalServerMessage,
} from "loopsoar-mobile-terminal";
import { MOBILE_HOST_TERMINAL_INPUT_CHUNK_BYTES } from "./protocol.js";
import type { TerminalBackend } from "./terminalBackend.js";

export interface AttachTerminalSocketOptions {
  /** 连接 URL 上的 ?sessionId=：连上后补发该会话已有终端的 state + history。 */
  sessionId?: string;
  /** 用于 terminal.profiles 帧（不传则返回空清单）。 */
  profiles?: ShellProfileRegistry;
}

/** 把一段输入按 UTF-8 字节切成分片：不在多字节字符中间、不在 CRLF 之间切断。 */
export function splitTerminalInput(data: string, maxBytes = MOBILE_HOST_TERMINAL_INPUT_CHUNK_BYTES): string[] {
  const bytes = Buffer.from(data, "utf8");
  if (bytes.length <= maxBytes) return [data];
  const chunks: string[] = [];
  let start = 0;
  while (start < bytes.length) {
    let end = Math.min(bytes.length, start + maxBytes);
    // 回退到 UTF-8 字符边界（continuation byte 10xxxxxx）
    while (end > start && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end -= 1;
    // CRLF 不拆分：分片正好落在 \r 后时把 \n 一起带上（多 1 字节可接受）
    if (end > start && end < bytes.length && bytes[end] === 0x0a && bytes[end - 1] === 0x0d) end += 1;
    if (end === start) end = Math.min(bytes.length, start + 1);
    chunks.push(bytes.subarray(start, end).toString("utf8"));
    start = end;
  }
  return chunks;
}

function rawToString(raw: RawData): string | Uint8Array {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw);
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  return raw;
}

export function attachTerminalSocket(
  socket: WebSocket,
  // 后端可以是系统终端（TerminalManager）或内置 shell（ShellTerminalManager）；
  // 协议与前端完全一致，差异只在 terminalBackend.ts 里对齐。
  manager: TerminalBackend,
  opts: AttachTerminalSocketOptions = {},
): () => void {
  const send = (message: TerminalServerMessage): void => {
    if (socket.readyState !== 1) return;
    try {
      socket.send(encodeTerminalServerMessage(message));
    } catch {
      // 连接已坏：等 close 清理
    }
  };

  // 重连补发：同一会话已有终端 → 先 state 再 history，前端可无闪烁恢复
  if (opts.sessionId) {
    for (const terminal of manager.listBySession(opts.sessionId)) {
      send({ type: "terminal.state", terminal });
      const history = manager.history(terminal.terminalId);
      if (history.length > 0) send({ type: "terminal.history", terminalId: terminal.terminalId, data: history });
    }
  }

  const offEvents = manager.onEvent((event) => {
    switch (event.type) {
      case "state":
        send({ type: "terminal.state", terminal: event.terminal });
        break;
      case "data":
        send({ type: "terminal.data", terminalId: event.terminalId, data: event.data });
        break;
      case "exit":
        send({ type: "terminal.exit", terminalId: event.terminalId, code: event.code, ...(event.signal ? { signal: event.signal } : {}) });
        break;
      case "error":
        // 协议帧不带 terminalId（TerminalServerErrorMessage 只认 code/message）
        send({ type: "terminal.error", code: event.code, message: event.terminalId ? event.terminalId + ": " + event.message : event.message });
        break;
    }
  });

  const handle = async (raw: string | Uint8Array): Promise<void> => {
    let message;
    try {
      message = parseTerminalClientMessage(raw);
    } catch (err) {
      if (err instanceof TerminalProtocolError) {
        send({ type: "terminal.error", code: err.code, message: err.message });
      } else {
        send({ type: "terminal.error", code: "invalid_payload", message: err instanceof Error ? err.message : String(err) });
      }
      return;
    }
    try {
      switch (message.type) {
        case "terminal.profiles": {
          const profiles = opts.profiles ? await opts.profiles.detectAll() : [];
          send({ type: "terminal.profiles", ...(message.requestId ? { requestId: message.requestId } : {}), profiles });
          break;
        }
        case "terminal.open": {
          const terminal = await manager.start({
            sessionId: message.sessionId ?? opts.sessionId ?? "mobile-terminal",
            ...(message.profile ? { profile: message.profile } : {}),
            ...(message.cwd ? { cwd: message.cwd } : {}),
            ...(message.label ? { label: message.label } : {}),
          });
          send({ type: "terminal.opened", ...(message.requestId ? { requestId: message.requestId } : {}), terminal });
          break;
        }
        case "terminal.input": {
          for (const chunk of splitTerminalInput(message.data)) {
            const result = manager.input(message.terminalId, chunk);
            if (!result.accepted) {
              send({ type: "terminal.error", code: "blocked", message: message.terminalId + ": " + (result.reason ?? "输入被拒绝") });
              break;
            }
          }
          break;
        }
        case "terminal.resize": {
          const result = manager.resize(message.terminalId, message.cols, message.rows);
          send({ type: "terminal.resize_ack", terminalId: message.terminalId, applied: result.applied, cols: result.cols, rows: result.rows });
          break;
        }
        case "terminal.close":
          manager.close(message.terminalId, "client-close");
          break;
        case "terminal.close_session":
          manager.closeSession(message.sessionId);
          break;
      }
    } catch (err) {
      const code = typeof (err as { code?: unknown })?.code === "string" ? String((err as { code: string }).code) : "internal_error";
      const message = err instanceof Error ? err.message : String(err);
      const suggestion = (err as { suggestion?: unknown })?.suggestion;
      send({ type: "terminal.error", code, message: typeof suggestion === "string" ? message + "（" + suggestion + "）" : message });
    }
  };

  const onMessage = (raw: RawData): void => {
    void handle(rawToString(raw));
  };
  socket.on("message", onMessage);

  let cleaned = false;
  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    offEvents();
    socket.off("message", onMessage);
  };
  socket.on("close", cleanup);
  socket.on("error", cleanup);
  return cleanup;
}
