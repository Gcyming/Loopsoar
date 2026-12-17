/**
 * 内核事件 reducer：续读去重、缺口可见、权威全文收尾。
 *
 * 这些用例守护的是「刷新/新窗口能复原到与桌面一致」：
 *   · 同一批事件重放两次结果不变（seq 去重）；
 *   · seq 跳号必须报 gap（不能当成"什么都没发生"）；
 *   · turn/end 的 finalText 覆盖本地增量（流式丢段不至于让用户看到截断）。
 */
import { describe, expect, it } from "vitest";
import {
  applyFinalTextToMessages,
  applyKernelEvents,
  createKernelStreamState,
  materializeFromProjection,
  planKernelAuthority,
  type KernelWireEvent,
} from "../../packages/ui/src/kernelStreamState.ts";

let seq = 0;
function ev(type: string, data: unknown, extra: Partial<KernelWireEvent> = {}): KernelWireEvent {
  seq += 1;
  return { seq, type, sessionId: "s1", ts: 1000 + seq, data, ...extra };
}

describe("applyKernelEvents", () => {
  it("一轮完整对话：turn/start → delta → turn/end(done) 得到一条完整助手消息", () => {
    seq = 0;
    const state = createKernelStreamState();
    const result = applyKernelEvents(state, [
      ev("turn/start", { userText: "hi" }),
      ev("assistant/delta", { text: "你" }),
      ev("assistant/delta", { text: "好" }),
      ev("turn/end", { status: "done", finalText: "你好", reason: "" }),
    ]);
    expect(result.gap).toBe(false);
    expect(result.state.messages).toHaveLength(1);
    expect(result.state.messages[0]).toMatchObject({ role: "assistant", text: "你好", status: "done" });
    expect(result.state.running).toBe(false);
  });

  it("turn/end 的权威全文覆盖本地增量（流式丢段也不会显示截断）", () => {
    seq = 0;
    const result = applyKernelEvents(createKernelStreamState(), [
      ev("turn/start", { userText: "hi" }),
      ev("assistant/delta", { text: "开头" }),
      ev("turn/end", { status: "done", finalText: "开头中间结尾", reason: "" }),
    ]);
    expect(result.state.messages[0]?.text).toBe("开头中间结尾");
  });

  it("重复 seq 被跳过（重连补发幂等）", () => {
    seq = 0;
    const first = applyKernelEvents(createKernelStreamState(), [
      ev("turn/start", { userText: "hi" }),
      ev("assistant/delta", { text: "a" }),
    ]);
    const replay = applyKernelEvents(first.state, [
      { seq: 1, type: "turn/start", sessionId: "s1", ts: 1, data: {} },
      { seq: 2, type: "assistant/delta", sessionId: "s1", ts: 2, data: { text: "a" } },
    ]);
    expect(replay.dropped).toBe(2);
    expect(replay.state.messages[0]?.text).toBe("a");
    expect(replay.state.messages).toHaveLength(1);
  });

  it("seq 跳号 → gap=true（调用方据此整表重拉）", () => {
    seq = 0;
    const first = applyKernelEvents(createKernelStreamState(), [ev("turn/start", { userText: "hi" })]);
    seq += 5;
    const second = applyKernelEvents(first.state, [ev("assistant/delta", { text: "x" })]);
    expect(second.gap).toBe(true);
  });

  it("工具卡：running → ok / failed，保留内容与错误码", () => {
    seq = 0;
    const result = applyKernelEvents(createKernelStreamState(), [
      ev("turn/start", { userText: "hi" }),
      ev("tool/call", { toolCallId: "c1", toolName: "file_read", args: {} }),
      ev("tool/result", { toolCallId: "c1", toolName: "file_read", result: { ok: true, content: "内容" } }),
      ev("tool/call", { toolCallId: "c2", toolName: "browser_click", args: {} }),
      ev("tool/result", { toolCallId: "c2", toolName: "browser_click", result: { ok: false, error: "STALE_REF" } }),
    ]);
    expect(result.state.tools.c1).toMatchObject({ status: "ok", content: "内容" });
    expect(result.state.tools.c2).toMatchObject({ status: "failed", error: "STALE_REF" });
  });

  it("中止的轮次收尾为 done 且带 interrupted 原因（不是红色错误）", () => {
    seq = 0;
    const result = applyKernelEvents(createKernelStreamState(), [
      ev("turn/start", { userText: "hi" }),
      ev("assistant/delta", { text: "半句" }),
      ev("turn/end", { status: "aborted", finalText: "半句", reason: "用户已停止本轮生成" }),
    ]);
    expect(result.state.messages[0]?.status).toBe("done");
    expect(result.state.messages[0]?.interrupted?.reason).toContain("用户已停止");
  });

  it("新一轮开始时上一轮仍在 streaming 的消息被收尾（不留永远转圈的卡片）", () => {
    seq = 0;
    const first = applyKernelEvents(createKernelStreamState(), [
      ev("turn/start", { userText: "一" }),
      ev("assistant/delta", { text: "a" }),
    ]);
    seq += 1;
    const second = applyKernelEvents(first.state, [
      ev("turn/start", { userText: "二" }),
      ev("assistant/delta", { text: "b" }),
    ]);
    expect(second.state.messages[0]?.status).toBe("done");
    expect(second.state.messages[1]?.status).toBe("streaming");
  });

  it("顺序无关：乱序到达的事件先排序再应用", () => {
    seq = 0;
    const a = ev("turn/start", { userText: "hi" });
    const b = ev("assistant/delta", { text: "x" });
    const result = applyKernelEvents(createKernelStreamState(), [b, a]);
    expect(result.state.messages[0]?.text).toBe("x");
  });
});

