/**
 * 终端屏幕纯状态机（可移植：不碰 DOM/xterm，hooks 层接线）。
 *
 * data 帧不进状态（流式直接写 xterm 的 sink）；这里只管生命周期横截面：
 * opening/ready/exited/error、profiles 榜单、resize no-op 的一次性提示、
 * exit code/signal 收尾。resize_ack applied=false 是 v1 的诚实语义：
 * 提示一次"本版暂不支持远程调整尺寸"，不假装成功。
 */
import type { ShellAvailability, TerminalInfo } from "../api/types.js";

export type TerminalScreenStatus = "closed" | "opening" | "ready" | "exited" | "error";

export interface TerminalScreenState {
  status: TerminalScreenStatus;
  terminalId: string | null;
  profile: string;
  /** v1 resize no-op：收到 applied=false 的 ack 后置位，UI 只提示一次。 */
  resizeNoticeShown: boolean;
  exitCode: number | null;
  exitSignal: string | null;
  error: string | null;
  profiles: ShellAvailability[];
}

export function initialTerminalScreenState(): TerminalScreenState {
  return {
    status: "closed",
    terminalId: null,
    profile: "",
    resizeNoticeShown: false,
    exitCode: null,
    exitSignal: null,
    error: null,
    profiles: [],
  };
}

export type TerminalScreenEvent =
  | { kind: "profiles"; profiles: ShellAvailability[] }
  | { kind: "open_requested"; profile: string }
  | { kind: "opened"; terminal: TerminalInfo }
  | { kind: "state"; terminal: TerminalInfo }
  /** 重连补发的 history：只有 terminalId，用于 adopted 后让输入发往已有终端。 */
  | { kind: "history"; terminalId: string }
  | { kind: "exit"; terminalId: string; code: number | null; signal?: string }
  | { kind: "resize_ack"; terminalId: string; applied: boolean }
  | { kind: "terminal_error"; requestId?: string; code: string; message: string }
  | { kind: "closed" };

/** terminalId 相符才落状态（多终端帧错投防御）。 */
export function applyTerminalScreenEvent(
  state: TerminalScreenState,
  event: TerminalScreenEvent,
): TerminalScreenState {
  switch (event.kind) {
    case "profiles":
      return { ...state, profiles: event.profiles };
    case "open_requested":
      return {
        ...state,
        status: "opening",
        profile: event.profile,
        terminalId: null,
        exitCode: null,
        exitSignal: null,
        error: null,
      };
    case "opened":
      return { ...state, status: "ready", terminalId: event.terminal.terminalId, error: null };
    case "state":
      if (state.terminalId !== null && event.terminal.terminalId !== state.terminalId) return state;
      return {
        ...state,
        terminalId: event.terminal.terminalId,
        profile: event.terminal.profile || state.profile,
        status: event.terminal.state === "starting" ? "opening" : event.terminal.state === "ready" ? "ready" : event.terminal.state === "exited" ? "exited" : "error",
        error: event.terminal.state === "error" ? (event.terminal.reason ?? "终端启动失败") : state.error,
      };
    case "history":
      if (state.terminalId !== null && event.terminalId !== state.terminalId) return state;
      return { ...state, terminalId: event.terminalId };
    case "exit":
      if (state.terminalId !== null && event.terminalId !== state.terminalId) return state;
      return { ...state, status: "exited", exitCode: event.code, exitSignal: event.signal ?? null };
    case "resize_ack":
      if (state.terminalId !== null && event.terminalId !== state.terminalId) return state;
      // v1: 引擎侧 resize no-op（host 不转发或回 applied=false）——提示一次即可。
      return event.applied ? state : { ...state, resizeNoticeShown: true };
    case "terminal_error":
      return {
        ...state,
        status: "error",
        error: event.message || `终端错误（${event.code}）`,
      };
    case "closed":
      return { ...initialTerminalScreenState(), profiles: state.profiles };
  }
}

/**
 * 是否应该新开终端：已有 live 终端（starting/ready）时复用（重连/刷新回放的 terminalId），
 * 不发出新的 terminal.open 导致同一会话出现 term-N 并存（A7 重复终端回归）。
 */
export function shouldStartTerminal(state: TerminalScreenState): boolean {
  if (state.terminalId === null) return true;
  return state.status !== "ready" && state.status !== "opening";
}

/** 按可用性排序（available 优先，label 次之）——profiles 下拉展示序。 */
export function sortProfiles(profiles: ShellAvailability[]): ShellAvailability[] {
  return [...profiles].sort((a, b) => {
    if (a.available !== b.available) return a.available ? -1 : 1;
    return a.label.localeCompare(b.label);
  });
}
