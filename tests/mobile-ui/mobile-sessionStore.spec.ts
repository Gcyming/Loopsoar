import { describe, expect, it } from "vitest";
import {
  applySessionStoreEvent,
  createSessionStoreState,
  sessionStatusLabel,
  sortSessions,
  toSessionView,
  toSessionViews,
} from "loopsoar-mobile-ui/state/sessionStore";
import { createSessionsApi } from "loopsoar-mobile-ui/api/sessionsApi";
import type { HostHttp } from "loopsoar-mobile-ui/api/http";
import type { SessionSummary } from "loopsoar-mobile-ui/api/types";

const summary = (sessionId: string, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId,
  turn: 1,
  status: "idle",
  lastSeq: 10,
  ...overrides,
});

describe("applySessionStoreEvent", () => {
  it("loaded 按 lastSeq 排序；activeId 不在新表时回落到首个", () => {
    let state = createSessionStoreState({ activeId: "s-1" });
    state = applySessionStoreEvent(state, {
      type: "loaded",
      sessions: [summary("s-1", { lastSeq: 3 }), summary("s-2", { lastSeq: 9 })],
    });
    expect(state.sessions.map((row) => row.sessionId)).toEqual(["s-2", "s-1"]);
    expect(state.activeId).toBe("s-1");
    const dropped = applySessionStoreEvent(
      { ...state, activeId: "s-gone" },
      { type: "loaded", sessions: [summary("s-2")] },
    );
    expect(dropped.activeId).toBe("s-2");
  });

  it("loaded 显式 activeId:null 表示「新会话」，不回落", () => {
    const state = applySessionStoreEvent(createSessionStoreState({ activeId: "s-1" }), {
      type: "loaded",
      sessions: [summary("s-1")],
      activeId: null,
    });
    expect(state.activeId).toBeNull();
  });

  it("active_changed / upsert / clear", () => {
    let state = createSessionStoreState({ sessions: [summary("s-1")] });
    state = applySessionStoreEvent(state, { type: "active_changed", sessionId: "s-2" });
    expect(state.activeId).toBe("s-2");
    state = applySessionStoreEvent(state, { type: "upsert", session: summary("s-3", { lastSeq: 30 }) });
    expect(state.sessions.map((row) => row.sessionId)).toEqual(["s-3", "s-1"]);
    state = applySessionStoreEvent(state, { type: "upsert", session: summary("s-3", { lastSeq: 1 }) });
    expect(state.sessions).toHaveLength(2);
    state = applySessionStoreEvent(state, { type: "clear" });
    expect(state).toEqual({ sessions: [], activeId: null });
  });
});

describe("排序与派生文案", () => {
  it("sortSessions：lastSeq 降序 → turn 降序 → id 稳定", () => {
    const sorted = sortSessions([
      summary("a", { lastSeq: 5, turn: 1 }),
      summary("b", { lastSeq: 9, turn: 1 }),
      summary("c", { lastSeq: 5, turn: 2 }),
      summary("d", { lastSeq: 5, turn: 1 }),
    ]);
    expect(sorted.map((row) => row.sessionId)).toEqual(["b", "c", "a", "d"]);
  });

  it("sessionStatusLabel 覆盖全部内核状态，未知原样", () => {
    expect(sessionStatusLabel("idle")).toBe("待命");
    expect(sessionStatusLabel("running")).toBe("生成中");
    expect(sessionStatusLabel("no-progress")).toBe("无进展");
    expect(sessionStatusLabel("weird")).toBe("weird");
  });

  it("toSessionView：空会话叫「新会话」，否则按 id 前 6 位命名", () => {
    expect(toSessionView(summary("abcdef123", { lastSeq: 0, turn: 0 }))).toEqual({
      id: "abcdef123",
      title: "新会话",
      turn: 0,
      status: "idle",
      statusLabel: "待命",
      lastSeq: 0,
    });
    expect(toSessionView(summary("abcdef123", { status: "running" })).title).toBe("会话 abcdef");
    expect(toSessionViews([summary("x1"), summary("x2")])).toHaveLength(2);
  });
});

describe("createSessionsApi.list", () => {
  it("GET /api/sessions，过滤缺 sessionId 的行，缺省字段兜底", async () => {
    const http: HostHttp = {
      getJson: async <T>(): Promise<T> =>
        ({
          sessions: [
            { sessionId: "s-1", turn: 2, status: "running", lastSeq: 7 },
            { turn: 1 },
            { sessionId: "s-2" },
          ],
        }) as T,
      postJson: async <T>(): Promise<T> => {
        throw new Error("不应 POST");
      },
    };
    expect(await createSessionsApi(http).list()).toEqual([
      { sessionId: "s-1", turn: 2, status: "running", lastSeq: 7 },
      { sessionId: "s-2", turn: 0, status: "idle", lastSeq: 0 },
    ]);
    const broken: HostHttp = {
      getJson: async <T>(): Promise<T> => ({}) as T,
      postJson: async <T>(): Promise<T> => ({}) as T,
    };
    expect(await createSessionsApi(broken).list()).toEqual([]);
  });
});
