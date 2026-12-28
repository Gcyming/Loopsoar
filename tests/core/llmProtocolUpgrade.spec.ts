/**
 * 思考/工具协议升级回归：
 * - reasoningEffort / thinkingBudget 跨厂商归一与 clamp；
 * - OpenAI 流式多 tool_call（index 缺失/名字重复）、SSE 中断时不续接残缺工具调用、非流式兜底；
 * - Anthropic thinking 签名回灌、并行 tool_result 合并、非流式 thinking、SSE 多 tool_use/尾帧；
 * - 429/503 重试与 retry-after-ms、上游错误细分类。
 */
import { afterEach, describe, expect, it } from "vitest";
import { createOpenAiClient } from "../../packages/core/src/llm/openai.ts";
import { createAnthropicClient } from "../../packages/core/src/llm/anthropic.ts";
import {
  clampThinkingBudget,
  effortFromThinkingBudget,
  effortToThinkingBudget,
  isThinkingDisabled,
  normalizeReasoningEffort,
  openAiReasoningEffort,
} from "../../packages/core/src/llm/reasoning.ts";
import {
  classifyUpstreamErrorKind,
  isRetryableUpstreamStatus,
  parseRetryAfterMs,
  parseUpstreamError,
} from "../../packages/core/src/llm/upstreamError.ts";
import type { LlmChunk, LlmMessage } from "../../packages/core/src/llm/index.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function sseResponse(chunks: string[]): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function erroringSseResponse(chunks: string[], error: Error): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const chunk of chunks) controller.enqueue(enc.encode(chunk));
      // 先让消费者读到已入队字节，再模拟连接被对端掐断。
      setTimeout(() => controller.error(error), 10);
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function collect(iterable: AsyncIterable<LlmChunk>): Promise<LlmChunk[]> {
  const out: LlmChunk[] = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

function texts(chunks: LlmChunk[]): string {
  return chunks
    .filter((c): c is { kind: "text"; text: string } => c.kind === "text")
    .map((c) => c.text)
    .join("");
}

function reasoningTexts(chunks: LlmChunk[]): string[] {
  return chunks
    .filter((c): c is { kind: "reasoning"; text: string; signature?: string } => c.kind === "reasoning")
    .map((c) => c.text);
}

function toolCalls(chunks: LlmChunk[]): { id: string; name: string; args: unknown }[] {
  return chunks
    .filter((c): c is Extract<LlmChunk, { kind: "tool_call" }> => c.kind === "tool_call")
    .map((c) => c.toolCall);
}

function doneChunk(chunks: LlmChunk[]): Extract<LlmChunk, { kind: "done" }> | undefined {
  return chunks.filter((c): c is Extract<LlmChunk, { kind: "done" }> => c.kind === "done").pop();
}

describe("reasoningEffort / thinkingBudget 跨厂商映射", () => {
  it("别名归一化与关闭语义", () => {
    expect(normalizeReasoningEffort(" Extra_High ")).toBe("xhigh");
    expect(normalizeReasoningEffort("extra high")).toBe("xhigh");
    expect(normalizeReasoningEffort("MAX")).toBe("max");
    expect(normalizeReasoningEffort("off")).toBe("none");
    expect(isThinkingDisabled("none")).toBe(true);
    expect(isThinkingDisabled("disabled")).toBe(true);
    expect(isThinkingDisabled("low")).toBe(false);
  });

  it("effort → budget 与 budget → effort 桶", () => {
    expect(effortToThinkingBudget("minimal")).toBe(1024);
    expect(effortToThinkingBudget("low")).toBe(2048);
    expect(effortToThinkingBudget("medium")).toBe(4096);
    expect(effortToThinkingBudget("high")).toBe(8192);
    expect(effortToThinkingBudget("xhigh")).toBe(16384);
    expect(effortToThinkingBudget("max")).toBe(24576);
    expect(effortToThinkingBudget("off")).toBe(0);
    expect(effortFromThinkingBudget(1500)).toBe("minimal");
    expect(effortFromThinkingBudget(5000)).toBe("medium");
    expect(effortFromThinkingBudget(30000)).toBe("max");
    expect(effortFromThinkingBudget(0)).toBeUndefined();
  });

  it("budget clamp：小于 1024 或 maxTokens 无法容纳 → 0（关闭 thinking）", () => {
    expect(clampThinkingBudget(8192, 5000)).toBe(3976);
    expect(clampThinkingBudget(2000, 2048)).toBe(1024);
    expect(clampThinkingBudget(2000, 2000)).toBe(0);
    expect(clampThinkingBudget(1024, 1024)).toBe(0);
    expect(clampThinkingBudget(512)).toBe(0);
    expect(clampThinkingBudget(4096)).toBe(4096);
  });

  it("OpenAI effort 优先级：显式 reasoningEffort > thinkingBudget；关闭时不下发", () => {
    expect(openAiReasoningEffort({ reasoningEffort: "high", thinkingBudget: 2000 })).toBe("high");
    expect(openAiReasoningEffort({ thinkingBudget: 6000 })).toBe("medium");
    expect(openAiReasoningEffort({ reasoningEffort: "off" })).toBeUndefined();
    expect(openAiReasoningEffort({})).toBeUndefined();
  });
});

describe("OpenAI 协议边界", () => {
  it("请求归一 reasoning_effort；非流式兜底接受对象 arguments 与数组 content", async () => {
    let captured: Record<string, unknown> | null = null;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      captured = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: [{ type: "text", text: "回复" }],
                reasoning_content: "先思考",
                tool_calls: [{ id: "c1", function: { name: "file_read", arguments: { path: "a.txt" } } }],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { total_tokens: 10, prompt_tokens: 4, completion_tokens: 6 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const client = createOpenAiClient({ baseUrl: "http://x/v1", model: "m" });
    const chunks = await collect(
      client.invoke({
        messages: [{ role: "user", content: "hi" }],
        reasoningEffort: " Extra_High ",
      }),
    );
    expect(captured?.reasoning_effort).toBe("xhigh");
    expect(reasoningTexts(chunks)).toEqual(["先思考"]);
    expect(texts(chunks)).toBe("回复");
    expect(toolCalls(chunks)).toHaveLength(1);
    expect(toolCalls(chunks)[0]).toMatchObject({ id: "c1", name: "file_read" });
    expect(toolCalls(chunks)[0].args).toEqual({ path: "a.txt" });
    expect(chunks.find((c) => c.kind === "usage")).toMatchObject({
      tokens: 10,
      inputTokens: 4,
      outputTokens: 6,
    });
    expect(doneChunk(chunks)?.finishReason).toBe("tool_calls");
  });

  it("流式多 tool_call：重复 name 幂等合并，缺失 index 的新调用分槽、后续分片续接最近槽位", async () => {
    globalThis.fetch = (async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_a","function":{"name":"file_read","arguments":"{\\"path\\":"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"file_read","arguments":"\\"a.txt\\"}"}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_b","function":{"name":"grep","arguments":"{\\"pattern\\":\\"x\\""}}]}}]}\n\n',
        'data: {"choices":[{"delta":{"tool_calls":[{"function":{"name":"grep","arguments":",\\"path\\":\\".\\"}"}}]}}]}\n\n',
        "data: [DONE]\n\n",
      ])) as typeof fetch;

    const client = createOpenAiClient({ baseUrl: "http://x/v1", model: "m" });
    const chunks = await collect(client.invoke({ messages: [] }));
    const calls = toolCalls(chunks);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ id: "call_a", name: "file_read" });
    expect(calls[0].args).toEqual({ path: "a.txt" });
    expect(calls[1]).toMatchObject({ id: "call_b", name: "grep" });
    expect(calls[1].args).toEqual({ pattern: "x", path: "." });
  });

  it("已出现工具调用 delta 后连接中断：不伪装成 interrupted 续写，直接上抛错误", async () => {
    globalThis.fetch = (async () =>
      erroringSseResponse(
        [
          'data: {"choices":[{"delta":{"content":"半句"}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","function":{"name":"file_read","arguments":"{\\"path\\":"}}]}}]}\n\n',
        ],
        new Error("terminated"),
      )) as typeof fetch;

    const client = createOpenAiClient({ baseUrl: "http://x/v1", model: "m" });
    await expect(collect(client.invoke({ messages: [] }))).rejects.toThrow(/terminated/);
  });
});

