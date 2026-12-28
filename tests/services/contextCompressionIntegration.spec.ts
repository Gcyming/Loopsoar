/**
 * ChatService ↔ 上下文压缩集成：工具 schema/开销预算、上一轮真实 input 触发、
 * loop 内压缩后实测清零与消费后不串轮。
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { MockLlmClient } from "../../packages/core/src/llm/index.ts";
import { LOOP_SUMMARY_MARKER } from "../../packages/core/src/contextCompress.ts";
import { ChatService, type ChatLoopRunner } from "../../packages/services/src/chat.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { SandboxManager } from "../../packages/core/src/sandbox.ts";
import { createNodePlatform } from "../../packages/core/src/platform/node.ts";

function makeHistory(): { role: "user" | "assistant"; content: string; ts: number }[] {
  return Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
    content: `第${i}轮历史-` + "内容".repeat(30),
    ts: 1_000 + i,
  }));
}

function makeService(
  onLoop: (input: Parameters<ChatLoopRunner>[0], turn: number) => void,
  history = makeHistory(),
): { service: ChatService; captured: Parameters<ChatLoopRunner>[0][] } {
  const registry = new ToolRegistry();
  registry.register({
    name: "echo_test",
    description: "用于验证工具 schema token 预算的测试工具",
    permissions: { read: true },
    schema: z.object({ text: z.string().describe("要回显的文字") }),
    execute: async () => ({ ok: true, content: "ok" }),
  });
  const captured: Parameters<ChatLoopRunner>[0][] = [];
  const service = new ChatService({
    llm: new MockLlmClient(),
    platform: createNodePlatform(),
    registry,
    sandbox: new SandboxManager(),
    getHistory: () => history,
    getContextWindow: () => 128_000,
    getContextCompressRatio: () => 0.75,
    runLoop: async (input) => {
      const turn = captured.length;
      captured.push(input);
      onLoop(input, turn);
      return {
        status: "done",
        reason: "ok",
        finalText: "完成",
        usage: { rounds: 1, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
      };
    },
  });
  return { service, captured };
}

function progressOf(result: Awaited<ReturnType<ChatService["stream"]>>): Record<string, unknown>[] {
  return result.chunks
    .flatMap((batch) => batch.chunks)
    .filter((chunk) => chunk.meta?.type === "progress")
    .flatMap((chunk) => {
      try {
        return [JSON.parse(String(chunk.content)) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
}

function emitMeasured(input: Parameters<ChatLoopRunner>[0], used: number, seq: number): void {
  input.sink({
    seq,
    type: "progress",
    data: { context: { source: "measured", used, windowTokens: 128_000, ratio: used / 128_000 } },
    ts: 0,
  });
}

function emitCompactionEnd(input: Parameters<ChatLoopRunner>[0], seq: number): void {
  input.sink({
    seq,
    type: "progress",
    data: { compactionPhase: "end", compressed: true, dropped: 4, beforeTokens: 120_000, afterTokens: 30_000 },
    ts: 0,
  });
}

describe("ChatService 上下文压缩集成", () => {
  it("上一轮实测 + 工具 schema/开销 → 下一轮按 measured 触发，且摘要进入发给 loop 的消息", async () => {
    const { service, captured } = makeService((input, turn) => {
      if (turn === 0) emitMeasured(input, 120_000, 1);
    });

    const first = await service.stream({ message: "第一轮", sessionId: "ctx-integration" });
    expect(first.status).toBe("done");
    expect(progressOf(first).some((e) => e.compactionPhase === "start")).toBe(false);

    const second = await service.stream({ message: "第二轮", sessionId: "ctx-integration" });
    const events = progressOf(second);
    const start = events.find((e) => e.compactionPhase === "start");
    const end = events.find((e) => e.compactionPhase === "end");
    expect(start).toBeDefined();
    expect(end).toBeDefined();
    expect(start!.triggerSource).toBe("measured");
    expect(start!.measuredInputTokens).toBe(120_000);
    expect(start!.beforeTokens).toBe(120_000);
    expect(start!.windowTokens).toBe(128_000);
    expect(start!.toolsTokens as number).toBeGreaterThan(0);
    expect(start!.overheadTokens as number).toBeGreaterThan(0);
    expect(end!.compressed).toBe(true);
    expect(end!.beforeTokens).toBe(120_000);
    expect(end!.afterTokens as number).toBeLessThan(120_000);

    // 发给 loop 的消息确实少了历史、且带唯一压缩纪要 system 消息。
    const messages = captured[1]!.messages ?? [];
    expect(messages.some((m) => m.role === "system" && typeof m.content === "string" && m.content.startsWith(LOOP_SUMMARY_MARKER))).toBe(true);
    expect(messages.length).toBeLessThan(1 + 20 + 1);

    // 实测值读出即消费：第三轮没有新的 measured，不应再压缩。
    const third = await service.stream({ message: "第三轮", sessionId: "ctx-integration" });
    expect(progressOf(third).some((e) => e.compactionPhase === "start")).toBe(false);
  });

  it("loop 内压缩 end 清零旧 measured；其后的 measured 才留给下一轮", async () => {
    const { service, captured } = makeService((input, turn) => {
      if (turn === 0) {
        emitMeasured(input, 130_000, 1);
        emitCompactionEnd(input, 2);
      } else if (turn === 1) {
        emitMeasured(input, 130_000, 3);
        emitCompactionEnd(input, 4);
        emitMeasured(input, 100_000, 5);
      }
    });

    const first = await service.stream({ message: "一", sessionId: "ctx-reset" });
    expect(first.status).toBe("done");
    expect(progressOf(first).some((e) => e.compactionPhase === "start")).toBe(false);
    // 第一次 loop：130000 后紧跟压缩 end，清零且无后续 measured → 下一轮不触发。
    const second = await service.stream({ message: "二", sessionId: "ctx-reset" });
    expect(progressOf(second).some((e) => e.compactionPhase === "start")).toBe(false);
    // 第二次 loop：压缩 end 后又有 100000 → 留到第三轮，且用新值而不是 130000。
    const third = await service.stream({ message: "三", sessionId: "ctx-reset" });
    const start = progressOf(third).find((e) => e.compactionPhase === "start");
    expect(start).toBeDefined();
    expect(start!.triggerSource).toBe("measured");
    expect(start!.measuredInputTokens).toBe(100_000);
    expect(start!.beforeTokens).toBe(100_000);
    expect(captured).toHaveLength(3);
    expect(captured[2]!.messages?.some((m) => m.role === "system" && typeof m.content === "string" && m.content.startsWith(LOOP_SUMMARY_MARKER))).toBe(true);
  });
});
