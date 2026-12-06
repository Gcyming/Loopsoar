import { describe, expect, it } from "vitest";
import { createKernelApi } from "loopsoar-mobile-ui/api/kernelApi";
import type { HostHttp } from "loopsoar-mobile-ui/api/http";

function recorder(result: unknown, calls: string[]): HostHttp {
  return {
    getJson: async <T>(path: string): Promise<T> => {
      calls.push(path);
      return result as T;
    },
    postJson: async <T>(): Promise<T> => {
      throw new Error("kernelApi 不应发 POST");
    },
  };
}

describe("createKernelApi.view", () => {
  it("/api/view?sessionId=… 解析投影", async () => {
    const calls: string[] = [];
    const api = createKernelApi(
      recorder(
        {
          ok: true,
          view: {
            sessionId: "s-1",
            status: "done",
            finalText: "历史正文",
            turn: 2,
            lastSeq: 8,
            reasoning: "想过",
            tools: [{ toolCallId: "c1", toolName: "read_file", status: "ok", content: "内容" }],
          },
        },
        calls,
      ),
    );
    const result = await api.view("s-1");
    expect(calls).toEqual(["/api/view?sessionId=s-1"]);
    expect(result.ok).toBe(true);
    expect(result.view).toMatchObject({ sessionId: "s-1", finalText: "历史正文", lastSeq: 8 });
    expect(result.view?.reasoning).toBe("想过");
  });

  it("ok:false 保留宿主 reason；ok:true 但投影非法 → 格式错误", async () => {
    let calls: string[] = [];
    let api = createKernelApi(recorder({ ok: false, view: null, reason: "会话尚未在内核中创建" }, calls));
    expect(await api.view("s-1")).toEqual({ ok: false, view: null, reason: "会话尚未在内核中创建" });

    calls = [];
    api = createKernelApi(recorder({ ok: true, view: {} }, calls));
    expect(await api.view("s-1")).toEqual({ ok: false, view: null, reason: "投影格式不合法" });

    calls = [];
    api = createKernelApi(recorder("oops", calls));
    expect((await api.view("s-1")).ok).toBe(false);
  });
});

describe("createKernelApi.events", () => {
  it("带 sessionId/cursor/limit 查询，解析事件页与游标", async () => {
    const calls: string[] = [];
    const api = createKernelApi(
      recorder(
        {
          events: [{ seq: 3, type: "assistant/delta", sessionId: "s-1", ts: 9, data: { text: "hi" } }],
          cursor: 3,
          lastSeq: 5,
          needsResync: false,
          retainedFrom: 1,
          instanceId: "inst-1",
        },
        calls,
      ),
    );
    const page = await api.events({ sessionId: "s-1", cursor: 2, limit: 500 });
    expect(calls).toEqual(["/api/events?sessionId=s-1&cursor=2&limit=500"]);
    expect(page.events).toHaveLength(1);
    expect(page.cursor).toBe(3);
    expect(page.lastSeq).toBe(5);
    expect(page.retainedFrom).toBe(1);
    expect(page.instanceId).toBe("inst-1");
  });

  it("坏回包：events 兜底空数组、cursor 回落入参", async () => {
    const api = createKernelApi(recorder({ events: "oops" }, []));
    const page = await api.events({ sessionId: "s-2", cursor: 7 });
    expect(page.events).toEqual([]);
    expect(page.cursor).toBe(7);
    expect(page.needsResync).toBe(false);
  });
});
