/**
 * A3/A6 对话与审批：
 *   · 202 立即返回，正文以 turn/end.data.finalText 为唯一权威（客户端不得拼 delta）；
 *   · 同会话并发 fail-fast 409、可停止；
 *   · 审批经 WS 下发、可重复下发同一张卡（requestId 幂等）、HTTP/WS 用 mobile voter 结算；
 *   · 超时 = 拒绝，工具不执行。
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MockLlmClient, type LlmChunk, type LlmClient, type LlmRequest } from "loopsoar-core/llm";
import { api, sleep, startHost, stopHost, waitForEvent, wsConnect, wsUrl, type StartedHost } from "./helpers.ts";

class SlowLlm implements LlmClient {
  constructor(
    private readonly delayMs: number,
    private readonly text = "慢回复",
  ) {}
  async *invoke(_req: LlmRequest): AsyncIterable<LlmChunk> {
    await sleep(this.delayMs);
    yield { kind: "text", text: this.text };
    yield { kind: "done" };
  }
}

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

describe("mobile-host 对话流", () => {
  it("finalText 权威：turn/end 与 /api/view 逐字一致，第二轮 turn 递增", async () => {
    // ChatService 的输出过滤器按「完整行」放行（packages/core/src/filter.ts:118-147）：
    // 没有换行的整段文本会全部留在 buffer 里，收尾 flush 只进 chunk batcher、不镜像 kernel
    // （packages/services/src/chat.ts:1282-1288），因此 kernel 日志里可能没有 assistant/delta。
    // 这里用带换行的文本验证「完整行会镜像成 delta」，同时 finalText 仍是权威全文。
    const firstText = "收到你的消息了。\n\n这是完整分析：先给结论，再说明依据。";
    const secondText = "第二轮回复。\n第二段继续说明，随后收束本轮。";
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "text", text: firstText }, { kind: "done" }]);
    llm.addScript([{ kind: "text", text: secondText }, { kind: "done" }]);
    const started = await startHost({ llm });
    try {
      const first = await api(started.url, "/api/chat/send", { token: started.token, body: { message: "你好" } });
      expect(first.status).toBe(202);
      expect(first.json).toMatchObject({ accepted: true, turn: 1 });
      expect(first.json.sessionId).toMatch(/^mobile-/);
      const sessionId = first.json.sessionId as string;

      const end1 = await waitForEvent(started.host, sessionId, (event) => event.type === "turn/end");
      const data1 = end1.data as any;
      expect(data1.status).toBe("done");
      expect(data1.finalText).toBe(firstText);

      const view1 = await api(started.url, "/api/view?sessionId=" + sessionId, { token: started.token });
      expect(view1.json.view).toMatchObject({ status: "done", finalText: firstText, turn: 1 });
      expect(view1.json.view.finalText).toBe(data1.finalText);

      const events = await api(started.url, "/api/events?sessionId=" + sessionId, { token: started.token });
      const types = (events.json.events as any[]).map((event) => event.type);
      for (const required of ["turn/start", "assistant/delta", "turn/end"]) {
        expect(types, required).toContain(required);
      }
      const persisted = (events.json.events as any[]).filter((event) => event.type === "turn/end").pop();
      expect(persisted.data.finalText).toBe(data1.finalText);

      const second = await api(started.url, "/api/chat/send", {
        token: started.token,
        body: { sessionId, message: "再说一次" },
      });
      expect(second.status).toBe(202);
      expect(second.json.turn).toBe(2);
      const end2 = await waitForEvent(started.host, sessionId, (event) => event.type === "turn/end" && event.turn === 2);
      expect((end2.data as any).finalText).toBe(secondText);
    } finally {
      await stopHost(started);
    }
  });

  it("同会话并发：第二个请求 409 fail-fast，不产生交叉事件", async () => {
    const started = await startHost({ llm: new SlowLlm(400) });
    try {
      const send = await api(started.url, "/api/chat/send", { token: started.token, body: { message: "第一条" } });
      expect(send.status).toBe(202);
      const sessionId = send.json.sessionId as string;
      const overlap = await api(started.url, "/api/chat/send", {
        token: started.token,
        body: { sessionId, message: "并发第二条" },
      });
      expect(overlap.status).toBe(409);
      expect(overlap.json.error).toContain("正在生成");
      await waitForEvent(started.host, sessionId, (event) => event.type === "turn/end");
    } finally {
      await stopHost(started);
    }
  });

  it("stop：进行中的回合以 aborted 收束，重复 stop 返回 false", async () => {
    const started = await startHost({ llm: new SlowLlm(2_000) });
    try {
      const send = await api(started.url, "/api/chat/send", { token: started.token, body: { message: "慢慢写" } });
      expect(send.status).toBe(202);
      const sessionId = send.json.sessionId as string;
      await sleep(100);
      const stopped = await api(started.url, "/api/chat/stop", { token: started.token, body: { sessionId } });
      expect(stopped.status).toBe(200);
      expect(stopped.json).toEqual({ stopped: true });
      const end = await waitForEvent(started.host, sessionId, (event) => event.type === "turn/end", 6_000);
      expect((end.data as any).status).toBe("aborted");
      const again = await api(started.url, "/api/chat/stop", { token: started.token, body: { sessionId } });
      expect(again.json.stopped).toBe(false);
    } finally {
      await stopHost(started);
    }
  });
});

describe("mobile-host 审批链路（A6）", () => {
  it("WS 下发审批卡；重连重发同一 requestId；mobile voter 允许后工具真执行", async () => {
    const executed: string[] = [];
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "tool_call", toolCall: { id: "t1", name: "demo_write", args: { path: "a.txt" } } }]);
    llm.addScript([{ kind: "text", text: "写完了" }, { kind: "done" }]);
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
      expect(approval.request).toMatchObject({ toolName: "demo_write", kind: expect.any(String) });
      expect(executed).toEqual([]);

      // 重连：未决审批必须重新下发同一张卡（前端按 requestId 去重，结算只能成功一次）
      const secondWs = await wsConnect(wsUrl(started.url, "/ws", { token: started.token }));
      sockets.push(secondWs);
      await secondWs.next("hello");
      const replay = await secondWs.next("approval/request");
      expect(replay.request.requestId).toBe(requestId);

      const respond = await api(started.url, "/api/approvals/respond", {
        token: started.token,
        body: { requestId, choice: "allow-once" },
      });
      expect(respond.status).toBe(200);
      expect(respond.json).toMatchObject({ ok: true, resolved: true, requestId });

      const resolvedFrame = await ws.next("approval/resolved");
      expect(resolvedFrame.requestId).toBe(requestId);

      const end = await waitForEvent(started.host, sessionId, (event) => event.type === "turn/end");
      expect((end.data as any)).toMatchObject({ status: "done", finalText: "写完了" });
      expect(executed).toEqual(["a.txt"]);

      const events = await api(started.url, "/api/events?sessionId=" + sessionId, { token: started.token });
      const toolResult = (events.json.events as any[]).find((event) => event.type === "tool/result");
      expect(toolResult.data).toMatchObject({ toolCallId: "t1", toolName: "demo_write" });
      expect(toolResult.data.result.ok).toBe(true);

      const view = await api(started.url, "/api/view?sessionId=" + sessionId, { token: started.token });
      expect(view.json.view).toMatchObject({ status: "done", finalText: "写完了" });
    } finally {
      for (const socket of sockets) socket.close();
      await stopHost(started);
    }
  });

  it("无人应答：超时按拒绝结算，工具不执行，回合仍正常收束", async () => {
    const executed: string[] = [];
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "tool_call", toolCall: { id: "t1", name: "demo_write", args: { path: "b.txt" } } }]);
    llm.addScript([{ kind: "text", text: "被拒绝后完成" }, { kind: "done" }]);
    const started = await startHost({
      llm,
      tools: [writeTool(executed) as any],
      permTimeoutMs: 150,
    });
    try {
      const send = await api(started.url, "/api/chat/send", { token: started.token, body: { message: "写文件" } });
      expect(send.status).toBe(202);
      const sessionId = send.json.sessionId as string;

      const end = await waitForEvent(started.host, sessionId, (event) => event.type === "turn/end", 10_000);
      expect((end.data as any).status).toBe("done");
      expect((end.data as any).finalText).toBe("被拒绝后完成");
      expect(executed).toEqual([]);

      const events = await api(started.url, "/api/events?sessionId=" + sessionId, { token: started.token });
      const toolResult = (events.json.events as any[]).find((event) => event.type === "tool/result");
      expect(toolResult.data.result.ok).toBe(false);

      // 未知 requestId 结算不报错、也不产生副作用
      const unknown = await api(started.url, "/api/approvals/respond", {
        token: started.token,
        body: { requestId: "no-such-request", choice: "allow-once" },
      });
      expect(unknown.status).toBe(200);
      expect(unknown.json.resolved).toBe(false);
    } finally {
      await stopHost(started);
    }
  });
});
