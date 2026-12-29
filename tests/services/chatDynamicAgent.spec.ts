/**
 * 内置 ChatService 的智能体身份必须按“本轮开始时”的当前执行者读取。
 * 启动时保存快照会让切回 Loopsoar 的回复仍自称外部 CLI。
 */
import { describe, expect, it } from "vitest";
import { ChatService } from "../../packages/services/src/chat.ts";
import { SandboxManager } from "../../packages/core/src/sandbox.ts";
import { createNodePlatform } from "../../packages/core/src/platform/node.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import type { LlmClient, LlmRequest } from "../../packages/core/src/llm/index.ts";

describe("ChatService 动态智能体身份", () => {
  it("同一实例在切回 Loopsoar 后不再沿用启动时的外部智能体身份", async () => {
    let seen: LlmRequest | null = null;
    const llm: LlmClient = {
      async *invoke(request) {
        seen = request;
        yield { kind: "text", text: "完成" };
        yield { kind: "done" };
      },
    };
    let current = {
      name: "Hermes Agent",
      role: "由 Hermes Agent 执行任务（外部 CLI 连接）",
    };
    const service = new ChatService({
      llm,
      platform: createNodePlatform(),
      registry: new ToolRegistry(),
      sandbox: new SandboxManager(),
      agent: () => current,
    });

    current = {
      name: "Loopsoar",
      role: "浏览器优先的本地 AI Agent",
    };
    const result = await service.stream({ message: "你好", sessionId: "dynamic-agent" });

    expect(result.status).toBe("done");
    const system = seen?.messages.find((message) => message.role === "system");
    expect(String(system?.content)).toContain("Loopsoar");
    expect(String(system?.content)).not.toContain("Hermes Agent");
  });
});
