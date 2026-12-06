import { describe, expect, it } from "vitest";
import { createApprovalApi } from "loopsoar-mobile-ui/api/approvalApi";
import type { HostHttp } from "loopsoar-mobile-ui/api/http";
import {
  applyApprovalStoreEvent,
  approvalsForSession,
  createApprovalStoreState,
} from "loopsoar-mobile-ui/state/approvalStore";
import type { ApprovalRequestView } from "loopsoar-mobile-ui/api/types";

const request = (requestId: string, sessionId?: string): ApprovalRequestView => ({
  requestId,
  toolName: "Bash",
  ...(sessionId ? { sessionId } : {}),
});

function recorder(result: unknown, calls: Array<{ path: string; body: unknown }>): HostHttp {
  return {
    getJson: async <T>(): Promise<T> => {
      throw new Error("approvalApi 不应发 GET");
    },
    postJson: async <T>(path: string, body: unknown): Promise<T> => {
      calls.push({ path, body });
      return result as T;
    },
  };
}

describe("createApprovalApi.respond", () => {
  it("POST /api/approvals/respond：requestId + choice（+ customReason）", async () => {
    const calls: Array<{ path: string; body: unknown }> = [];
    const api = createApprovalApi(recorder({ ok: true, resolved: true, requestId: "req-1" }, calls));
    expect(await api.respond("req-1", "allow-once")).toEqual({
      ok: true,
      resolved: true,
      requestId: "req-1",
    });
    await api.respond("req-2", "deny", "不同意删除");
    expect(calls).toEqual([
      { path: "/api/approvals/respond", body: { requestId: "req-1", choice: "allow-once" } },
      { path: "/api/approvals/respond", body: { requestId: "req-2", choice: "deny", customReason: "不同意删除" } },
    ]);
  });

  it("回包 ok 缺失时按 resolved 兜底；requestId 缺失回填入参", async () => {
    const api = createApprovalApi(recorder({ resolved: true }, []));
    expect(await api.respond("req-9", "allow-session")).toEqual({
      ok: true,
      resolved: true,
      requestId: "req-9",
    });
    const empty = createApprovalApi(recorder({}, []));
    expect(await empty.respond("req-10", "deny")).toEqual({
      ok: false,
      resolved: false,
      requestId: "req-10",
    });
  });
});

describe("applyApprovalStoreEvent（requestId 幂等）", () => {
  it("requested 同一 requestId 只保留首帧，不重复出卡", () => {
    let state = createApprovalStoreState();
    state = applyApprovalStoreEvent(state, { type: "requested", request: request("req-1", "s-1") });
    state = applyApprovalStoreEvent(state, { type: "requested", request: request("req-1", "s-1") });
    state = applyApprovalStoreEvent(state, { type: "requested", request: request("req-2", "s-1") });
    expect(state.pending.map((row) => row.requestId)).toEqual(["req-1", "req-2"]);
  });

  it("resolved 移除指定卡；其它卡保留；clear 清空", () => {
    let state = createApprovalStoreState();
    state = applyApprovalStoreEvent(state, { type: "requested", request: request("req-1") });
    state = applyApprovalStoreEvent(state, { type: "requested", request: request("req-2") });
    state = applyApprovalStoreEvent(state, { type: "resolved", requestId: "req-1" });
    expect(state.pending.map((row) => row.requestId)).toEqual(["req-2"]);
    state = applyApprovalStoreEvent(state, { type: "resolved", requestId: "req-unknown" });
    expect(state.pending).toHaveLength(1);
    state = applyApprovalStoreEvent(state, { type: "clear" });
    expect(state.pending).toEqual([]);
  });
});

describe("approvalsForSession", () => {
  const state = {
    pending: [request("req-1", "s-1"), request("req-2", "s-2"), request("req-3")],
  };

  it("null 会话显示全部；指定会话含本会话与无归属卡", () => {
    expect(approvalsForSession(state, null)).toHaveLength(3);
    expect(approvalsForSession(state, "s-1").map((row) => row.requestId)).toEqual(["req-1", "req-3"]);
    expect(approvalsForSession(state, "s-2").map((row) => row.requestId)).toEqual(["req-2", "req-3"]);
  });
});
