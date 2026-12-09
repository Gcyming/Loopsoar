/**
 * 运行中插话（steer）路由。
 *
 * 断言语义与 PC 的 chat.steer 一致：
 *   · accepted=false 是**业务结果**（没有运行中的轮次 / 队列满），走 200 而不是 4xx；
 *   · 空文本是请求错误（400）；
 *   · 撤销返回是否确实撤销。
 */
import { describe, expect, it } from "vitest";
import { handleSteerRoutes } from "../../packages/mobile-host/src/steerRoutes.ts";

interface Sent {
  status: number;
  body: unknown;
}

function harness(chat: {
  steer?: (sessionId: string | undefined, text: string, steerId?: string) => unknown;
  steerCancel?: (sessionId: string | undefined, steerId: string) => boolean;
}) {
  const sent: Sent[] = [];
  const deps = {
    pathname: "/api/chat/steer",
    method: "POST",
    readBody: async () => ({}),
    sendJson: (_res: unknown, status: number, body: unknown) => {
      sent.push({ status, body });
    },
    res: {} as never,
    chat: {
      steer:
        chat.steer ??
        ((_sessionId, _text) => ({ accepted: true, steerId: "s1" })),
      steerCancel: chat.steerCancel ?? (() => true),
    },
    validSessionId: (raw: unknown) => (typeof raw === "string" && raw.length > 0 ? raw : undefined),
  };
  return { sent, deps };
}

describe("steer 路由", () => {
  it("没有运行中的轮次时回 200 + accepted:false（不是请求错误）", async () => {
    const { sent, deps } = harness({
      steer: () => ({ accepted: false, steerId: "s1", reason: "no-running" }),
    });
    const handled = await handleSteerRoutes({
      ...deps,
      readBody: async () => ({ text: "顺便看看 B" }),
    } as never);
    expect(handled).toBe(true);
    expect(sent[0]?.status).toBe(200);
    expect(sent[0]?.body).toMatchObject({ accepted: false, reason: "no-running" });
  });

  it("空文本是请求错误（400）", async () => {
    const { sent, deps } = harness({});
    await handleSteerRoutes({ ...deps, readBody: async () => ({ text: "   " }) } as never);
    expect(sent[0]?.status).toBe(400);
  });

  it("投递成功把文本与 steerId 原样交给 ChatService", async () => {
    let seen: { sessionId?: string; text?: string; steerId?: string } = {};
    const { deps } = harness({
      steer: (sessionId, text, steerId) => {
        seen = { ...(sessionId ? { sessionId } : {}), text, ...(steerId ? { steerId } : {}) };
        return { accepted: true, steerId: steerId ?? "" };
      },
    });
    await handleSteerRoutes({
      ...deps,
      readBody: async () => ({ text: "改成用 pandas", sessionId: "sess-1", steerId: "k-9" }),
    } as never);
    expect(seen).toEqual({ sessionId: "sess-1", text: "改成用 pandas", steerId: "k-9" });
  });

  it("非法 sessionId 被丢弃（不会把脏 id 传进内核）", async () => {
    let received: string | undefined = "sentinel";
    const { deps } = harness({
      steer: (sessionId) => {
        received = sessionId;
        return { accepted: true, steerId: "s1" };
      },
    });
    await handleSteerRoutes({
      ...deps,
      readBody: async () => ({ text: "hi", sessionId: 42 }),
    } as never);
    expect(received).toBeUndefined();
  });

  it("非 POST 一律 405", async () => {
    const { sent, deps } = harness({});
    await handleSteerRoutes({ ...deps, method: "GET" } as never);
    expect(sent[0]?.status).toBe(405);
  });

  it("撤销走 /api/chat/steer/cancel 并回报结果", async () => {
    const { sent, deps } = harness({ steerCancel: () => false });
    await handleSteerRoutes({
      ...deps,
      pathname: "/api/chat/steer/cancel",
      readBody: async () => ({ steerId: "k-9" }),
    } as never);
    expect(sent[0]?.body).toEqual({ cancelled: false });
  });

  it("别的路径不接管（返回 false 交给后续路由）", async () => {
    const { deps } = harness({});
    expect(await handleSteerRoutes({ ...deps, pathname: "/api/chat/send" } as never)).toBe(false);
  });
});
