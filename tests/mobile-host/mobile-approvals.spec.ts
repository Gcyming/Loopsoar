/**
 * 审批决策链路补测：WS 消息驱动结算、已结算重复 respond 幂等、主动 deny 拒后收束。
 *
 * mobile-chat.spec.ts 已覆盖 HTTP respond、超时拒与重连重发；本文件补齐四条未覆盖路径：
 *   · 决策完全走 WS 通道：approval/respond → approval/result + approval/resolved 帧闭环；
 *   · 已结算的 requestId 再次 respond（HTTP 与 WS）→ resolved:false，工具不重复执行；
 *   · 主动 deny：工具不执行、拒绝结果落日志、回合照常收束；
 *   · WS 非法 choice：回 error 帧，连接保持可用。
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MockLlmClient } from "loopsoar-core/llm";
import { api, startHost, stopHost, waitForEvent, wsConnect, wsUrl } from "./helpers.ts";

function writeTool(executed: string[]) {
  return {
    name: "demo_write",
    description: "写一个演示文件",
    permissions: { write: true },
    schema: z.object({ path: z.string() }),
    execute: async (ctx: any) => {
      executed.push(String(ctx?.params?.path ?? "?"));
      return { ok: true, content: "写入成功" };
    },
  };
}

describe("mobile-host 审批决策补测", () => {
  it("决策完全走 WS：approval/respond → approval/result + resolved 帧，工具执行，流收束", async () => {
    const executed: string[] = [];
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "tool_call", toolCall: { id: "w1", name: "demo_write", args: { path: "ws.txt" } } }]);
    llm.addScript([{ kind: "text", text: "已按手机端决策处理" }, { kind: "done" }]);
    const started = await startHost({ llm, tools: [writeTool(executed) as any] });
    try {
      const ws = await wsConnect(wsUrl(started.url, "/ws", { token: started.token }));
      try {
        await ws.next("hello");
        const send = await api(started.url, "/api/chat/send", { token: started.token, body: { message: "写文件" } });
        expect(send.status).toBe(202);
        const sessionId = send.json.sessionId as string;

        const approval = await ws.next("approval/request");
        const requestId = approval.request.requestId as string;
        expect(approval.request).toMatchObject({ toolName: "demo_write" });
        expect(executed).toEqual([]);

        ws.send({ type: "approval/respond", requestId, choice: "allow-once" });
        const result = await ws.next("approval/result");
        expect(result).toMatchObject({ requestId, resolved: true });
        const resolved = await ws.next("approval/resolved");
        expect(resolved.requestId).toBe(requestId);

        const end = await waitForEvent(started.host, sessionId, (event) => event.type === "turn/end");
        expect((end.data as any)).toMatchObject({ status: "done", finalText: "已按手机端决策处理" });
        expect(executed).toEqual(["ws.txt"]);

        const events = await api(started.url, "/api/events?sessionId=" + sessionId, { token: started.token });
        const toolResult = (events.json.events as any[]).find((event) => event.type === "tool/result");
        expect(toolResult.data.result.ok).toBe(true);
      } finally {
        ws.close();
      }
    } finally {
      await stopHost(started);
    }
  });

  it("已结算重复 respond：HTTP 与 WS 都 resolved:false，工具只执行一次", async () => {
    const executed: string[] = [];
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "tool_call", toolCall: { id: "w2", name: "demo_write", args: { path: "once.txt" } } }]);
    llm.addScript([{ kind: "text", text: "只执行了一次" }, { kind: "done" }]);
    const started = await startHost({ llm, tools: [writeTool(executed) as any] });
    const sockets = [] as any[];
    try {
      const ws = await wsConnect(wsUrl(started.url, "/ws", { token: started.token }));
      sockets.push(ws);
      await ws.next("hello");

      const send = await api(started.url, "/api/chat/send", { token: started.token, body: { message: "写文件" } });
      expect(send.status).toBe(202);
      const sessionId = send.json.sessionId as string;
      const approval = await ws.next("approval/request");
      const requestId = approval.request.requestId as string;

      const first = await api(started.url, "/api/approvals/respond", {
        token: started.token,
        body: { requestId, choice: "allow-once" },
      });
      expect(first.json).toMatchObject({ ok: true, resolved: true, requestId });

      // 同一 requestId 第二次（HTTP）：结算入口幂等，返回 resolved:false
      const retry = await api(started.url, "/api/approvals/respond", {
        token: started.token,
        body: { requestId, choice: "allow-once" },
      });
      expect(retry.status).toBe(200);
      expect(retry.json).toMatchObject({ ok: true, resolved: false, requestId });

      // 同一 requestId 第三次（WS、改投 deny 也一样）：不得翻转已结算的决定
      ws.send({ type: "approval/respond", requestId, choice: "deny" });
      const wsResult = await ws.next("approval/result");
      expect(wsResult).toMatchObject({ requestId, resolved: false });

      const end = await waitForEvent(started.host, sessionId, (event) => event.type === "turn/end");
      expect((end.data as any).status).toBe("done");
      expect(executed).toEqual(["once.txt"]);
    } finally {
      for (const socket of sockets) socket.close();
      await stopHost(started);
    }
  });

  it("主动 deny：工具不执行，拒绝结果落日志，回合照常收束", async () => {
    const executed: string[] = [];
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "tool_call", toolCall: { id: "w3", name: "demo_write", args: { path: "denied.txt" } } }]);
    llm.addScript([{ kind: "text", text: "被拒后继续答复" }, { kind: "done" }]);
    const started = await startHost({ llm, tools: [writeTool(executed) as any] });
    const sockets = [] as any[];
    try {
      const ws = await wsConnect(wsUrl(started.url, "/ws", { token: started.token }));
      sockets.push(ws);
      await ws.next("hello");

      const send = await api(started.url, "/api/chat/send", { token: started.token, body: { message: "写文件" } });
      const sessionId = send.json.sessionId as string;
      const approval = await ws.next("approval/request");
      const requestId = approval.request.requestId as string;

      const deny = await api(started.url, "/api/approvals/respond", {
        token: started.token,
        body: { requestId, choice: "deny", customReason: "手机端拒绝" },
      });
      expect(deny.json).toMatchObject({ ok: true, resolved: true, requestId });

      const end = await waitForEvent(started.host, sessionId, (event) => event.type === "turn/end", 10_000);
      expect((end.data as any)).toMatchObject({ status: "done", finalText: "被拒后继续答复" });
      expect(executed).toEqual([]);

      const events = await api(started.url, "/api/events?sessionId=" + sessionId, { token: started.token });
      const toolResult = (events.json.events as any[]).find((event) => event.type === "tool/result");
      expect(toolResult.data).toMatchObject({ toolCallId: "w3", toolName: "demo_write" });
      expect(toolResult.data.result.ok).toBe(false);
    } finally {
      for (const socket of sockets) socket.close();
      await stopHost(started);
    }
  });

  it("WS 非法 choice：回 error 帧，连接保持可用", async () => {
    const started = await startHost();
    try {
      const ws = await wsConnect(wsUrl(started.url, "/ws", { token: started.token }));
      try {
        await ws.next("hello");
        ws.send({ type: "approval/respond", requestId: "any", choice: "maybe" });
        const err = await ws.next("error");
        expect(err.message).toContain("choice 不合法");
        // 协议层错误不断连：ping/pong 证明通道仍然可用
        ws.send({ type: "ping" });
        expect((await ws.next("pong")).type).toBe("pong");
      } finally {
        ws.close();
      }
    } finally {
      await stopHost(started);
    }
  });
});