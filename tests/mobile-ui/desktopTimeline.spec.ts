/**
 * 时间线 / 审批 / 询问的客户端：映射与错误归因。
 *
 * 这一层不做缓存、不做乐观更新——手机看到的必须就是电脑上的事实。
 */
import { describe, expect, it } from "vitest";
import { fetchApprovals, fetchAsks, fetchTimeline, respondApproval, respondAsk } from "../../packages/mobile-ui/src/desktop/timeline.ts";
import type { DesktopConnection } from "../../packages/mobile-ui/src/desktop/connection.ts";

const CONN: DesktopConnection = { id: "d", name: "电脑", url: "https://gw.example", token: "tok" };

function fakeFetch(handler: (url: string, init?: any) => { status: number; body: string }) {
  const calls: { url: string; init?: any }[] = [];
  const impl = ((url: string, init?: any) => {
    calls.push({ url, init });
    const r = handler(url, init);
    return Promise.resolve({
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      text: () => Promise.resolve(r.body),
      json: () => Promise.resolve(JSON.parse(r.body)),
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("fetchTimeline", () => {
  it("消息与工具都映射；坏项被丢掉而不是渲染成空白", async () => {
    const { impl } = fakeFetch(() => ({
      status: 200,
      body: JSON.stringify({
        sessionId: "s1",
        truncated: true,
        items: [
          { kind: "message", role: "user", text: "你好", ts: 1 },
          { kind: "tool", toolCallId: "t1", name: "file_read", status: "ok", args: "{}", content: "ok", startedAt: 2, endedAt: 3 },
          { kind: "tool", toolCallId: "t2", name: "x", status: "running", args: "", content: "" },
          { kind: "message", role: "system", text: "不该出现", ts: 4 },
          { 垃圾: true },
        ],
      }),
    }));
    const result = await fetchTimeline(CONN, "s1", impl);
    expect(result.truncated).toBe(true);
    expect(result.items).toHaveLength(3);
    expect(result.items[1]).toMatchObject({ kind: "tool", name: "file_read", status: "ok", endedAt: 3 });
  });

  it("401 → 配对失效（不是「没内容」）", async () => {
    const { impl } = fakeFetch(() => ({ status: 401, body: "{}" }));
    await expect(fetchTimeline(CONN, "s1", impl)).rejects.toThrow(/配对已失效/);
  });
});

describe("approvals / asks", () => {
  it("清单映射；形状不对时返回空数组（不炸面板）", async () => {
    const ok = fakeFetch(() => ({ status: 200, body: JSON.stringify({ approvals: [{ requestId: "p1", toolName: "file_write", target: "a" }] }) }));
    expect(await fetchApprovals(CONN, ok.impl)).toEqual([{ requestId: "p1", toolName: "file_write", target: "a" }]);

    const bad = fakeFetch(() => ({ status: 200, body: JSON.stringify({ approvals: "nope" }) }));
    expect(await fetchApprovals(CONN, bad.impl)).toEqual([]);
  });

  it("没有令牌时直接返回空（不发请求）", async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 200, body: "{}" }));
    expect(await fetchApprovals({ ...CONN, token: undefined }, impl)).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it("回答审批回传 received", async () => {
    const { impl } = fakeFetch(() => ({ status: 200, body: JSON.stringify({ received: true }) }));
    expect(await respondApproval(CONN, "p1", "deny", impl)).toBe(true);
  });

  it("询问清单与回答（选项 + 自由文本都要能带）", async () => {
    const list = fakeFetch(() => ({
      status: 200,
      body: JSON.stringify({ asks: [{ requestId: "a1", question: "选？", options: [{ value: "x", label: "X", description: "说明" }], allowFreeText: true, multiSelect: false, expiresAt: 9 }] }),
    }));
    const asks = await fetchAsks(CONN, list.impl);
    expect(asks[0]).toMatchObject({ requestId: "a1", question: "选？" });
    expect(asks[0].options[0]).toEqual({ value: "x", label: "X", description: "说明" });

    const respond = fakeFetch(() => ({ status: 200, body: JSON.stringify({ received: true }) }));
    expect(await respondAsk(CONN, "a1", { answer: "X", selected: ["x"] }, respond.impl)).toBe(true);
    expect(JSON.parse(respond.calls[0].init.body)).toEqual({ requestId: "a1", answer: "X", selected: ["x"] });
  });
});
