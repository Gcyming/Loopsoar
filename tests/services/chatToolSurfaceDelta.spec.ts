/**
 * 工具面变化进入对话本身（跨两轮真实 ChatService 验证）。
 *
 * 为什么要用两轮：单轮看不出「上一轮广播了什么」。这里第一轮用默认工具面，
 * 第二轮通过 getToolAllowlist 收窄（模拟用户在会话里关掉浏览器控制/器魂关门），
 * 断言模型**真的收到**一条"哪些工具没了"的提示，且提示排在用户消息之前。
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { LlmChunk, LlmClient, LlmRequest } from "../../packages/core/src/llm/index.ts";
import { ChatService } from "../../packages/services/src/chat.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { SandboxManager } from "../../packages/core/src/sandbox.ts";
import { createNodePlatform } from "../../packages/core/src/platform/node.ts";

class RecordingLlm implements LlmClient {
  requests: LlmRequest[] = [];
  async *invoke(req: LlmRequest): AsyncIterable<LlmChunk> {
    this.requests.push(req);
    yield { kind: "text", text: "ok" };
    yield { kind: "done" };
  }
}

function registryWith(names: string[]) {
  const registry = new ToolRegistry();
  for (const name of names) {
    registry.register({
      name,
      description: name,
      permissions: { read: true },
      schema: z.object({}),
      execute: async () => ({ ok: true, content: name }),
    });
  }
  return registry;
}

function texts(req: LlmRequest): string[] {
  return req.messages.map((m) => (typeof m.content === "string" ? m.content : ""));
}

describe("ChatService · 工具面变化", () => {
  it("第二轮工具面收窄时，模型收到「已不可用」提示且排在用户消息之前", async () => {
    const llm = new RecordingLlm();
    let allow: string[] | undefined;
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: registryWith(["file_read", "terminal_run"]),
      sandbox: new SandboxManager(),
      agent: { name: "T", role: "测试" },
      soulEnabled: () => false,
      getToolAllowlist: () => allow,
    });

    await service.stream({ message: "第一轮", sessionId: "s1" });
    allow = ["file_read"];
    await service.stream({ message: "第二轮", sessionId: "s1" });

    const second = llm.requests[1]!;
    const body = texts(second);
    const noteAt = body.findIndex((text) => text.includes("工具面变化"));
    expect(noteAt).toBeGreaterThan(0);
    expect(body[noteAt]).toContain("terminal_run");
    // 提示必须在最后一条用户消息之前（先读环境再读指令）
    expect(noteAt).toBe(body.length - 2);
    expect(body[body.length - 1]).toContain("第二轮");
  });

  it("工具面没变时不注入任何提示（不污染上下文、不破坏前缀缓存）", async () => {
    const llm = new RecordingLlm();
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: registryWith(["file_read"]),
      sandbox: new SandboxManager(),
      agent: { name: "T", role: "测试" },
      soulEnabled: () => false,
    });
    await service.stream({ message: "一", sessionId: "s2" });
    await service.stream({ message: "二", sessionId: "s2" });
    expect(texts(llm.requests[1]!).some((text) => text.includes("工具面变化"))).toBe(false);
    // 首轮也不该有（没有"上一轮"可比）
    expect(texts(llm.requests[0]!).some((text) => text.includes("工具面变化"))).toBe(false);
  });

  it("不同会话各自记自己的工具面（会话隔离）", async () => {
    const llm = new RecordingLlm();
    const allowBySession: Record<string, string[] | undefined> = { a: ["file_read"], b: ["file_read", "terminal_run"] };
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: registryWith(["file_read", "terminal_run"]),
      sandbox: new SandboxManager(),
      agent: { name: "T", role: "测试" },
      soulEnabled: () => false,
      getToolAllowlist: (_mode, sessionId) => allowBySession[sessionId ?? ""],
    });
    await service.stream({ message: "a1", sessionId: "a" });
    await service.stream({ message: "b1", sessionId: "b" });
    // 两个新会话都不该看到"工具面变化"（各自的第一次）
    expect(texts(llm.requests[1]!).some((text) => text.includes("工具面变化"))).toBe(false);
  });
});
