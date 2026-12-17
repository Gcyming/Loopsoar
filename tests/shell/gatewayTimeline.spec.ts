/**
 * 桌面端把「这一路发生了什么」交给网关：消息 + 工具事件合成一条时间线。
 *
 * 两个来源必须合起来看：消息在 SessionStore（user/assistant 成对），
 * 工具调用只在运行日志里（tool/call + tool/result）。缺一个就答不上"它到底做了些什么"。
 */
import { describe, expect, it } from "vitest";
import { createShellGatewayHost } from "../../packages/shell/src/main/gatewayHost.ts";

function hostWith(over: {
  messages?: { role: "user" | "assistant"; text: string; ts: number }[];
  events?: unknown[];
  pending?: unknown[];
  asks?: { requestId: string; question: string; options: { value: string; label: string }[]; allowFreeText: boolean; multiSelect: boolean; expiresAt: number }[];
  sessionExists?: boolean;
}) {
  const exists = over.sessionExists !== false;
  return createShellGatewayHost({
    version: "t",
    dataDir: process.cwd(),
    allowedRoots: () => [],
    sessions: {
      list: () => [],
      get: (id: string) => (exists ? { sessionId: id, updatedAt: 1, messages: over.messages ?? [] } : null),
    },
    kernel: { view: () => null },
    chat: {
      stream: async () => ({ ok: true }),
      pendingPermissions: () => over.pending ?? [],
      resolvePermission: (id: string, choice: string) => id === "p1" && choice === "deny",
    },
    runLog: { read: () => ({ events: over.events ?? [] }) },
    asks: { list: () => over.asks ?? [], respond: (input: { requestId: string }) => input.requestId === "a1" },
  });
}

describe("timeline：消息与工具合流", () => {
  it("按时间排序，工具结果回填状态与内容", async () => {
    const host = hostWith({
      messages: [
        { role: "user", text: "读一下文件", ts: 10 },
        { role: "assistant", text: "好的", ts: 30 },
      ],
      events: [
        { type: "tool/call", ts: 20, data: { toolCallId: "t1", toolName: "file_read", args: { path: "a.md" } } },
        { type: "tool/result", ts: 25, data: { toolCallId: "t1", result: { ok: true, content: "# 标题" } } },
      ],
    });
    const timeline = await host.timeline("s1");
    expect(timeline?.items.map((item) => (item.kind === "message" ? item.text : item.name))).toEqual(["读一下文件", "file_read", "好的"]);
    const tool = timeline?.items[1];
    expect(tool).toMatchObject({ kind: "tool", status: "ok", content: "# 标题" });
    expect((tool as { endedAt?: number }).endedAt).toBe(25);
  });

  it("失败的工具留 error，未完成的仍是 running", async () => {
    const host = hostWith({
      messages: [],
      events: [
        { type: "tool/call", ts: 1, data: { toolCallId: "ok1", toolName: "a" } },
        { type: "tool/result", ts: 2, data: { toolCallId: "ok1", result: { ok: false, error: "权限不足" } } },
        { type: "tool/call", ts: 3, data: { toolCallId: "run1", toolName: "b" } },
      ],
    });
    const items = (await host.timeline("s1"))?.items ?? [];
    expect(items[0]).toMatchObject({ name: "a", status: "failed", error: "权限不足" });
    expect(items[1]).toMatchObject({ name: "b", status: "running" });
  });

  it("长参数被截断（列表里只要看得懂）", async () => {
    const host = hostWith({
      messages: [],
      events: [{ type: "tool/call", ts: 1, data: { toolCallId: "t", toolName: "x", args: { blob: "y".repeat(2000) } } }],
    });
    const args = ((await host.timeline("s1"))?.items[0] as { args: string }).args;
    expect(args.length).toBeLessThanOrEqual(401);
    expect(args.endsWith("…")).toBe(true);
  });

  it("会话不存在 → null（网关据此回 404，不伪造空时间线）", async () => {
    const host = hostWith({ sessionExists: false });
    expect(await host.timeline("nope")).toBeNull();
  });
});

describe("approvals / asks：桌面与远程同一份", () => {
  it("确认项映射 requestId（兼容 eventId 命名）", async () => {
    const host = hostWith({
      pending: [
        { requestId: "p1", toolName: "file_write", target: "a.txt", reason: "写入" },
        { eventId: "p2", toolName: "terminal_run" },
        { toolName: "缺 id" },
      ],
    });
    const list = await host.approvals();
    expect(list.map((a) => a.requestId)).toEqual(["p1", "p2"]);
    expect(list[0]).toMatchObject({ toolName: "file_write", target: "a.txt" });
  });

  it("回答透传给桌面那条结算链路（不另开旁路）", async () => {
    const host = hostWith({});
    expect(await host.respondApproval({ requestId: "p1", choice: "deny" })).toBe(true);
    expect(await host.respondApproval({ requestId: "p1", choice: "allow-once" })).toBe(false);
  });

  it("询问清单与回答同样透传", async () => {
    const host = hostWith({
      asks: [{ requestId: "a1", question: "选哪个？", options: [{ value: "x", label: "X" }], allowFreeText: true, multiSelect: false, expiresAt: 5 }],
    });
    expect((await host.asks())[0]).toMatchObject({ requestId: "a1", question: "选哪个？" });
    expect(await host.respondAsk({ requestId: "a1", answer: "X" })).toBe(true);
    expect(await host.respondAsk({ requestId: "a2" })).toBe(false);
  });
});
