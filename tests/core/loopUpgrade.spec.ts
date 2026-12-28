/**
 * loop 核心升级回归：
 *   · 参数键顺序无关的防循环
 *   · 工具调用 ID 规范化（空/重复 id 不串卡片、配对不断）
 *   · 空工具名拒绝且不执行
 *   · 安全只读结果复用 + 写操作后失效
 *   · 上下文压力感知的本轮结果收紧
 *   · 执行前预算闸（token/墙钟越线时工具未执行）
 *   · 核验 await 期间到达的 steer 不丢
 */
import { describe, expect, it } from "vitest";
import { runToolLoop, type ToolExecutor } from "../../packages/core/src/tool_loop.ts";
import { SteerBus } from "../../packages/core/src/steerBus.ts";
import type { LlmChunk, LlmClient, LlmRequest } from "../../packages/core/src/llm/index.ts";
import type { LoopEvent } from "../../packages/core/src/events.ts";

function baseOpts(llm: LlmClient, extra: Record<string, unknown> = {}) {
  return {
    llm,
    tools: () => [
      { name: "file_read", description: "read", parameters: { type: "object" } },
      { name: "file_write", description: "write", parameters: { type: "object" } },
      { name: "web_fetch", description: "fetch", parameters: { type: "object" } },
    ],
    limits: { maxRounds: 12, maxToolCalls: 20, maxTotalTokens: 1_000_000, maxWallClockMs: 60_000 },
    budget: { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
    steers: new SteerBus(),
    heartbeatMs: 10_000,
    ...extra,
  };
}

type Step = (req: LlmRequest) => LlmChunk[] | AsyncIterable<LlmChunk>;

function scripted(steps: Step[]): { client: LlmClient; requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  let index = 0;
  const client = {
    async *invoke(req: LlmRequest) {
      requests.push(req);
      const step = steps[Math.min(index++, steps.length - 1)]!;
      const result = step(req);
      if (Array.isArray(result)) {
        for (const chunk of result) yield chunk;
        return;
      }
      for await (const chunk of result) yield chunk;
    },
  } as LlmClient;
  return { client, requests };
}

const textChunks = (text: string): LlmChunk[] => [
  { kind: "text", text },
  { kind: "done" },
];

const toolChunks = (call: { id: string; name: string; args: unknown }): LlmChunk[] => [
  { kind: "tool_call", toolCall: call } as LlmChunk,
  { kind: "done" },
];

describe("loop 核心升级", () => {
  it("参数键顺序不同仍判定为重复调用并触发防循环停止", async () => {
    const { client } = scripted([
      () => toolChunks({ id: "c", name: "file_read", args: { a: 1, b: 2 } }),
      () => toolChunks({ id: "c", name: "file_read", args: { b: 2, a: 1 } }),
      () => toolChunks({ id: "c", name: "file_read", args: { a: 1, b: 2 } }),
      () => textChunks("不应到达"),
    ]);
    let invocations = 0;
    const outcome = await runToolLoop({
      ...baseOpts(client),
      repeatToolWarnAt: 2,
      repeatToolStopAt: 3,
      executeTool: {
        invoke: async () => {
          invocations += 1;
          return { ok: true, content: "same" };
        },
      },
      sink: () => {},
    });
    expect(outcome.status).toBe("no-progress");
    expect(outcome.reason).toContain("3 次");
    // 第 3 次达到停止阈值时在 preflight 就被拒绝，不能先执行写操作再报 no-progress。
    expect(invocations).toBe(2);
  });

  it("空/重复工具调用 ID 规范化为唯一值，assistant.tool_calls 与 tool 消息配对一致", async () => {
    const { client, requests } = scripted([
      () => [
        { kind: "tool_call", toolCall: { id: "dup", name: "file_read", args: { path: "a" } } } as LlmChunk,
        { kind: "tool_call", toolCall: { id: "dup", name: "file_read", args: { path: "b" } } } as LlmChunk,
        { kind: "tool_call", toolCall: { id: "", name: "web_fetch", args: { url: "https://example.com" } } } as LlmChunk,
        { kind: "done" } as LlmChunk,
      ],
      () => textChunks("完成"),
    ]);
    const executedIds: string[] = [];
    const events: LoopEvent[] = [];
    const outcome = await runToolLoop({
      ...baseOpts(client),
      executeTool: {
        invoke: async (call) => {
          executedIds.push(call.id);
          return { ok: true, content: call.name };
        },
      },
      sink: (event) => events.push(event),
    });
    expect(outcome.status).toBe("done");
    expect(executedIds).toHaveLength(3);
    expect(new Set(executedIds).size).toBe(3);

    const req2 = requests[1]!;
    const assistant = req2.messages.find((m) => m.role === "assistant" && m.tool_calls?.length)!;
    const toolMessages = req2.messages.filter((m) => m.role === "tool");
    expect(toolMessages).toHaveLength(3);
    expect(toolMessages.map((m) => m.tool_call_id)).toEqual(assistant.tool_calls!.map((c) => c.id));
    const startIds = events
      .filter((e) => e.type === "tool_start")
      .map((e) => (e.data as { toolCallId: string }).toolCallId);
    expect(new Set(startIds)).toEqual(new Set(assistant.tool_calls!.map((c) => c.id)));
    expect(startIds.every((id) => id.trim().length > 0)).toBe(true);
    const resultIds = events
      .filter((e) => e.type === "tool")
      .map((e) => (e.data as { toolCallId: string }).toolCallId);
    expect(new Set(resultIds)).toEqual(new Set(assistant.tool_calls!.map((c) => c.id)));
  });

  it("空工具名不执行，以 invalid-tool-name 收尾在工具结果里", async () => {
    const { client, requests } = scripted([
      () => toolChunks({ id: "x", name: "   ", args: {} }),
      () => textChunks("完成"),
    ]);
    let executed = 0;
    const events: LoopEvent[] = [];
    const outcome = await runToolLoop({
      ...baseOpts(client),
      executeTool: {
        invoke: async () => {
          executed += 1;
          return { ok: true, content: "不应执行" };
        },
      },
      sink: (event) => events.push(event),
    });
    expect(outcome.status).toBe("done");
    expect(executed).toBe(0);
    const toolEvent = events.find((e) => e.type === "tool")!;
    expect((toolEvent.data as { result: { ok: boolean; error?: string } }).result).toMatchObject({
      ok: false,
      error: "invalid-tool-name",
    });
    const toolMessage = requests[1]!.messages.find((m) => m.role === "tool")!;
    expect(toolMessage.content).toContain("工具名为空");
  });

  it("安全只读结果同 run 复用；执行写工具后缓存失效并重新读取", async () => {
    const read = () => toolChunks({ id: "r", name: "file_read", args: { path: "a.txt" } });
    const { client } = scripted([
      read,
      read,
      () => toolChunks({ id: "w", name: "file_write", args: { path: "a.txt" } }),
      read,
      () => textChunks("完成"),
    ]);
    const calls: Record<string, number> = {};
    const events: LoopEvent[] = [];
    const executeTool: ToolExecutor = {
      invoke: async (call) => {
        calls[call.name] = (calls[call.name] ?? 0) + 1;
        return { ok: true, content: `${call.name} result #${calls[call.name]}` };
      },
    };
    const outcome = await runToolLoop({
      ...baseOpts(client),
      toolConcurrency: (call) => call.name === "file_read",
      executeTool,
      sink: (event) => events.push(event),
    });
    expect(outcome.status).toBe("done");
    expect(calls).toEqual({ file_read: 2, file_write: 1 });
    const toolEvents = events.filter((e) => e.type === "tool").map((e) => e.data as {
      toolName: string;
      result: { content: string };
    });
    const reads = toolEvents.filter((e) => e.toolName === "file_read");
    expect(reads).toHaveLength(3);
    expect(reads[0]!.result.content).toContain("file_read result #1");
    expect(reads[1]!.result.content).toContain("缓存命中");
    expect(reads[1]!.result.content).toContain("file_read result #1");
    expect(reads[2]!.result.content).toContain("file_read result #2");
  });

  it("有 context 时按剩余窗口收紧本轮工具结果，并只提示一次", async () => {
    const big = "长".repeat(5_000);
    const { client, requests } = scripted([
      () => toolChunks({ id: "big", name: "file_read", args: { path: "big.txt" } }),
      () => textChunks("完成"),
    ]);
    const events: LoopEvent[] = [];
    const outcome = await runToolLoop({
      ...baseOpts(client),
      context: { windowTokens: 2_000, triggerRatio: 0.75, targetRatio: 0.55 },
      executeTool: { invoke: async () => ({ ok: true, content: big }) },
      sink: (event) => events.push(event),
    });
    expect(outcome.status).toBe("done");
    const toolMessage = requests[1]!.messages.find((m) => m.role === "tool")!;
    expect(toolMessage.content.length).toBeLessThan(2_000);
    expect(toolMessage.content).toContain("此处省略");
    const warns = events.filter(
      (e) => e.type === "progress" && (e.data as { toolBudgetTightened?: boolean }).toolBudgetTightened === true,
    );
    expect(warns).toHaveLength(1);
  });

  it("未提供 context 时保持固定 20k 上限（5000 字不截断）", async () => {
    const text = "字".repeat(5_000);
    const { client, requests } = scripted([
      () => toolChunks({ id: "big", name: "file_read", args: {} }),
      () => textChunks("完成"),
    ]);
    const outcome = await runToolLoop({
      ...baseOpts(client),
      executeTool: { invoke: async () => ({ ok: true, content: text }) },
      sink: () => {},
    });
    expect(outcome.status).toBe("done");
    const toolMessage = requests[1]!.messages.find((m) => m.role === "tool")!;
    expect(toolMessage.content).toBe(text);
  });

  it("模型流耗尽 token 预算后：本轮工具不执行并返回 budget", async () => {
    const { client } = scripted([
      () => [
        { kind: "tool_call", toolCall: { id: "c1", name: "file_read", args: { path: "x" } } } as LlmChunk,
        { kind: "usage", tokens: 1_500 } as LlmChunk,
        { kind: "done" } as LlmChunk,
      ],
      () => textChunks("不应到达"),
    ]);
    let executed = 0;
    const events: LoopEvent[] = [];
    const outcome = await runToolLoop({
      ...baseOpts(client),
      limits: { maxRounds: 6, maxToolCalls: 6, maxTotalTokens: 1_000, maxWallClockMs: 60_000 },
      executeTool: {
        invoke: async () => {
          executed += 1;
          return { ok: true, content: "不应执行" };
        },
      },
      sink: (event) => events.push(event),
    });
    expect(executed).toBe(0);
    expect(outcome.status).toBe("budget");
    expect(outcome.reason).toContain("Token 闸");
    expect(outcome.reason).toContain("未执行");
    const toolEvents = events.filter((e) => e.type === "tool").map((e) => e.data as {
      result: { ok: boolean; error?: string };
    });
    expect(toolEvents).toHaveLength(1);
    expect(toolEvents[0]!.result).toMatchObject({ ok: false, error: "budget-stop" });
  });

  it("verifyRound await 期间到达的 steer 不会在 done 边界丢失", async () => {
    const steers = new SteerBus();
    const { client, requests } = scripted([
      () => textChunks("初步完成"),
      () => textChunks("复核完成"),
    ]);
    const events: LoopEvent[] = [];
    const verifyRounds: number[] = [];
    const outcome = await runToolLoop({
      ...baseOpts(client, { steers }),
      verifyRound: async ({ round }) => {
        verifyRounds.push(round);
        if (verifyRounds.length === 1) {
          steers.push({ id: "s-race", text: "再核对一下" });
        }
        return { ok: true };
      },
      sink: (event) => events.push(event),
    });
    expect(outcome.status).toBe("done");
    expect(outcome.finalText).toContain("复核完成");
    expect(requests).toHaveLength(2);
    expect(verifyRounds).toEqual([1, 2]);
    expect(JSON.stringify(requests[1]!.messages)).toContain("再核对一下");
    expect(events.some((e) => e.type === "steer")).toBe(true);
  });
});
