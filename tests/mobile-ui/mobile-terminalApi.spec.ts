import { describe, expect, it } from "vitest";
import {
  TERMINAL_INPUT_MAX,
  TERMINAL_SIZE_MAX,
  echoForInput,
  encodeTerminalClose,
  encodeTerminalCloseSession,
  encodeTerminalInput,
  encodeTerminalInputChunks,
  encodeTerminalOpen,
  encodeTerminalProfiles,
  encodeTerminalResize,
  normalizeInputForSend,
} from "loopsoar-mobile-ui/api/terminalApi";
import { parseHostServerFrame } from "loopsoar-mobile-ui/api/frames";
import { parseTerminalClientMessage } from "loopsoar-mobile-terminal/protocol";

/**
 * 交叉校验：mobile-ui 的编码器输出必须能被 mobile-terminal 产地的 zod
 * 解析器接受——这是本地类型镜像（types.ts 不 import 产地包）的漂移护栏。
 * 服务端帧解析在 api/frames.ts，见 mobile-frames.spec.ts。
 */
describe("encodeTerminal* × 产地 parseTerminalClientMessage", () => {
  it("profiles 帧", () => {
    const parsed = parseTerminalClientMessage(encodeTerminalProfiles("req-1"));
    expect(parsed).toEqual({ type: "terminal.profiles", requestId: "req-1" });
    expect(parseTerminalClientMessage(encodeTerminalProfiles())).toEqual({ type: "terminal.profiles" });
  });

  it("open 帧（合法 profile 枚举 + cwd/label/requestId/sessionId）", () => {
    const parsed = parseTerminalClientMessage(
      encodeTerminalOpen({ profile: "bash", cwd: "/tmp", label: "工作台", requestId: "req-2", sessionId: "s-1" }),
    );
    expect(parsed).toEqual({
      type: "terminal.open",
      profile: "bash",
      cwd: "/tmp",
      label: "工作台",
      requestId: "req-2",
      sessionId: "s-1",
    });
  });

  it("input 帧原样通过（含换行与控制字符）", () => {
    const raw = encodeTerminalInput("t-1", "ls -la\rprintf hi\n");
    expect(parseTerminalClientMessage(raw)).toEqual({ type: "terminal.input", terminalId: "t-1", data: "ls -la\rprintf hi\n" });
  });

  it("大块粘贴按 65536 切片，每片都能过产地 zod 上限", () => {
    const big = "x".repeat(TERMINAL_INPUT_MAX * 2 + 123);
    const chunks = encodeTerminalInputChunks("t-1", big);
    expect(chunks).toHaveLength(3);
    const data = chunks.map((frame) => parseTerminalClientMessage(frame)).map((m) => (m as { data: string }).data);
    expect(data[0]).toHaveLength(TERMINAL_INPUT_MAX);
    expect(data[1]).toHaveLength(TERMINAL_INPUT_MAX);
    expect(data[2]).toHaveLength(123);
    expect(data.join("")).toBe(big);
  });

  it("resize 帧超界 clamp 到 1..TERMINAL_SIZE_MAX", () => {
    const clamped = parseTerminalClientMessage(encodeTerminalResize("t-1", 0, 2000)) as { cols: number; rows: number };
    expect(clamped.cols).toBe(1);
    expect(clamped.rows).toBe(TERMINAL_SIZE_MAX);
    expect(parseTerminalClientMessage(encodeTerminalResize("t-1", 80, 24))).toEqual({
      type: "terminal.resize",
      terminalId: "t-1",
      cols: 80,
      rows: 24,
    });
  });

  it("close / close_session 帧", () => {
    expect(parseTerminalClientMessage(encodeTerminalClose("t-1"))).toEqual({ type: "terminal.close", terminalId: "t-1" });
    expect(parseTerminalClientMessage(encodeTerminalCloseSession("s-9"))).toEqual({
      type: "terminal.close_session",
      sessionId: "s-9",
    });
  });
});