describe("planKernelAuthority", () => {
  const base = { sessionId: "s1", ts: 1 };

  it("turn/end 有正文 → final-text（状态与原因原样带出）", () => {
    const action = planKernelAuthority({
      ...base,
      seq: 1,
      type: "turn/end",
      data: { status: "aborted", finalText: "半句", reason: "用户已停止" },
    });
    expect(action).toEqual({ kind: "final-text", sessionId: "s1", finalText: "半句", status: "aborted", reason: "用户已停止" });
  });

  it("turn/end 无正文 → 不参与收敛（纯工具轮次交给 chat:stream）", () => {
    expect(planKernelAuthority({ ...base, seq: 2, type: "turn/end", data: { status: "done", finalText: "" } }).kind).toBe("ignore");
  });

  it("tool/result → 按 toolCallId 结算（不靠文本匹配）", () => {
    const action = planKernelAuthority({
      ...base,
      seq: 3,
      type: "tool/result",
      data: { toolCallId: "c9", toolName: "file_read", result: { ok: false, error: "ENOENT" } },
    });
    expect(action).toMatchObject({ kind: "tool-outcome", toolCallId: "c9", toolName: "file_read", ok: false, error: "ENOENT" });
  });

  it("默认 ok=true（上游没写 ok 字段时按成功处理，不能把成功当失败）", () => {
    const action = planKernelAuthority({ ...base, seq: 4, type: "tool/result", data: { toolCallId: "c1", toolName: "x", result: { content: "y" } } });
    expect(action).toMatchObject({ kind: "tool-outcome", ok: true });
  });

  it("缺 sessionId 一律忽略（不能把别的会话的事件收敛进来）", () => {
    expect(planKernelAuthority({ seq: 5, type: "turn/end", sessionId: "", ts: 1, data: { finalText: "x" } }).kind).toBe("ignore");
  });
});

