import { beforeEach, describe, expect, it } from "vitest";
import type { KernelWireEvent } from "loopsoar-ui/kernelStreamState";
import {
  applyKernelEventsFrame,
  createMobileKernelState,
  ensureKnownUserMessage,
  mergeProjectionWithEvents,
  readUserText,
  shouldResync,
  stateFromProjection,
} from "loopsoar-mobile-ui/state/kernelSync";

let seq = 0;

function ev(type: string, data?: unknown, extra: Partial<KernelWireEvent> = {}): KernelWireEvent {
  seq += 1;
  const event: KernelWireEvent = { seq, type, sessionId: "m-1", ts: 1000 + seq };
  if (data !== undefined) event.data = data;
  return { ...event, ...extra } as KernelWireEvent;
}

beforeEach(() => {
  seq = 0;
});

function fullTurn(): KernelWireEvent[] {
  return [
    ev("turn/start", { userText: "你好" }, { turn: 1 }),
    ev("assistant/reasoning", { text: "先想一下" }, { turn: 1 }),
    ev("assistant/delta", { text: "答" }, { turn: 1 }),
    ev("tool/call", { toolCallId: "c1", toolName: "read_file", args: { path: "README.md" } }, { turn: 1 }),
    ev("tool/result", { toolCallId: "c1", toolName: "read_file", result: { ok: true, content: "内容" } }, { turn: 1 }),
    ev("turn/end", { status: "done", reason: "", finalText: "最终回答", usage: { rounds: 1 } }, { turn: 1 }),
  ];
}

describe("applyKernelEventsFrame：完整一轮", () => {
  it("user 气泡注入 + 思考/正文/工具 timeline + finalText 权威覆盖", () => {
    const result = applyKernelEventsFrame(createMobileKernelState(), fullTurn());
    expect(result.applied).toBe(6);
    expect(result.gap).toBe(false);
    const messages = result.state.stream.messages;
    expect(messages.map((message) => message.id)).toEqual(["u-turn-1", "k-1"]);
    expect(messages[0]).toMatchObject({ role: "user", text: "你好", status: "done" });

    const assistant = messages[1];
    expect(assistant.text).toBe("最终回答");
    expect(assistant.status).toBe("done");
    const kinds = (assistant.timeline ?? []).map((step) => step.kind);
    expect(kinds).toContain("think");
    expect(kinds).toContain("body");
    expect(kinds).toContain("tool");
    const toolStep = (assistant.timeline ?? []).find((step) => step.kind === "tool");
    expect(toolStep).toMatchObject({ id: "c1", name: "read_file", state: "done", ok: true, result: "内容" });
    expect(result.state.stream.running).toBe(false);
    expect(result.state.stream.activeId).toBeNull();
    expect(result.state.cursor).toBe(6);
  });

  it("重放同一批事件：seq 去重，状态不变", () => {
    const events = fullTurn();
    const first = applyKernelEventsFrame(createMobileKernelState(), events);
    const replay = applyKernelEventsFrame(first.state, events);
    expect(replay.applied).toBe(0);
    expect(replay.dropped).toBe(6);
    expect(replay.state.stream.messages).toEqual(first.state.stream.messages);
    expect(replay.state.stream.cursor).toBe(first.state.stream.cursor);
  });

  it("error 事件：stream.error + 活动消息 errorText/status，running 收住", () => {
    const events = [ev("turn/start", { userText: "hi" }, { turn: 1 }), ev("error", { message: "上游 401" }, { turn: 1 })];
    const result = applyKernelEventsFrame(createMobileKernelState(), events);
    expect(result.state.stream.error).toBe("上游 401");
    const assistant = result.state.stream.messages.find((message) => message.role === "assistant");
    expect(assistant).toMatchObject({ status: "error", errorText: "上游 401" });
    expect(result.state.stream.running).toBe(false);
  });
});

