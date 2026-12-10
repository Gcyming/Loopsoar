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

/**
 * 终端数据合批窗口。
 *
 * 为什么需要：命令输出是高频小块（编译器、`pnpm install`、`yes` 都是每几十字节一次）。
 * 一个数据块一帧 WS 消息，意味着每条命令几千帧——每帧都要 JSON 序列化、帧封装、
 * 前端解析、xterm 写入。手机上一次 `ls -R` 就能把主线程压满。
 *
 * 这里把 `terminal.data` 攒到一个窗口里合并发送；控制帧（state/exit/error）不参与合批，
 * 顺序会被显式 flush 保住。
 */
const DATA_FLUSH_MS = 16;
const DATA_FLUSH_BYTES = 32 * 1024;

export function attachTerminalSocket(
  socket: WebSocket,
  // 后端可以是系统终端（TerminalManager）或内置 shell（ShellTerminalManager）；
  // 协议与前端完全一致，差异只在 terminalBackend.ts 里对齐。
  manager: TerminalBackend,
  opts: AttachTerminalSocketOptions = {},
): () => void {
  /**
   * 待合并的输出：按 terminalId 累积。
   *
   * 为什么按终端分组：多条终端可能同时输出（后台任务 + 前台命令），
   * 混在一起发会让前端无法判断该写给哪个 xterm。
   */
  const pendingData = new Map<string, string>();
  let pendingBytes = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const flushData = (): void => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingData.size === 0) return;
    const batch = [...pendingData.entries()];
    pendingData.clear();
    pendingBytes = 0;
    for (const [terminalId, data] of batch) {
      sendNow({ type: "terminal.data", terminalId, data });
    }
  };

  /** 真正写 socket（不经过合批）。 */
  const sendNow = (message: TerminalServerMessage): void => {
    if (socket.readyState !== 1) return;
    try {
      socket.send(encodeTerminalServerMessage(message));
    } catch {
      // 连接已坏：等 close 清理
    }
  };

  /**
   * 出口：数据帧进合批队列，其它帧先 flush 再发（保序）。
   *
   * 先 flush 是必须的：`terminal.exit` 若在待发数据之前到达，前端会把退出后的
   * 尾行丢掉——用户看到的就是"命令结束了但最后几行没了"。
   */
  const send = (message: TerminalServerMessage): void => {
    if (message.type === "terminal.data") {
      const previous = pendingData.get(message.terminalId) ?? "";
      pendingData.set(message.terminalId, previous + message.data);
      pendingBytes += message.data.length;
      if (pendingBytes >= DATA_FLUSH_BYTES) {
        flushData();
        return;
      }
      if (!flushTimer) {
        flushTimer = setTimeout(flushData, DATA_FLUSH_MS);
        flushTimer.unref?.();
      }
      return;
    }
    flushData();
    sendNow(message);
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
        // 心跳：前端与内核 socket 共用同一套客户端，每 20s 发一次。
        // 终端不需要它保活（PTY 自己有心跳），忽略即可——但**必须认识这个类型**，
        // 否则会被当成协议错误打到用户屏上（"未知终端消息类型：ping"）。
        case "ping": {
          break;
        }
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
    // 连接已断：待发数据没有意义了，清掉计时器避免它在关闭后再跑一次。
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    pendingData.clear();
    offEvents();
    socket.off("message", onMessage);
  };
  socket.on("close", cleanup);
  socket.on("error", cleanup);
  return cleanup;
}
