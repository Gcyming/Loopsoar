/**
 * 终端后端适配：让内核终端（内置 shell）与系统终端（TerminalManager）对上同一个接口。
 *
 * 为什么需要适配而不是二选一：
 *   · APK 里内置 shell 永远是默认后端（零依赖，任何设备都一样）；
 *   · 但桌面/开发机上的真实 bash 有 PTY 语义（curses、交互式程序），
 *     调试 ops_bash 时仍然值得能用；
 *   · 前端与 WS 协议不能感知差异——否则「手机上能用的功能在桌面上坏掉」。
 *
 * 适配只做形状对齐（info 字段补齐），不做行为改写。
 */
import type {
  TerminalInfo,
  TerminalManager,
  TerminalServerMessage,
} from "loopsoar-mobile-terminal";
import type { ShellTerminalInfo, ShellTerminalManager } from "./shellTerminal.js";

export interface TerminalBackend {
  start(opts: { sessionId: string; cwd?: string; label?: string; profile?: string }): Promise<TerminalInfo>;
  input(terminalId: string, data: string): { accepted: boolean; reason?: string };
  resize(terminalId: string, cols: number, rows: number): { applied: boolean; cols: number; rows: number };
  close(terminalId: string, reason?: string): void;
  closeSession(sessionId: string): number;
  history(terminalId: string): string;
  list(): TerminalInfo[];
  listBySession(sessionId: string): TerminalInfo[];
  onEvent(listener: (event: TerminalBackendEvent) => void): () => void;
  dispose(): void;
}

export type TerminalBackendEvent =
  | { type: "state"; terminal: TerminalInfo }
  | { type: "data"; terminalId: string; data: string }
  | { type: "exit"; terminalId: string; code: number | null; signal: NodeJS.Signals | null }
  | { type: "error"; terminalId?: string; code: string; message: string };

/** 把内置 shell 的 info 补成 TerminalInfo 的形状（前端只读 profile/label/cwd/state）。 */
function toTerminalInfo(info: ShellTerminalInfo): TerminalInfo {
  return {
    terminalId: info.terminalId,
    sessionId: info.sessionId,
    // 前端把 profile 当 key 用（显示 shell 名）；内置档沿用 "loopsoar"。
    profile: info.profile as TerminalInfo["profile"],
    label: info.label,
    cwd: info.cwd,
    state: info.state as TerminalInfo["state"],
    startedAt: info.startedAt,
    ...(info.reason ? { reason: info.reason } : {}),
  };
}

export function asTerminalBackend(manager: TerminalManager | ShellTerminalManager): TerminalBackend {
  if (manager instanceof Object && "rootDir" in manager && !("shellRegistry" in manager)) {
    const shell = manager as ShellTerminalManager;
    return {
      start: async (opts) => toTerminalInfo(await shell.start(opts)),
      input: (terminalId, data) => shell.input(terminalId, data),
      resize: (terminalId, cols, rows) => shell.resize(terminalId, cols, rows),
      close: (terminalId, reason) => shell.close(terminalId, reason),
      closeSession: (sessionId) => shell.closeSession(sessionId),
      history: (terminalId) => shell.history(terminalId),
      list: () => shell.list().map(toTerminalInfo),
      listBySession: (sessionId) => shell.listBySession(sessionId).map(toTerminalInfo),
      onEvent: (listener) =>
        shell.onEvent((event) => {
          if (event.type === "state") listener({ type: "state", terminal: toTerminalInfo(event.terminal) });
          else listener(event as TerminalBackendEvent);
        }),
      dispose: () => shell.dispose(),
    };
  }
  // 系统终端：字段本来就一致，直接转发
  const sys = manager as TerminalManager;
  return {
    start: (opts) => sys.start(opts as Parameters<TerminalManager["start"]>[0]),
    input: (terminalId, data) => sys.input(terminalId, data),
    resize: (terminalId, cols, rows) => sys.resize(terminalId, cols, rows),
    close: (terminalId, reason) => sys.close(terminalId, reason),
    closeSession: (sessionId) => sys.closeSession(sessionId),
    history: (terminalId) => sys.history(terminalId),
    list: () => sys.list(),
    listBySession: (sessionId) => sys.listBySession(sessionId),
    onEvent: (listener) => sys.onEvent(listener as Parameters<TerminalManager["onEvent"]>[0]),
    dispose: () => sys.dispose(),
  };
}

export type { TerminalServerMessage };
