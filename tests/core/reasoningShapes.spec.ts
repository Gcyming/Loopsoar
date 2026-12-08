/**
 * 思考字段的四种上游写法都要能读出来。
 *
 * 用户实机：subq-savant-1.4 又没有思考内容了。SubQ 的字段是 `reasoning`（已支持），
 * 但同一网关 / 自建 vLLM 还会把它包成对象或数组；旧实现只认字符串，
 * 对象形态要么变成 "[object Object]" 要么被静默丢弃 —— 表现就是"这个模型不思考"。
 */
import { afterEach, describe, expect, it } from "vitest";
import { createOpenAiClient } from "../../packages/core/src/llm/openai.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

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

async function reasoningOf(chunks: string[]): Promise<string> {
  mockStream(chunks);
  const client = createOpenAiClient({ baseUrl: "http://mock/v1", apiKey: "k", model: "m", maxRetries: 0 });
  let text = "";
  for await (const chunk of client.invoke({ messages: [{ role: "user", content: "hi" }] })) {
    if (chunk.kind === "reasoning") text += chunk.text ?? "";
  }
  return text;
}

describe("思考字段形态", () => {
  it("字符串 reasoning（SubQ）", async () => {
    const text = await reasoningOf([
      'data: {"choices":[{"delta":{"reasoning":"先想"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"答案"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("先想");
  });

  it("字符串 reasoning_content（DeepSeek）", async () => {
    const text = await reasoningOf([
      'data: {"choices":[{"delta":{"reasoning_content":"思考"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("思考");
  });

  it("对象形态 { text }（部分自建网关）", async () => {
    const text = await reasoningOf([
      'data: {"choices":[{"delta":{"reasoning_content":{"text":"对象里的思考"}}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("对象里的思考");
  });

  it("数组形态 reasoning_details（vLLM / OpenRouter），跳过加密条目", async () => {
    const text = await reasoningOf([
      'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"第一段"},{"type":"reasoning.encrypted","data":"xxx"},{"type":"reasoning.text","text":"第二段"}]}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("第一段第二段");
  });

  it("流末尾无 [DONE] 时思考尾巴也不丢", async () => {
    const text = await reasoningOf([
      'data: {"choices":[{"delta":{"reasoning":"没收尾的思考"}}]}\n\n',
    ]);
    expect(text).toBe("没收尾的思考");
  });
});