describe("applyFinalTextToMessages", () => {
  const assistant = { id: "a1", role: "assistant" as const, text: "半句", status: "streaming" as const };

  it("覆盖最后一条助手正文并收尾", () => {
    const next = applyFinalTextToMessages([assistant], "完整正文");
    expect(next[0]).toMatchObject({ id: "a1", text: "完整正文", status: "done" });
  });

  it("本地没有助手消息（渲染器中途重载）→ 追加完整消息，不丢正文", () => {
    const next = applyFinalTextToMessages([], "重载后回来的正文", { id: "k-final-7", createdAt: 99 });
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ id: "k-final-7", text: "重载后回来的正文", status: "done" });
  });

  it("正文一致且已收尾 → 返回原数组（引用不变，避免整树重渲染）", () => {
    const done = [{ ...assistant, status: "done" as const }];
    expect(applyFinalTextToMessages(done, "半句")).toBe(done);
  });

  it("错误终态记 error；非 done/error（aborted）带 interrupted 原因", () => {
    expect(applyFinalTextToMessages([assistant], "x", { status: "error" })[0]?.status).toBe("error");
    const aborted = applyFinalTextToMessages([assistant], "半句", { status: "aborted", reason: "已停止" });
    expect(aborted[0]?.status).toBe("done");
    expect(aborted[0]?.interrupted?.reason).toBe("已停止");
  });

  it("仍在跑的投影（status=running）不写 interrupted，仍按 streaming 渲染", () => {
    // 渲染器重载后 mount 的 kernel.view 收敛：finalText 已有半截、status=running。
    // 旧实现把 running 当非 done/error → interrupted，界面出现「RUNNING 本轮已中断:」。
    const running = applyFinalTextToMessages([assistant], "半句", { status: "running" });
    expect(running[0]).toMatchObject({ text: "半句", status: "streaming" });
    expect(running[0]?.interrupted).toBeUndefined();
    // 本地为空（渲染器没拿到 delta）也要追加成 streaming，而不是 done/interrupted
    const fresh = applyFinalTextToMessages([], "还在写", { status: "running", id: "k-view-3" });
    expect(fresh[0]).toMatchObject({ id: "k-view-3", text: "还在写", status: "streaming" });
    expect(fresh[0]?.interrupted).toBeUndefined();
    // idle 同样不是中断
    expect(applyFinalTextToMessages([], "x", { status: "idle" })[0]?.interrupted).toBeUndefined();
  });

  it("空正文不动消息", () => {
    const messages = [assistant];
    expect(applyFinalTextToMessages(messages, "")).toBe(messages);
  });

  it("末尾是用户消息且已有同文助手 → 不追加（用户抢跑时不会出现两份正文）", () => {
    const messages = [assistant, { id: "u2", role: "user" as const, text: "下一个问题" }];
    const next = applyFinalTextToMessages(messages, "半句");
    expect(next).toBe(messages);
  });

  it("末尾是用户消息但上一条助手仍在跑 → 覆盖那条在跑的（不新建气泡）", () => {
    const messages = [assistant, { id: "u2", role: "user" as const, text: "下一个问题" }];
    const next = applyFinalTextToMessages(messages, "完整正文");
    expect(next).toHaveLength(2);
    expect(next[0]).toMatchObject({ id: "a1", text: "完整正文", status: "done" });
  });

  it("末尾是用户消息时不覆盖用户（只追加助手消息）", () => {
    const next = applyFinalTextToMessages([{ id: "u1", role: "user" as const, text: "问题" }], "回答");
    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({ role: "assistant", text: "回答" });
  });
});

describe("materializeFromProjection", () => {
  it("从投影重建：正文 + 工具状态 + 游标", () => {
    const state = materializeFromProjection({
      sessionId: "s1",
      status: "done",
      finalText: "最终回答",
      turn: 2,
      tools: [{ toolCallId: "c1", toolName: "file_read", status: "ok", content: "x" }],
      lastSeq: 42,
    });
    expect(state.cursor).toBe(42);
    expect(state.messages[0]?.text).toBe("最终回答");
    expect(state.tools.c1?.status).toBe("ok");
    expect(state.running).toBe(false);
  });

  it("running 状态的投影重建为 streaming（刷新后仍在跑）", () => {
    const state = materializeFromProjection({
      sessionId: "s1",
      status: "running",
      finalText: "进行中",
      turn: 1,
      tools: [],
      lastSeq: 3,
    });
    expect(state.messages[0]?.status).toBe("streaming");
    expect(state.running).toBe(true);
  });

  it("空正文不造空消息", () => {
    const state = materializeFromProjection({ sessionId: "s1", status: "idle", finalText: "", turn: 0, tools: [], lastSeq: 0 });
    expect(state.messages).toEqual([]);
  });
});
