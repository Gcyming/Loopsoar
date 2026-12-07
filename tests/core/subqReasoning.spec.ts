/**
 * SubQ 的能力推断与思考字段。
 *
 * 用户实测：`subq-savant-1.4-free` 一直没有思考内容，别的模型有。
 * 查官方文档（docs.subq.ai）确认两件事：
 *   1. Savant **永远先思考再回答**，档位只有 low / high / max，且不能关闭；
 *   2. 思考走的是 `choices[].delta.reasoning`（不是 DeepSeek 系的 reasoning_content）。
 *
 * 我们此前只认 `reasoning_content`，于是这类模型的思考在界面上完全消失。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { inferModelCapabilities } from "../../packages/core/src/modelCapabilities.ts";
import { createOpenAiClient } from "../../packages/core/src/llm/openai.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

describe("SubQ 能力推断", () => {
  it("Savant 认得是思考模型，档位只有 low/high/max", () => {
    const caps = inferModelCapabilities("subq-savant-1.4-free");
    expect(caps.thinking).toBe(true);
    expect(caps.thinkingEfforts).toEqual(["low", "high", "max"]);
    expect(caps.contextWindow).toBe(4_000_000);
  });

  it("别名 subq-savant-latest 同样命中", () => {
    expect(inferModelCapabilities("subq-savant-latest").thinking).toBe(true);
  });

  it("不认识的 subq 模型不瞎猜", () => {
    const caps = inferModelCapabilities("subq-unknown-9");
    expect(caps.thinking).toBeUndefined();
  });
});

describe("思考字段的两种约定", () => {
  function mockStream(chunks: string[]): void {
    globalThis.fetch = (async () => {
      const stream = new ReadableStream({
        start(controller) {
          for (const line of chunks) controller.enqueue(new TextEncoder().encode(line));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
  }

  it("SubQ 的 delta.reasoning 被识别为思考", async () => {
    mockStream([
      'data: {"choices":[{"delta":{"reasoning":"先想一下"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"答案"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    const client = createOpenAiClient({ baseUrl: "http://mock/v1", apiKey: "k", model: "m", maxRetries: 0 });
    const kinds: string[] = [];
    for await (const chunk of client.invoke({ messages: [{ role: "user", content: "hi" }] })) {
      if (chunk.kind === "reasoning" || chunk.kind === "text") kinds.push(chunk.kind + ":" + String(chunk.text));
    }
    expect(kinds).toEqual(["reasoning:先想一下", "text:答案"]);
  });

  it("DeepSeek 的 delta.reasoning_content 仍然有效", async () => {
    mockStream([
      'data: {"choices":[{"delta":{"reasoning_content":"思考"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"正文"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    const client = createOpenAiClient({ baseUrl: "http://mock/v1", apiKey: "k", model: "m", maxRetries: 0 });
    const kinds: string[] = [];
    for await (const chunk of client.invoke({ messages: [{ role: "user", content: "hi" }] })) {
      if (chunk.kind === "reasoning" || chunk.kind === "text") kinds.push(chunk.kind + ":" + String(chunk.text));
    }
    expect(kinds).toEqual(["reasoning:思考", "text:正文"]);
  });

  it("非流式响应的 message.reasoning 同样识别", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: "答案", reasoning: "非流式思考" }, finish_reason: "stop" }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    const client = createOpenAiClient({ baseUrl: "http://mock/v1", apiKey: "k", model: "m", maxRetries: 0 });
    const kinds: string[] = [];
    for await (const chunk of client.invoke({ messages: [{ role: "user", content: "hi" }] })) {
      if (chunk.kind === "reasoning" || chunk.kind === "text") kinds.push(chunk.kind + ":" + String(chunk.text));
    }
    expect(kinds).toContain("reasoning:非流式思考");
  });
});