describe("Anthropic 协议边界", () => {
  it("请求体：thinking 签名块回灌、并行 tool_result 合并为单个 user 消息、图片保留、预算 clamp", async () => {
    const bodies: Record<string, unknown>[] = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return new Response(
        JSON.stringify({
          content: [{ type: "text", text: "ok" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const messages: LlmMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "hi" },
      {
        role: "assistant",
        content: "检查一下",
        reasoning: "思考原文",
        reasoningSignature: "sig-1",
        tool_calls: [
          { id: "tu1", name: "file_read", args: { path: "a" } },
          { id: "tu2", name: "file_read", args: { path: "b" } },
        ],
      },
      { role: "tool", tool_call_id: "tu1", content: "result-a" },
      {
        role: "tool",
        tool_call_id: "tu2",
        content: [
          { type: "text", text: "result-b" },
          { type: "image", mime: "image/png", base64: "QUJD" },
        ],
      },
      { role: "assistant", content: "done" },
    ];
    const client = createAnthropicClient({ baseUrl: "http://x", apiKey: "k", model: "m" });
    await collect(
      client.invoke({ messages, maxTokens: 5000, reasoningEffort: "high" }),
    );

    const body = bodies[0];
    expect(body.system).toBe("sys");
    expect(body.max_tokens).toBe(5000);
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 3976 });
    const out = body.messages as { role: string; content: Record<string, unknown>[] }[];
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
    expect(out[1].content[0]).toEqual({ type: "thinking", thinking: "思考原文", signature: "sig-1" });
    expect(out[1].content.slice(1).map((b) => b.type)).toEqual(["text", "tool_use", "tool_use"]);
    expect(out[2].content).toHaveLength(2);
    expect(out[2].content[0]).toMatchObject({
      type: "tool_result",
      tool_use_id: "tu1",
      content: "result-a",
    });
    expect(out[2].content[1]).toMatchObject({ type: "tool_result", tool_use_id: "tu2" });
    expect(out[2].content[1].content).toEqual([
      { type: "text", text: "result-b" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } },
    ]);

    // 显式 thinkingBudget 优先；关闭 effort 时不下发 thinking
    await collect(
      client.invoke({ messages: [{ role: "user", content: "x" }], maxTokens: 4096, reasoningEffort: "high", thinkingBudget: 2000 }),
    );
    expect(bodies[1].thinking).toEqual({ type: "enabled", budget_tokens: 2000 });
    await collect(
      client.invoke({ messages: [{ role: "user", content: "x" }], maxTokens: 4096, reasoningEffort: "off" }),
    );
    expect(bodies[2].thinking).toBeUndefined();
  });

  it("SSE：content_block_start 初始文本/input、多 tool_use、usage 累计不叠加、末尾无换行不丢", async () => {
    globalThis.fetch = (async () =>
      sseResponse([
        'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}\n\n',
        'data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"开场"}}\n\n',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"tu1","name":"file_read","input":{}}}\n\n',
        'data: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":\\"a\\"}"}}\n\n',
        'data: {"type":"content_block_stop","index":1}\n\n',
        'data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"tu2","name":"grep","input":{"pattern":"x"}}}\n\n',
        'data: {"type":"content_block_stop","index":2}\n\n',
        'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":20}}\n\n',
        'data: {"type":"message_stop"}',
      ])) as typeof fetch;

    const client = createAnthropicClient({ baseUrl: "http://x", apiKey: "k", model: "m" });
    const chunks = await collect(client.invoke({ messages: [] }));
    expect(texts(chunks)).toBe("开场");
    const calls = toolCalls(chunks);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ id: "tu1", name: "file_read" });
    expect(calls[0].args).toEqual({ path: "a" });
    expect(calls[1]).toMatchObject({ id: "tu2", name: "grep" });
    expect(calls[1].args).toEqual({ pattern: "x" });
    expect(chunks.find((c) => c.kind === "usage")).toMatchObject({
      tokens: 30,
      inputTokens: 10,
      outputTokens: 20,
    });
    expect(doneChunk(chunks)?.finishReason).toBe("tool_use");
  });

  it("非流式兜底解析 thinking block 与签名", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          content: [
            { type: "thinking", thinking: "推理", signature: "sig-x" },
            { type: "text", text: "回答" },
            { type: "tool_use", id: "tu1", name: "grep", input: { pattern: "x" } },
          ],
          usage: { input_tokens: 7, output_tokens: 5 },
          stop_reason: "tool_use",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;

    const client = createAnthropicClient({ baseUrl: "http://x", apiKey: "k", model: "m" });
    const chunks = await collect(client.invoke({ messages: [] }));
    expect(reasoningTexts(chunks)).toEqual(["推理", ""]);
    const sig = chunks.find((c) => c.kind === "reasoning" && c.signature);
    expect(sig).toMatchObject({ kind: "reasoning", signature: "sig-x" });
    expect(texts(chunks)).toBe("回答");
    expect(toolCalls(chunks)[0]).toMatchObject({ id: "tu1", name: "grep" });
    expect(chunks.find((c) => c.kind === "usage")).toMatchObject({ tokens: 12, inputTokens: 7, outputTokens: 5 });
    expect(doneChunk(chunks)?.finishReason).toBe("tool_use");
  });

  it("流式不透明推理被粘性过滤，但签名仍保留供回放", async () => {
    const opaque = "rt1.0." + "A".repeat(160);
    globalThis.fetch = (async () =>
      sseResponse([
        'data: {"type":"message_start","message":{"usage":{"input_tokens":5}}}\n\n',
        `data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":${JSON.stringify(opaque)}}}\n\n`,
        `data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":${JSON.stringify("B".repeat(80))}}}\n\n`,
        'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig-opaque"}}\n\n',
        'data: {"type":"content_block_stop","index":0}\n\n',
        'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":"正常回答"}}\n\n',
        'data: {"type":"message_stop"}',
      ])) as typeof fetch;

    const client = createAnthropicClient({ baseUrl: "http://x", apiKey: "k", model: "m" });
    const chunks = await collect(client.invoke({ messages: [] }));
    expect(reasoningTexts(chunks)).toEqual([""]);
    expect(chunks.find((c) => c.kind === "reasoning" && c.signature)).toMatchObject({
      kind: "reasoning",
      signature: "sig-opaque",
    });
    expect(texts(chunks)).toBe("正常回答");
  });

  it("503（retry-after-ms）与 429 小退避后重试成功", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: { message: "overloaded" } }), {
          status: 503,
          headers: { "content-type": "application/json", "retry-after-ms": "10" },
        });
      }
      if (calls === 2) {
        return new Response(JSON.stringify({ error: { message: "slow down" } }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "0.01" },
        });
      }
      return new Response(
        JSON.stringify({
          content: [{ type: "text", text: "恢复" }],
          usage: { input_tokens: 1, output_tokens: 1 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;

    const client = createAnthropicClient({ baseUrl: "http://x", apiKey: "k", model: "m", maxRetries: 2 });
    const chunks = await collect(client.invoke({ messages: [] }));
    expect(calls).toBe(3);
    expect(texts(chunks)).toBe("恢复");
  });
});

