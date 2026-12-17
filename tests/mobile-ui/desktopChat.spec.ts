/**
 * 桌面源的对话：发消息 / 读投影 / 轮询到空闲。
 *
 * 这里没有"看起来成功"的余地：发失败要说清是没配对、档位不允许还是连不上；
 * 轮询超时不算错误（长任务可能真跑很久），但要能把最后一次投影交回去。
 */
import { describe, expect, it, vi } from "vitest";
import { sendMessage, viewSession, waitForIdle } from "../../packages/mobile-ui/src/desktop/chat.ts";
import type { DesktopConnection } from "../../packages/mobile-ui/src/desktop/connection.ts";

const CONN: DesktopConnection = { id: "d1", name: "我的电脑", url: "https://gw.example", token: "tok" };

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

describe("sendMessage", () => {
  it("投递成功返回 turnId，并且带 Access 头与 Bearer", async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 200, body: JSON.stringify({ accepted: true, turnId: "turn-9" }) }));
    const out = await sendMessage({ ...CONN, cfId: "id", cfSecret: "sec" }, "s1", "你好", impl);
    expect(out).toEqual({ turnId: "turn-9" });
    expect(calls[0].url).toBe("https://gw.example/api/chat");
    expect(JSON.parse(calls[0].init.body)).toEqual({ sessionId: "s1", text: "你好" });
    expect(calls[0].init.headers).toMatchObject({ Authorization: "Bearer tok", "CF-Access-Client-Id": "id" });
  });

  it("没配对直接拒（不发请求）", async () => {
    const { impl, calls } = fakeFetch(() => ({ status: 200, body: "{}" }));
    await expect(sendMessage({ ...CONN, token: undefined }, "s1", "x", impl)).rejects.toThrow(/还没配对/);
    expect(calls).toHaveLength(0);
  });

  it("403 把服务端原话带出来（档位不允许时要知道原因）", async () => {
    const { impl } = fakeFetch(() => ({ status: 403, body: JSON.stringify({ error: "当前访问档位不允许该接口" }) }));
    await expect(sendMessage(CONN, "s1", "x", impl)).rejects.toThrow(/档位/);
  });

  it("401 → 配对失效文案", async () => {
    const { impl } = fakeFetch(() => ({ status: 401, body: "{}" }));
    await expect(sendMessage(CONN, "s1", "x", impl)).rejects.toThrow(/配对已失效/);
  });
});

describe("viewSession", () => {
  it("正常投影原样映射", async () => {
    const { impl } = fakeFetch(() => ({ status: 200, body: JSON.stringify({ sessionId: "s1", status: "running", finalText: "在做", tools: [{ name: "t", status: "ok", at: 1 }], lastSeq: 5, updatedAt: 7 }) }));
    const view = await viewSession(CONN, "s1", impl);
    expect(view).toMatchObject({ sessionId: "s1", status: "running", finalText: "在做", lastSeq: 5 });
    expect(view?.tools).toHaveLength(1);
  });

  it("404 → null（会话不存在不是错误）", async () => {
    const { impl } = fakeFetch(() => ({ status: 404, body: "{}" }));
    await expect(viewSession(CONN, "nope", impl)).resolves.toBeNull();
  });
});

describe("waitForIdle", () => {
  it("先 running 后 idle：中途回调 + 最终返回空闲投影", async () => {
    let call = 0;
    const { impl } = fakeFetch(() => {
      call += 1;
      return { status: 200, body: JSON.stringify({ sessionId: "s1", status: call < 3 ? "running" : "idle", finalText: "第" + call + "次" }) };
    });
    const seen: string[] = [];
    const out = await waitForIdle(CONN, "s1", { fetchImpl: impl, onUpdate: (v) => seen.push(v.status) });
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(out?.status).toBe("idle");
  });

  it("abort 后立刻停手，不会继续打电脑", async () => {
    const controller = new AbortController();
    let calls = 0;
    const { impl } = fakeFetch(() => {
      calls += 1;
      controller.abort();
      return { status: 200, body: JSON.stringify({ sessionId: "s1", status: "running", finalText: "x" }) };
    });
    await waitForIdle(CONN, "s1", { fetchImpl: impl, signal: controller.signal });
    expect(calls).toBe(1);
  });
});
