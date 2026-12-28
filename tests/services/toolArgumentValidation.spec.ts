/**
 * 执行器参数校验接线回归：可修复入参先修复再执行，无法修复的入参执行前拒绝；
 * passthrough 工具不得被剥离合法扩展字段。
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { InternalToolExecutor, PermRequestBus } from "../../packages/services/src/chat.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import type { SandboxManager } from "../../packages/core/src/sandbox.ts";

const allowAllSandbox = {
  checkPermission: () => ({ action: "allow" as const, level: 0, reason: "test" }),
  approveToolForSession: () => {},
} as unknown as SandboxManager;

function makeExecutor(schema: z.ZodTypeAny, received: Record<string, unknown>[]) {
  const registry = new ToolRegistry();
  registry.register({
    name: "v_tool",
    description: "test",
    permissions: { read: true },
    schema,
    execute: async (ctx) => {
      received.push((ctx.params ?? {}) as Record<string, unknown>);
      return { ok: true, content: "ok" };
    },
  });
  return new InternalToolExecutor({
    registry,
    sandbox: allowAllSandbox,
    permBus: new PermRequestBus(50),
    agentId: "test",
    sessionId: "s1",
  });
}

describe("InternalToolExecutor 参数校验", () => {
  it("数字字符串先修复、未知字段剥离，再把修复后的参数交给工具", async () => {
    const received: Record<string, unknown>[] = [];
    const executor = makeExecutor(z.object({ path: z.string(), limit: z.number().int().min(1) }), received);
    const result = await executor.invoke({ id: "c1", name: "v_tool", args: { path: "a", limit: "3", extra: true } });
    expect(result.ok).toBe(true);
    expect(received).toEqual([{ path: "a", limit: 3 }]);
  });

  it("无法修复的参数执行前拒绝，错误码 invalid-arguments", async () => {
    const received: Record<string, unknown>[] = [];
    const executor = makeExecutor(z.object({ path: z.string(), limit: z.number().int().min(1) }), received);
    const result = await executor.invoke({ id: "c2", name: "v_tool", args: { path: "a", limit: 0 } });
    expect(result).toMatchObject({ ok: false, error: "invalid-arguments" });
    expect(result.content).toContain("$.limit");
    expect(received).toEqual([]);
  });

  it("passthrough 工具的扩展字段不会被剥离", async () => {
    const received: Record<string, unknown>[] = [];
    const executor = makeExecutor(z.object({ server: z.string().optional() }).passthrough(), received);
    const result = await executor.invoke({ id: "c3", name: "v_tool", args: { server: "s", arbitrary: 1 } });
    expect(result.ok).toBe(true);
    expect(received).toEqual([{ server: "s", arbitrary: 1 }]);
  });
});
