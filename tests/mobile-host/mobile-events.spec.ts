/**
 * A2/A8 事件续读：cursor 二分补发、needsResync、容量裁剪 retainedFrom、WS 首帧 hello + 增量推送。
 */
import { describe, expect, it } from "vitest";
import { api, seedJournal, startHost, stopHost, waitForEvent, wsConnect, wsUrl, type SeedEvent } from "./helpers.ts";

const TURN_EVENTS: SeedEvent[] = [
  { type: "turn/start", data: { userText: "你好" }, turn: 1, step: 0 },
  { type: "assistant/delta", data: { text: "你" }, turn: 1, step: 1 },
  { type: "assistant/delta", data: { text: "好" }, turn: 1, step: 1 },
  {
    type: "turn/end",
    data: {
      status: "done",
      reason: "完成",
      finalText: "你好",
      usage: { rounds: 1, toolCalls: 0, totalTokens: 3, wallClockMs: 5 },
    },
    turn: 1,
  },
];

describe("mobile-host 事件续读", () => {
  it("GET /api/events：重放历史 seq 原样、cursor 续读、非法 cursor 回退 0", async () => {
    const started = await startHost({ seed: (dataDir) => seedJournal(dataDir, "s1", TURN_EVENTS) });
    try {
      const all = await api(started.url, "/api/events?sessionId=s1", { token: started.token });
      expect(all.status).toBe(200);
      expect(all.json.events.map((event: any) => event.seq)).toEqual([1, 2, 3, 4]);
      expect(all.json).toMatchObject({ cursor: 4, lastSeq: 4, needsResync: false, retainedFrom: 1 });
      expect(all.json.events[3].data.finalText).toBe("你好");

      const page = await api(started.url, "/api/events?sessionId=s1&cursor=2", { token: started.token });
      expect(page.json.events.map((event: any) => event.seq)).toEqual([3, 4]);
      expect(page.json.cursor).toBe(4);

      const limited = await api(started.url, "/api/events?sessionId=s1&cursor=0&limit=2", { token: started.token });
      expect(limited.json.events.map((event: any) => event.seq)).toEqual([1, 2]);
      expect(limited.json.cursor).toBe(2);

      const ahead = await api(started.url, "/api/events?sessionId=s1&cursor=99", { token: started.token });
      expect(ahead.json.events).toEqual([]);
      expect(ahead.json.needsResync).toBe(true);
    } finally {
      await stopHost(started);
    }
  });

  it("投影接口：/api/view 与 /api/sessions 来自同一份事件投影", async () => {
    const started = await startHost({ seed: (dataDir) => seedJournal(dataDir, "s1", TURN_EVENTS) });
    try {
      const view = await api(started.url, "/api/view?sessionId=s1", { token: started.token });
      expect(view.json.ok).toBe(true);
      expect(view.json.view).toMatchObject({ sessionId: "s1", status: "done", turn: 1, finalText: "你好" });

      const unknown = await api(started.url, "/api/view?sessionId=nope", { token: started.token });
      expect(unknown.json).toMatchObject({ ok: false, view: null });

      const sessions = await api(started.url, "/api/sessions", { token: started.token });
      // 0.3.0 起会话摘要多了 title/updatedAt/messageCount（抽屉展示用）：
      // 用 matchObject 断言关键字段，避免每次加展示字段就改用例。
      expect(sessions.json.sessions).toHaveLength(1);
      expect(sessions.json.sessions[0]).toMatchObject({
        sessionId: "s1",
        turn: 1,
        status: "done",
        lastSeq: 4,
        title: "你好",
        messageCount: 1,
      });
    } finally {
      await stopHost(started);
    }
  });

  it("容量裁剪：EventLog 只留尾部，旧 cursor 触发 needsResync + retainedFrom", async () => {
    const started = await startHost({
      seed: (dataDir) => seedJournal(dataDir, "s1", TURN_EVENTS),
      eventCapacity: 3,
    });
    try {
      expect(started.host.kernel.log.retainedFrom()).toBe(2);
      const res = await api(started.url, "/api/events?sessionId=s1&cursor=0", { token: started.token });
      expect(res.json.needsResync).toBe(true);
      expect(res.json.retainedFrom).toBe(2);
      expect(res.json.events.map((event: any) => event.seq)).toEqual([2, 3, 4]);
      // 投影仍可从可用事件重建收束状态（turn/end 保留）
      expect(res.json.events[2].data.finalText).toBe("你好");
    } finally {
      await stopHost(started);
    }
  });

  it("WS：hello 带 cursor/lastSeq，cursor 补历史，新事件按批推送", async () => {
    const started = await startHost({ seed: (dataDir) => seedJournal(dataDir, "s1", TURN_EVENTS) });
    try {
      const replay = await wsConnect(wsUrl(started.url, "/ws", { token: started.token, sessionId: "s1", cursor: "0" }));
      try {
        const hello = await replay.next("hello");
        expect(hello).toMatchObject({ sessionId: "s1", lastSeq: 4, needsResync: false });
        const replayed = await replay.next("events");
        expect(replayed.events.map((event: any) => event.seq)).toEqual([1, 2, 3, 4]);
        replay.send({ type: "ping" });
        expect((await replay.next("pong")).type).toBe("pong");
      } finally {
        replay.close();
      }

      // 从 lastSeq 之后接入：不重放历史，只收增量
      const live = await wsConnect(wsUrl(started.url, "/ws", { token: started.token, sessionId: "s1", cursor: "4" }));
      try {
        await live.next("hello");
        started.host.kernel.log.append("progress", "s1", { note: "实时推送" }, { turn: 1, step: 1 });
        const frame = await live.next("events");
        const event = frame.events[frame.events.length - 1];
        expect(event.type).toBe("progress");
        expect(event.seq).toBe(5);
        expect(frame).toMatchObject({ cursor: 5, lastSeq: 5 });
      } finally {
        live.close();
      }

      // subscribe 切会话：重新 hello，且不串会话
      const switched = await wsConnect(wsUrl(started.url, "/ws", { token: started.token, sessionId: "s1", cursor: "5" }));
      try {
        await switched.next("hello");
        switched.send({ type: "subscribe", sessionId: "s2", cursor: 0 });
        const hello2 = await switched.next("hello");
        expect(hello2.sessionId).toBe("s2");
        switched.send({ type: "subscribe", sessionId: "../evil", cursor: 0 });
        expect((await switched.next("error")).message).toContain("sessionId");
      } finally {
        switched.close();
      }
    } finally {
      await stopHost(started);
    }
  });
});
