import { describe, expect, it } from "vitest";
import {
  applyTerminalScreenEvent,
  initialTerminalScreenState,
  sortProfiles,
} from "loopsoar-mobile-ui/state/terminalScreen";
import type { ShellAvailability, TerminalInfo } from "loopsoar-mobile-ui/api/types";

const term = (overrides: Partial<TerminalInfo> = {}): TerminalInfo => ({
  terminalId: "t-1",
  sessionId: "s-1",
  profile: "bash",
  label: "bash",
  cwd: "/root",
  state: "ready",
  startedAt: 100,
  ...overrides,
});

const profile = (key: string, available: boolean, label = key): ShellAvailability => ({
  key,
  label,
  command: key,
  available,
});

describe("applyTerminalScreenEvent", () => {
  it("profiles 载入榜单", () => {
    const next = applyTerminalScreenEvent(initialTerminalScreenState(), {
      kind: "profiles",
      profiles: [profile("bash", true)],
    });
    expect(next.profiles).toEqual([profile("bash", true)]);
    expect(next.status).toBe("closed");
  });

  it("open_requested → opening 并记录 profile，清上次 exit/error", () => {
    let state = initialTerminalScreenState();
    state = applyTerminalScreenEvent(state, { kind: "open_requested", profile: "zsh" });
    expect(state.status).toBe("opening");
    expect(state.profile).toBe("zsh");
    expect(state.terminalId).toBeNull();
    expect(state.error).toBeNull();
    // 上轮残留被清
    state = applyTerminalScreenEvent(state, {
      kind: "exit",
      terminalId: "t-1",
      code: 1,
      signal: "SIGKILL",
    });
    state = applyTerminalScreenEvent(state, { kind: "open_requested", profile: "bash" });
    expect(state.exitCode).toBeNull();
    expect(state.exitSignal).toBeNull();
  });

  it("opened → ready 记 terminalId", () => {
    const state = applyTerminalScreenEvent(
      applyTerminalScreenEvent(initialTerminalScreenState(), { kind: "open_requested", profile: "bash" }),
      { kind: "opened", terminal: term() },
    );
    expect(state.status).toBe("ready");
    expect(state.terminalId).toBe("t-1");
  });

  it("state 帧：starting→opening、exited、error→error+reason；terminalId 不匹配忽略", () => {
    let state = applyTerminalScreenEvent(initialTerminalScreenState(), { kind: "opened", terminal: term() });
    state = applyTerminalScreenEvent(state, { kind: "state", terminal: term({ state: "starting" }) });
    expect(state.status).toBe("opening");
    state = applyTerminalScreenEvent(state, { kind: "state", terminal: term({ state: "exited" }) });
    expect(state.status).toBe("exited");
    state = applyTerminalScreenEvent(state, {
      kind: "state",
      terminal: term({ state: "error", reason: "spawn 失败" }),
    });
    expect(state.status).toBe("error");
    expect(state.error).toBe("spawn 失败");
    // 不匹配的 terminalId 原状态返回
    const unchanged = applyTerminalScreenEvent(state, { kind: "state", terminal: term({ terminalId: "t-9" }) });
    expect(unchanged).toBe(state);
  });

  it("state 帧 error 无 reason 用默认文案", () => {
    const state = applyTerminalScreenEvent(initialTerminalScreenState(), {
      kind: "state",
      terminal: term({ state: "error" }),
    });
    expect(state.error).toBe("终端启动失败");
  });

  it("exit：匹配 terminalId 收尾；不匹配忽略", () => {
    let state = applyTerminalScreenEvent(initialTerminalScreenState(), { kind: "opened", terminal: term() });
    const ignored = applyTerminalScreenEvent(state, { kind: "exit", terminalId: "t-9", code: 3 });
    expect(ignored).toBe(state);
    state = applyTerminalScreenEvent(state, { kind: "exit", terminalId: "t-1", code: 0 });
    expect(state.status).toBe("exited");
    expect(state.exitCode).toBe(0);
    expect(state.exitSignal).toBeNull();
  });

  it("resize_ack：applied=false 一次性提示；applied=true 不提示；不匹配忽略", () => {
    let state = applyTerminalScreenEvent(initialTerminalScreenState(), { kind: "opened", terminal: term() });
    const ignored = applyTerminalScreenEvent(state, {
      kind: "resize_ack",
      terminalId: "t-9",
      applied: false,
    });
    expect(ignored).toBe(state);
    const okAck = applyTerminalScreenEvent(state, { kind: "resize_ack", terminalId: "t-1", applied: true });
    expect(okAck.resizeNoticeShown).toBe(false);
    state = applyTerminalScreenEvent(state, { kind: "resize_ack", terminalId: "t-1", applied: false });
    expect(state.resizeNoticeShown).toBe(true);
    // 再次 applied=false 幂等（仍为 true，不翻转）
    state = applyTerminalScreenEvent(state, { kind: "resize_ack", terminalId: "t-1", applied: false });
    expect(state.resizeNoticeShown).toBe(true);
  });

  it("terminal_error → error 状态与文案；空 message 用 code 兜底", () => {
    let state = applyTerminalScreenEvent(initialTerminalScreenState(), {
      kind: "terminal_error",
      code: "bad_json",
      message: "帧不合法",
    });
    expect(state.status).toBe("error");
    expect(state.error).toBe("帧不合法");
    state = applyTerminalScreenEvent(initialTerminalScreenState(), {
      kind: "terminal_error",
      code: "unknown_type",
      message: "",
    });
    expect(state.error).toBe("终端错误（unknown_type）");
  });

  it("closed → 全量重置但保留 profiles", () => {
    let state = applyTerminalScreenEvent(initialTerminalScreenState(), {
      kind: "profiles",
      profiles: [profile("bash", true)],
    });
    state = applyTerminalScreenEvent(state, { kind: "opened", terminal: term() });
    state = applyTerminalScreenEvent(state, {
      kind: "resize_ack",
      terminalId: "t-1",
      applied: false,
    });
    state = applyTerminalScreenEvent(state, { kind: "closed" });
    expect(state.status).toBe("closed");
    expect(state.terminalId).toBeNull();
    expect(state.resizeNoticeShown).toBe(false);
    expect(state.profiles).toEqual([profile("bash", true)]);
  });
});

describe("sortProfiles", () => {
  it("available 优先，label 升序稳定", () => {
    const sorted = sortProfiles([
      profile("zsh", false, "Zsh"),
      profile("dash", true, "Dash"),
      profile("bash", true, "Bash"),
    ]);
    expect(sorted.map((p) => p.key)).toEqual(["bash", "dash", "zsh"]);
  });
});