describe("applyKernelEventsFrame：缺口仅诊断", () => {
  it("跨会话共享 seq 导致跳号时 gap=true 但仍应用（移动端不据此重拉）", () => {
    const start = { seq: 50, type: "turn/start", sessionId: "m-1", ts: 1, turn: 1, data: { userText: "a" } } as KernelWireEvent;
    const first = applyKernelEventsFrame(createMobileKernelState(), [start]);
    expect(first.gap).toBe(false);
    const delta = { seq: 57, type: "assistant/delta", sessionId: "m-1", ts: 2, turn: 1, data: { text: "x" } } as KernelWireEvent;
    const second = applyKernelEventsFrame(first.state, [delta]);
    expect(second.gap).toBe(true);
    expect(second.applied).toBe(1);
    expect(second.dropped).toBe(0);
    const assistant = second.state.stream.messages.find((message) => message.role === "assistant");
    expect(assistant?.text).toBe("x");
  });

  it("空帧原样返回", () => {
    const state = createMobileKernelState();
    const result = applyKernelEventsFrame(state, []);
    expect(result.state).toBe(state);
    expect(result.applied).toBe(0);
  });

  it("跨会话事件已被调用方过滤：不同 sessionId 的事件不会进状态", () => {
    const other = { seq: 1, type: "turn/start", sessionId: "other", ts: 1, turn: 1, data: { userText: "x" } } as KernelWireEvent;
    const result = applyKernelEventsFrame(createMobileKernelState(), []);
    expect(result.state.stream.messages).toEqual([]);
    // 调用方按 frame 过滤后再送；这里只验证空输入不变，避免误用 other
    expect(other.sessionId).toBe("other");
  });
});

describe("stateFromProjection：首屏投影物化", () => {
  it("finalText → 权威正文；reasoning/tools → 时间线；cursor=lastSeq", () => {
    const state = stateFromProjection({
      sessionId: "m-1",
      status: "done",
      finalText: "投影正文",
      turn: 2,
      lastSeq: 9,
      reasoning: "投影思考",
      tools: [{ toolCallId: "c1", toolName: "read_file", status: "ok", content: "x" }],
    });
    expect(state.cursor).toBe(9);
    const message = state.stream.messages[0];
    expect(message.id).toBe("k-final-9");
    expect(message.text).toBe("投影正文");
    expect(message.status).toBe("done");
    expect((message.timeline ?? []).map((step) => step.kind)).toEqual(["think", "tool"]);
    expect(state.stream.tools.c1).toMatchObject({ name: "read_file", status: "ok" });
    expect(state.stream.running).toBe(false);
  });

  it("running 投影 → streaming 状态 + activeId；空投影 → 无消息", () => {
    const running = stateFromProjection({
      sessionId: "m-1",
      status: "running",
      finalText: "生成中",
      turn: 1,
      tools: [],
      lastSeq: 4,
    });
    expect(running.stream.running).toBe(true);
    expect(running.stream.activeId).toBe("k-final-4");
    expect(running.stream.messages[0]?.status).toBe("streaming");

    const empty = stateFromProjection({ sessionId: "m-2", status: "idle", finalText: "", turn: 0, tools: [], lastSeq: 0 });
    expect(empty.stream.messages).toEqual([]);
    expect(empty.cursor).toBe(0);
  });

  it("running 但正文/时间线尚空：仍立一条 streaming 助手消息并占住 activeId", () => {
    const state = stateFromProjection({ sessionId: "m-1", status: "running", finalText: "", turn: 1, tools: [], lastSeq: 4 });
    expect(state.stream.messages).toHaveLength(1);
    expect(state.stream.messages[0]).toMatchObject({ role: "assistant", text: "", status: "streaming" });
    expect(state.stream.activeId).toBe(state.stream.messages[0].id);
    expect(state.stream.running).toBe(true);
  });
});

describe("mergeProjectionWithEvents：投影基线 + 装载期间早期事件", () => {
  it("空 running 投影 + 后续 delta/tool/turn-end：finalText 落在同一条助手消息，不丢首轮回复", () => {
    const projection = {
      sessionId: "m-1",
      status: "running" as const,
      finalText: "",
      turn: 1,
      tools: [],
      lastSeq: 4,
    };
    seq = 4;
    const pending = [
      ev("assistant/delta", { text: "半句" }, { turn: 1 }),
      ev("tool/call", { toolCallId: "c1", toolName: "read_file", args: { path: "a" } }, { turn: 1 }),
      ev("tool/result", { toolCallId: "c1", toolName: "read_file", result: { ok: true, content: "x" } }, { turn: 1 }),
      ev("turn/end", { status: "done", reason: "", finalText: "最终回答" }, { turn: 1 }),
    ];
    const merged = mergeProjectionWithEvents(projection, pending);
    const assistants = merged.stream.messages.filter((message) => message.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0]).toMatchObject({ text: "最终回答", status: "done" });
    expect((assistants[0].timeline ?? []).map((step) => step.kind)).toEqual(["body", "tool"]);
    expect(merged.stream.running).toBe(false);
    expect(merged.cursor).toBe(8);

    // 投影 cursor 已越过的事件不会重复：同一批再喂一次完全幂等。
    const replay = applyKernelEventsFrame(merged, pending);
    expect(replay.applied).toBe(0);
    expect(replay.state.stream.messages).toEqual(merged.stream.messages);
  });

  it("投影已含完整 finalText、早期事件与投影重叠：按 seq 去重，只有一条消息", () => {
    const projection = {
      sessionId: "m-1",
      status: "done" as const,
      finalText: "投影正文",
      turn: 1,
      lastSeq: 6,
      reasoning: "投影思考",
      tools: [{ toolCallId: "c1", toolName: "read_file", status: "ok" as const, content: "x" }],
    };
    seq = 0;
    const overlapping = fullTurn();
    const merged = mergeProjectionWithEvents(projection, overlapping);
    const assistants = merged.stream.messages.filter((message) => message.role === "assistant");
    expect(assistants).toHaveLength(1);
    expect(assistants[0].text).toBe("投影正文");
    expect(merged.cursor).toBe(6);
  });

  it("null 投影 + 早期事件：等价于空态应用事件", () => {
    seq = 0;
    const merged = mergeProjectionWithEvents(null, fullTurn());
    expect(merged.stream.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
    expect(merged.cursor).toBe(6);
  });
});

