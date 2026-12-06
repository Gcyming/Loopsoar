import { describe, expect, it } from "vitest";
import {
  asKernelProjection,
  asShellProfiles,
  parseHostServerFrame,
} from "loopsoar-mobile-ui/api/frames";

/**
 * 帧解析是 mobile-ui 与 mobile-host 的协议边界：这里全部用宿主真实发出的
 * 帧形状驱动（见 packages/mobile-host/src/server.ts），坏帧一律 null 不抛。
 */
describe("parseHostServerFrame：hello", () => {
  it("完整 hello：sessionId null、needsResync、llm 透传", () => {
    const frame = parseHostServerFrame(
      JSON.stringify({
        type: "hello",
        protocol: 1,
        instanceId: "inst-1",
        sessionId: null,
        cursor: 7,
        lastSeq: 9,
        retainedFrom: 2,
        needsResync: true,
        llm: { mode: "openai", model: "gpt-x", baseUrl: "http://127.0.0.1:4319", configured: true },
      }),
    );
    expect(frame).toEqual({
      type: "hello",
      protocol: 1,
      instanceId: "inst-1",
      sessionId: null,
      cursor: 7,
      lastSeq: 9,
      retainedFrom: 2,
      needsResync: true,
      llm: { mode: "openai", model: "gpt-x", baseUrl: "http://127.0.0.1:4319", configured: true },
    });
  });

  it("未知 llm.mode 归一 mock；缺 protocol/instanceId 丢帧", () => {
    const frame = parseHostServerFrame(
      JSON.stringify({ type: "hello", protocol: 1, instanceId: "i", llm: { mode: "alien", configured: "yes" } }),
    );
    expect((frame as { llm: { mode: string; configured: boolean } }).llm).toEqual({ mode: "mock", configured: false });
    expect(parseHostServerFrame('{"type":"hello","instanceId":"i"}')).toBeNull();
    expect(parseHostServerFrame('{"type":"hello","protocol":1}')).toBeNull();
  });
});

describe("parseHostServerFrame：events 与审批帧", () => {
  it("events 保留 data/turn/step 与 cursor/lastSeq", () => {
    const frame = parseHostServerFrame(
      JSON.stringify({
        type: "events",
        events: [
          { seq: 1, type: "turn/start", sessionId: "s1", ts: 10, turn: 1, data: { userText: "你好" } },
          { seq: 2, type: "assistant/delta", sessionId: "s1", ts: 11, turn: 1, step: 1, data: { text: "hi" } },
        ],
        cursor: 2,
        lastSeq: 5,
      }),
    );
    expect(frame?.type).toBe("events");
    const events = (frame as { events: Array<Record<string, unknown>> }).events;
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ seq: 1, type: "turn/start", turn: 1, data: { userText: "你好" } });
    expect(events[1]).toMatchObject({ seq: 2, step: 1, data: { text: "hi" } });
    expect((frame as { lastSeq: number }).lastSeq).toBe(5);
  });

  it("events 任一事件缺 seq/type/sessionId/ts → 整帧 null", () => {
    const missingTs = JSON.stringify({ type: "events", events: [{ seq: 1, type: "x", sessionId: "s1" }] });
    expect(parseHostServerFrame(missingTs)).toBeNull();
    expect(parseHostServerFrame('{"type":"events","events":"oops"}')).toBeNull();
  });

  it("approval/request、resolved、result、pong、error", () => {
    // requestId 是审批卡主键：缺失整帧丢弃；toolName 缺失用中文兜底。
    expect(
      parseHostServerFrame(
        JSON.stringify({ type: "approval/request", request: { toolName: "write_file" } }),
      ),
    ).toBeNull();
    const request = parseHostServerFrame(
      JSON.stringify({ type: "approval/request", request: { requestId: "req-1", target: "a.txt" } }),
    );
    expect(request).toEqual({
      type: "approval/request",
      request: { requestId: "req-1", toolName: "未知工具", target: "a.txt" },
    });
    expect(parseHostServerFrame('{"type":"approval/resolved","requestId":"req-1"}')).toEqual({
      type: "approval/resolved",
      requestId: "req-1",
    });
    expect(parseHostServerFrame('{"type":"approval/result","requestId":"req-1","resolved":false}')).toEqual({
      type: "approval/result",
      requestId: "req-1",
      resolved: false,
    });
    expect(parseHostServerFrame('{"type":"approval/result","requestId":"req-1"}')).toBeNull();
    expect(parseHostServerFrame('{"type":"pong","ts":42}')).toEqual({ type: "pong", ts: 42 });
    expect(parseHostServerFrame('{"type":"pong"}')?.type).toBe("pong");
    expect(parseHostServerFrame('{"type":"error","message":"boom"}')).toEqual({ type: "error", message: "boom" });
    expect(parseHostServerFrame('{"type":"error"}')).toEqual({ type: "error", message: "宿主返回未知错误" });
  });
});

describe("asKernelProjection（/api/view 回包）", () => {
  it("完整投影：finalText/reasoning/tools/status/lastSeq", () => {
    const view = asKernelProjection({
      sessionId: "s1",
      status: "running",
      finalText: "正在回答",
      turn: 2,
      lastSeq: 9,
      reasoning: "想一想",
      progress: ["步骤一"],
      context: { used: 100, cap: 1000, pct: 10 },
      tools: [
        { toolCallId: "c1", toolName: "read_file", status: "ok", content: "内容", args: { path: "README.md" } },
        { toolCallId: "c2", toolName: "write_file", status: "failed", error: "拒绝", statusText: "ignored" },
        { toolName: "缺 id 被跳过" },
      ],
    });
    expect(view).toMatchObject({
      sessionId: "s1",
      status: "running",
      finalText: "正在回答",
      turn: 2,
      lastSeq: 9,
      reasoning: "想一想",
      progress: ["步骤一"],
    });
    expect(view?.tools).toHaveLength(2);
    expect(view?.tools[0]).toEqual({ toolCallId: "c1", toolName: "read_file", status: "ok", content: "内容", args: { path: "README.md" } });
    expect(view?.tools[1]).toMatchObject({ toolCallId: "c2", status: "failed", error: "拒绝" });
  });

  it("缺 sessionId → null；缺省字段有安全默认", () => {
    expect(asKernelProjection({ finalText: "x" })).toBeNull();
    expect(asKernelProjection("oops")).toBeNull();
    expect(asKernelProjection({ sessionId: "s2" })).toEqual({
      sessionId: "s2",
      status: "idle",
      finalText: "",
      turn: 0,
      tools: [],
      lastSeq: 0,
    });
  });
});

describe("asShellProfiles（/api/runtimes 与 terminal.profiles 共用）", () => {
  it("available 与 reason/suggestion 透传，缺省值兜底", () => {
    const profiles = asShellProfiles([
      { key: "node", label: "Node.js", command: "node", available: true },
      { key: "python3", available: false, reason: "未安装", suggestion: "请安装 python3" },
    ]);
    expect(profiles).toEqual([
      { key: "node", label: "Node.js", command: "node", available: true },
      { key: "python3", label: "python3", command: "python3", available: false, reason: "未安装", suggestion: "请安装 python3" },
    ]);
  });

  it("坏载荷 → null / 非数组 → null；逐项缺 key → null", () => {
    expect(asShellProfiles([{ label: "缺 key" }])).toBeNull();
    expect(asShellProfiles("oops")).toBeNull();
    expect(asShellProfiles([1, 2])).toBeNull();
  });
});