describe("上游错误解析与分类", () => {
  it("嵌套/字符串 error 体都能提取 message/type/code", () => {
    const nested = parseUpstreamError(
      429,
      JSON.stringify({ error: { type: "rate_limit_error", error: { message: "inner", code: "E_RATE" } } }),
    );
    expect(nested.type).toBe("rate_limit_error");
    expect(nested.code).toBe("E_RATE");
    expect(nested.message).toBe("inner");

    const plain = parseUpstreamError(400, JSON.stringify({ error: "plain failure" }));
    expect(plain.message).toBe("plain failure");
  });

  it("细分类覆盖 quota / billing / auth / region / model / overloaded / rate_limit / server / timeout", () => {
    expect(
      classifyUpstreamErrorKind(parseUpstreamError(429, JSON.stringify({ error: { type: "FreeUsageLimitError", message: "usage limit" } }))),
    ).toBe("quota");
    expect(
      classifyUpstreamErrorKind(parseUpstreamError(402, JSON.stringify({ error: { message: "insufficient balance" } }))),
    ).toBe("billing");
    expect(classifyUpstreamErrorKind(parseUpstreamError(401, "unauthorized"))).toBe("auth");
    expect(
      classifyUpstreamErrorKind(parseUpstreamError(403, "not available in your country")),
    ).toBe("region");
    expect(
      classifyUpstreamErrorKind(parseUpstreamError(404, JSON.stringify({ error: { message: "model_not_found" } }))),
    ).toBe("model");
    expect(classifyUpstreamErrorKind(parseUpstreamError(529, "overloaded"))).toBe("overloaded");
    expect(classifyUpstreamErrorKind(parseUpstreamError(429, "too many requests"))).toBe("rate_limit");
    expect(classifyUpstreamErrorKind(parseUpstreamError(500, "internal"))).toBe("server");
    expect(classifyUpstreamErrorKind(parseUpstreamError(408, "timeout"))).toBe("timeout");
  });

  it("retry-after-ms 与 HTTP-date 解析；可重试状态集合含 408/503/529", () => {
    const headers = (map: Record<string, string>) => ({ get: (name: string) => map[name.toLowerCase()] ?? null });
    expect(parseRetryAfterMs(headers({ "retry-after-ms": "250" }))).toBe(250);
    expect(parseRetryAfterMs(headers({ "retry-after": "1.5" }))).toBe(1500);
    expect(parseRetryAfterMs(headers({ "retry-after": "invalid" }))).toBeUndefined();
    const future = new Date(Date.now() + 60_000).toUTCString();
    const fromDate = parseRetryAfterMs(headers({ "retry-after": future }));
    expect(fromDate).toBeGreaterThan(30_000);
    expect(fromDate).toBeLessThanOrEqual(60_000);

    for (const status of [408, 429, 500, 502, 503, 504, 529]) {
      expect(isRetryableUpstreamStatus(status)).toBe(true);
    }
    expect(isRetryableUpstreamStatus(400)).toBe(false);
  });
});