describe("输入归一", () => {
  it("normalizeInputForSend 把 CR 归一为 LF", () => {
    expect(normalizeInputForSend("ls\r")).toBe("ls\n");
    expect(normalizeInputForSend("a\r\nb")).toBe("a\n\nb");
    expect(normalizeInputForSend("plain")).toBe("plain");
  });

  it("echoForInput 与发送内容一致（本地回显不滞后）", () => {
    expect(echoForInput("ls\r")).toBe("ls\n");
    expect(echoForInput("hello")).toBe("hello");
  });
});

describe("服务端帧快速校验（真实协议形状）", () => {
  const terminal = {
    terminalId: "t-1",
    sessionId: "s-1",
    profile: "bash",
    label: "bash",
    cwd: "/root",
    state: "ready" as const,
    startedAt: 100,
  };

  it("hello / events / approval/request 帧", () => {
    const hello = parseHostServerFrame(
      JSON.stringify({
        type: "hello",
        protocol: 1,
        instanceId: "inst-1",
        sessionId: null,
        cursor: 4,
        lastSeq: 4,
        retainedFrom: 0,
        needsResync: false,
        llm: { mode: "mock", configured: false },
      }),
    );
    expect(hello?.type).toBe("hello");
    expect((hello as { instanceId: string }).instanceId).toBe("inst-1");

    const events = parseHostServerFrame(
      JSON.stringify({
        type: "events",
        events: [{ seq: 1, type: "assistant/delta", sessionId: "s1", ts: 1, data: { text: "hi" } }],
        cursor: 1,
        lastSeq: 1,
      }),
    );
    expect(events?.type).toBe("events");
    expect((events as { events: unknown[] }).events).toHaveLength(1);

    const request = parseHostServerFrame(
      JSON.stringify({
        type: "approval/request",
        request: { requestId: "req-1", toolName: "Bash", target: "rm -rf", kind: "shell", reason: "需要删除" },
      }),
    );
    expect(request).toEqual({
      type: "approval/request",
      request: { requestId: "req-1", toolName: "Bash", target: "rm -rf", kind: "shell", reason: "需要删除" },
    });
  });

  it("terminal 8 帧全部通过", () => {
    const frames = [
      JSON.stringify({ type: "terminal.profiles", requestId: "r", profiles: [{ key: "bash", label: "Bash", command: "bash", available: true }] }),
      JSON.stringify({ type: "terminal.opened", requestId: "r", terminal }),
      JSON.stringify({ type: "terminal.data", terminalId: "t-1", data: "ls\n" }),
      JSON.stringify({ type: "terminal.state", terminal: { ...terminal, state: "exited" } }),
      JSON.stringify({ type: "terminal.exit", terminalId: "t-1", code: 0, signal: null }),
      JSON.stringify({ type: "terminal.resize_ack", terminalId: "t-1", applied: false, cols: 80, rows: 24 }),
      JSON.stringify({ type: "terminal.history", terminalId: "t-1", data: "历史" }),
      JSON.stringify({ type: "terminal.error", code: "bad_json", message: "帧不合法" }),
    ];
    const types = [
      "terminal.profiles",
      "terminal.opened",
      "terminal.data",
      "terminal.state",
      "terminal.exit",
      "terminal.resize_ack",
      "terminal.history",
      "terminal.error",
    ];
    frames.forEach((raw, i) => {
      const frame = parseHostServerFrame(raw);
      expect(frame, raw).not.toBeNull();
      expect(frame?.type).toBe(types[i]);
    });
  });

  it("坏 JSON / 未知类型 / 缺关键字段全部丢弃为 null（不抛）", () => {
    const bad = [
      "not-json",
      "null",
      "{}",
      '{"type":"unknown.type"}',
      '{"type":"events"}',
      '{"type":"approval/request"}',
      '{"type":"approval/request","request":{}}',
      '{"type":"terminal.data","terminalId":"t-1"}',
      '{"type":"terminal.opened","terminal":{"terminalId":"t-1"}}',
      '{"type":"terminal.exit","code":0}',
    ];
    for (const raw of bad) {
      expect(() => parseHostServerFrame(raw)).not.toThrow();
      expect(parseHostServerFrame(raw), raw).toBeNull();
    }
  });
});
