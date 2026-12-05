/**
 * 内核引擎（engine）：事件日志 / 续读游标 / 投影 / 传输挂载。
 *
 * 这一层是「内核与 UI 之间」的唯一事实源，所以用例必须钉死三件事：
 *   ① 日志只追加、seq 全局单调，客户端能用 cursor 续读且不重复投递；
 *   ② 容量裁掉的区间必须能被告知（gapFor），不能被当成「没发生」；
 *   ③ 投影 = 重放，任何端算出来的状态必须逐字一致（移动端只做 UI 的前提）。
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_EVENT_LOG_CAPACITY,
  EventLog,
  EngineKernel,
  KernelSession,
  MemoryTransport,
  attachTransport,
  projectSession,
} from "../../packages/core/src/engine/index.ts";

function clock(start = 1000) {
  let t = start;
  return () => (t += 10);
}

describe("EventLog：只追加 + seq 续读", () => {
  it("seq 从 1 开始单调递增（跨会话唯一）", () => {
    const log = new EventLog({ now: clock() });
    const a = log.append("turn/start", "s1", { userText: "hi" });
    const b = log.append("assistant/delta", "s1", { text: "你" });
    const c = log.append("turn/start", "s2", { userText: "yo" });
    expect([a.seq, b.seq, c.seq]).toEqual([1, 2, 3]);
    expect(log.lastSeq()).toBe(3);
    expect(log.size()).toBe(3);
  });

  it("since(cursor) 只返回之后的事件，且可按会话过滤", () => {
    const log = new EventLog();
    for (let i = 0; i < 5; i++) log.append("assistant/delta", i % 2 === 0 ? "s1" : "s2", { text: String(i) });
    expect(log.since(2).map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(log.since(0, "s1").map((e) => e.seq)).toEqual([1, 3, 5]);
    expect(log.since(99)).toEqual([]);
  });

  it("容量裁掉后 retainedFrom / gapFor 如实告知缺口", () => {
    const log = new EventLog({ capacity: 3 });
    for (let i = 0; i < 6; i++) log.append("assistant/delta", "s1", { text: String(i) });
    expect(log.size()).toBe(3);
    expect(log.retainedFrom()).toBe(4);
    // cursor=0 早于保留窗口：必须整表重拉
    expect(log.gapFor(0)).toBe(true);
    expect(log.gapFor(3)).toBe(false);
    expect(log.since(3).map((e) => e.seq)).toEqual([4, 5, 6]);
  });

  it("订阅先补历史再接实时流，同一 seq 不重复投递", () => {
    const log = new EventLog();
    log.append("turn/start", "s1", { userText: "a" });
    log.append("assistant/delta", "s1", { text: "b" });
    const seen: number[] = [];
    const off = log.subscribe((event) => seen.push(event.seq), { cursor: 1, sessionId: "s1" });
    log.append("assistant/delta", "s1", { text: "c" });
    log.append("assistant/delta", "s2", { text: "other-session" });
    log.append("assistant/delta", "s1", { text: "d" });
    off();
    log.append("assistant/delta", "s1", { text: "after-detach" });
    expect(seen).toEqual([2, 3, 5]);
  });

  it("订阅者抛错不会拖垮日志与其它订阅者", () => {
    const log = new EventLog();
    const ok: number[] = [];
    log.subscribe(() => {
      throw new Error("listener boom");
    });
    log.subscribe((event) => ok.push(event.seq));
    expect(() => log.append("progress", "s1", { note: "x" })).not.toThrow();
    expect(ok).toEqual([1]);
  });

  it("默认容量是显式常量（便于宿主对齐落盘窗口）", () => {
    const log = new EventLog();
    expect(DEFAULT_EVENT_LOG_CAPACITY).toBeGreaterThan(0);
    expect(log.retainedFrom()).toBe(0);
    expect(log.gapFor(0)).toBe(false);
  });
});

describe("projectSession：投影 = 重放", () => {
  function runScenario() {
    const session = new KernelSession({ sessionId: "s1", now: clock() });
    session.startTurn("帮我看看这个页面", "build");
    session.startStep();
    session.reasoning("先看一眼页面");
    session.delta("我来");
    session.toolCall("c1", "browser_snapshot", {});
    session.toolResult("c1", "browser_snapshot", { ok: true, content: "snapshot ok" }, {});
    session.progress("已读取页面", { context: { used: 1200, cap: 8000, pct: 15 } });
    session.startStep();
    session.delta("看完了");
    session.toolCall("c2", "browser_click", { target: "e3" });
    session.toolResult("c2", "browser_click", { ok: false, content: "", error: "STALE_REF" }, {});
    session.endTurn("done", "LLM 返回 done", "看完了", {
      rounds: 2,
      toolCalls: 2,
      totalTokens: 900,
      wallClockMs: 1234,
    });
    return session;
  }

  it("状态 / 正文 / 工具卡 / 上下文 / 用量 都能从日志推导", () => {
    const session = runScenario();
    const view = session.projection();
    expect(view.status).toBe("done");
    expect(view.turn).toBe(1);
    expect(view.step).toBe(2);
    expect(view.finalText).toBe("看完了");
    expect(view.reasoning).toBe("先看一眼页面");
    expect(view.tools.map((t) => [t.toolCallId, t.status])).toEqual([
      ["c1", "ok"],
      ["c2", "failed"],
    ]);
    expect(view.tools[1]?.error).toBe("STALE_REF");
    expect(view.context).toEqual({ used: 1200, cap: 8000, pct: 15 });
    expect(view.usage?.toolCalls).toBe(2);
    expect(view.lastSeq).toBe(session.log.lastSeq());
  });

  it("幂等：同一批事件重放两次结果一致（多端必须一致）", () => {
    const session = runScenario();
    const events = session.log.since(0, "s1");
    expect(projectSession(events)).toEqual(projectSession(events));
    expect(projectSession(events)).toEqual(session.projection());
  });

  it("新一轮 turn/start 会重置上一轮的工具与正文（不把旧轮次串进新轮）", () => {
    const session = runScenario();
    session.startTurn("第二轮");
    session.startStep();
    session.delta("新的");
    const view = session.projection();
    expect(view.status).toBe("running");
    expect(view.finalText).toBe("新的");
    expect(view.tools).toEqual([]);
    expect(view.usage).toBeNull();
    expect(view.progress).toEqual([]);
  });

  it("turn/end 的未知 status 一律收束为 error（不伪造成功）", () => {
    const log = new EventLog();
    log.append("turn/start", "s1", { userText: "x" }, { turn: 1 });
    log.append("turn/end", "s1", { status: "weird", reason: "?", finalText: "", usage: {} }, { turn: 1 });
    expect(projectSession(log.since(0)).status).toBe("error");
  });

  it("progress 只保留最近 20 条（长任务不能把内存撑爆）", () => {
    const session = new KernelSession({ sessionId: "s1" });
    session.startTurn("x");
    for (let i = 0; i < 30; i++) session.progress(`n${i}`);
    const view = session.projection();
    expect(view.progress).toHaveLength(20);
    expect(view.progress[0]).toBe("n10");
    expect(view.progress[19]).toBe("n29");
  });
});

describe("KernelInbox：三入口语义固定在内核", () => {
  it("followup 进下一轮、steer/inject 进下一 step，且 inject 不唤醒", () => {
    const session = new KernelSession({ sessionId: "s1" });
    const a = session.inbox.followup("下一轮再说");
    const b = session.inbox.steer("插一句");
    const c = session.inbox.inject("后台补充");
    expect([a.delivery, b.delivery, c.delivery]).toEqual(["next-turn", "next-step", "next-step"]);
    expect([a.wake, b.wake, c.wake]).toEqual([true, true, false]);

    expect(session.inbox.claimNextStep().map((m) => m.text)).toEqual(["插一句", "后台补充"]);
    expect(session.inbox.claimNextStep()).toEqual([]);
    expect(session.inbox.claimNextTurn().map((m) => m.text)).toEqual(["下一轮再说"]);
    expect(session.inbox.size()).toBe(0);
  });

  it("clear 清空全部待处理（用户点停止的语义）", () => {
    const session = new KernelSession({ sessionId: "s1" });
    session.inbox.steer("a");
    session.inbox.followup("b");
    session.inbox.clear();
    expect(session.inbox.pending()).toEqual({ nextStep: [], nextTurn: [] });
  });
});

describe("attachTransport：内核 → 任意前端的唯一出口", () => {
  it("先补历史再接实时，按批发送且 seq 单调", async () => {
    const kernel = new EngineKernel();
    const session = kernel.session("s1");
    session.startTurn("hi");
    session.delta("已");

    const transport = new MemoryTransport();
    const attached = attachTransport(kernel.log, transport, { cursor: 0, sessionId: "s1", flushMs: 0 });
    expect(attached.needsResync).toBe(false);
    session.delta("收到");
    attached.detach();

    const seqs = transport.events().map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    expect(seqs.length).toBeGreaterThanOrEqual(4); // session/created + turn/start + 2 deltas
    expect(transport.events().at(-1)?.data).toEqual({ text: "收到" });
  });

  it("flushMs>0 时合批（不逐条打爆 IPC/WS），detach 时补发剩余", async () => {
    const kernel = new EngineKernel();
    const session = kernel.session("s1");
    const transport = new MemoryTransport();
    const attached = attachTransport(kernel.log, transport, { cursor: kernel.log.lastSeq(), flushMs: 50 });
    session.startTurn("x");
    session.delta("a");
    session.delta("b");
    expect(transport.batches).toHaveLength(0);
    attached.detach();
    expect(transport.events().map((e) => e.type)).toEqual(["turn/start", "assistant/delta", "assistant/delta"]);
  });

  it("cursor 早于保留窗口时 needsResync=true（客户端必须整表重拉）", () => {
    const log = new EventLog({ capacity: 2 });
    for (let i = 0; i < 6; i++) log.append("progress", "s1", { note: String(i) });
    const attached = attachTransport(log, new MemoryTransport(), { cursor: 0 });
    expect(attached.needsResync).toBe(true);
    attached.detach();
  });

  it("transport.send 抛错不会中断内核事件流", () => {
    const kernel = new EngineKernel();
    const boom = {
      id: "boom",
      kind: "in-memory" as const,
      capabilities: { streaming: true },
      send() {
        throw new Error("socket closed");
      },
    };
    const attached = attachTransport(kernel.log, boom, { flushMs: 0 });
    expect(() => kernel.session("s1").startTurn("x")).not.toThrow();
    expect(kernel.log.lastSeq()).toBeGreaterThan(0);
    attached.detach();
  });
});