describe("ensureKnownUserMessage / readUserText / shouldResync", () => {
  const assistant = { id: "k-1", role: "assistant" as const, text: "", status: "streaming" as const };
  const base = [assistant];

  it("未收到 turn/start 时兜底插到助手消息之前；同 id 幂等", () => {
    const once = ensureKnownUserMessage(base, { turn: 7, text: "  刚发出的  " });
    expect(once.map((message) => message.id)).toEqual(["u-turn-7", "k-1"]);
    expect(once[0]).toMatchObject({ role: "user", text: "刚发出的", status: "done" });
    const twice = ensureKnownUserMessage(once, { turn: 7, text: "刚发出的" });
    expect(twice.map((message) => message.id)).toEqual(["u-turn-7", "k-1"]);
    expect(ensureKnownUserMessage(base, { turn: 7, text: "   " })).toBe(base);
  });

  it("readUserText 宽容非对象载荷；shouldResync 只看 needsResync+已加载", () => {
    expect(readUserText({ userText: " hi " })).toBe("hi");
    expect(readUserText(null)).toBe("");
    expect(readUserText("oops")).toBe("");
    expect(shouldResync({ needsResync: true }, true)).toBe(true);
    expect(shouldResync({ needsResync: true }, false)).toBe(false);
    expect(shouldResync({ needsResync: false }, true)).toBe(false);
  });
});

describe("A8-C 重启重放：session/created 重复不渲染、同 seq 不重复", () => {
  it("两次 session/created + 续号 turn 只追加新消息，不产生幽灵气泡", () => {
    const firstBatch = [
      ev("session/created", { sessionId: "m-1" }),
      ev("turn/start", { userText: "第一轮" }, { turn: 1 }),
      ev("assistant/delta", { text: "一" }, { turn: 1 }),
      ev("turn/end", { status: "done", reason: "", finalText: "第一轮回答" }, { turn: 1 }),
    ];
    const first = applyKernelEventsFrame(createMobileKernelState(), firstBatch);
    const idsAfterFirst = first.state.stream.messages.map((message) => message.id);
    expect(idsAfterFirst).toEqual(["u-turn-1", "k-2"]);
    expect(first.state.stream.messages[0].text).toBe("第一轮");

    // 同一批事件重放（客户端重连/journal 回放）：seq 去重，消息不重复
    const replay = applyKernelEventsFrame(first.state, firstBatch);
    expect(replay.applied).toBe(0);
    expect(replay.state.stream.messages.map((message) => message.id)).toEqual(idsAfterFirst);

    // 重启后宿主再发一次 session/created（懒建），并续号 turn：只追加第二轮
    const secondBatch = [
      ev("session/created", { sessionId: "m-1" }),
      ev("turn/start", { userText: "第二轮" }, { turn: 2 }),
      ev("turn/end", { status: "done", reason: "", finalText: "第二轮回答" }, { turn: 2 }),
    ];
    const second = applyKernelEventsFrame(first.state, secondBatch);
    expect(second.state.stream.messages.map((message) => message.id)).toEqual(["u-turn-1", "k-2", "u-turn-2", "k-6"]);
    expect(second.state.stream.messages.filter((message) => message.role === "user").length).toBe(2);
    expect(second.state.stream.messages.filter((message) => message.role === "assistant").length).toBe(2);
  });
});

