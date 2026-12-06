import { describe, expect, it } from "vitest";
import { buildSocketUrl } from "loopsoar-mobile-ui/hooks/useHostSocket";
import {
  applyTerminalScreenEvent,
  initialTerminalScreenState,
  shouldStartTerminal,
} from "loopsoar-mobile-ui/state/terminalScreen";
import type { TerminalInfo } from "loopsoar-mobile-ui/api/types";

function terminal(overrides: Partial<TerminalInfo> = {}): TerminalInfo {
  return {
    terminalId: "term-2",
    sessionId: "m-1",
    profile: "bash",
    label: "bash",
    cwd: "/root/work/Loopsoar",
    state: "ready",
    startedAt: 1,
    ...overrides,
  };
}

describe("buildSocketUrl：终端 socket 必须带 sessionId（A7 重连恢复）", () => {
  it("默认只带 token", () => {
    const url = new URL(buildSocketUrl("ws://127.0.0.1:8787", "/ws/terminal", "t0ken"));
    expect(url.pathname).toBe("/ws/terminal");
    expect(url.searchParams.get("token")).toBe("t0ken");
    expect(url.searchParams.has("sessionId")).toBe(false);
  });

  it("query.sessionId 进入 URL，与 token 共存；空值被跳过", () => {
    const url = new URL(buildSocketUrl("ws://127.0.0.1:8787", "/ws/terminal", "t0ken", { sessionId: "m-7", cursor: undefined, empty: "" }));
    expect(url.pathname).toBe("/ws/terminal");
    expect(url.searchParams.get("token")).toBe("t0ken");
    expect(url.searchParams.get("sessionId")).toBe("m-7");
    expect(url.searchParams.has("cursor")).toBe(false);
    expect(url.searchParams.has("empty")).toBe(false);
  });

  it("base 已含 path 时不重复拼接", () => {
    const url = new URL(buildSocketUrl("ws://127.0.0.1:8787/ws/terminal/", "/ws/terminal", "t", { sessionId: "m-1" }));
    expect(url.pathname).toBe("/ws/terminal");
    expect(url.searchParams.get("sessionId")).toBe("m-1");
  });
});

describe("terminal.state / history adopt（刷新/重连后复用已有终端）", () => {
  it("空状态收到 state 帧：adopt terminalId/profile/status", () => {
    const next = applyTerminalScreenEvent(initialTerminalScreenState(), { kind: "state", terminal: terminal({ state: "ready" }) });
    expect(next.terminalId).toBe("term-2");
    expect(next.profile).toBe("bash");
    expect(next.status).toBe("ready");
    expect(shouldStartTerminal(next)).toBe(false);
  });

  it("已有终端时：同 id state 更新状态，异 id 忽略（多终端帧错投防御）", () => {
    const adopted = applyTerminalScreenEvent(initialTerminalScreenState(), { kind: "state", terminal: terminal() });
    const exited = applyTerminalScreenEvent(adopted, {
      kind: "state",
      terminal: terminal({ state: "exited" }),
    });
    expect(exited.status).toBe("exited");
    const other = applyTerminalScreenEvent(adopted, { kind: "state", terminal: terminal({ terminalId: "term-9" }) });
    expect(other.terminalId).toBe("term-2");
  });

  it("history 帧先到也能 adopt terminalId，输入不会无主", () => {
    const next = applyTerminalScreenEvent(initialTerminalScreenState(), { kind: "history", terminalId: "term-3" });
    expect(next.terminalId).toBe("term-3");
    expect(shouldStartTerminal(next)).toBe(true); // 尚未 ready：允许补发 open
  });

  it("shouldStartTerminal：无终端/open_requested/starting 允许；ready 拒绝；exited/error 允许重开", () => {
    expect(shouldStartTerminal(initialTerminalScreenState())).toBe(true);
    const opening = applyTerminalScreenEvent(initialTerminalScreenState(), { kind: "open_requested", profile: "bash" });
    expect(shouldStartTerminal(opening)).toBe(true);
    const ready = applyTerminalScreenEvent(initialTerminalScreenState(), { kind: "state", terminal: terminal() });
    expect(shouldStartTerminal(ready)).toBe(false);
    const starting = applyTerminalScreenEvent(initialTerminalScreenState(), { kind: "state", terminal: terminal({ state: "starting" }) });
    expect(shouldStartTerminal(starting)).toBe(false);
    const exited = applyTerminalScreenEvent(ready, { kind: "exit", terminalId: "term-2", code: 3 });
    expect(shouldStartTerminal(exited)).toBe(true);
  });
});
