/**
 * 加密/不透明推理（`rt1.0.<base64url>`）绝不能当思考内容上屏。
 *
 * 用户实机（2026-12-13 截图）：SubQ 的 savant 系把推理加密后回流，
 * 思考区每次对话都是一整屏 base64url 乱码。真实日志里可以确认：
 *   · 每帧以 `rt1.0.` 开头，按 SSE 切碎，最短的续段只有 17 字符且不带前缀；
 *   · 同一轮里没有任何可读思考文本（44 帧全部是不透明数据）。
 * 关键是不能误杀：正常的中英文思考、代码思考必须原样保留。
 */
import { afterEach, describe, expect, it } from "vitest";
import { createOpenAiClient } from "../../packages/core/src/llm/openai.ts";
import { createOpaqueReasoningGuard, isOpaqueReasoning } from "../../packages/core/src/llm/opaqueReasoning.ts";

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

/** 实机日志里的真实形态：`rt1.0.` + base64url，长度数百到数万。 */
const REAL_BLOB =
  "rt1.0.97hxuZdDVZjYBQb3y3/GozFcQin9tJf/8cqTxoaxS7WsiOKbRN/Xa47rS+Lptbn/ZGXffctJQk" +
  "M6Lx9yQ2mB0oPq4vN1sT7wR5uE8aH3kJ6fD2gC9lZxV4bN0mS7qW5eT1yU8iI3oP6aS9dF2gH4jkL0z";

describe("加密推理不上屏", () => {
  it("reasoning 是超长 rt1.0 blob → 不输出", async () => {
    const text = await reasoningOf([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning: REAL_BLOB } }] })}\n\n`,
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("");
  });

  it("用户截图形态 rt1u0. 前缀同样拦下", async () => {
    const text = await reasoningOf([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning: "rt1u0." + REAL_BLOB.slice(6) } }] })}\n\n`,
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("");
  });

  it("blob 被切成多帧（含无前缀的短续段）→ 整段都不输出", async () => {
    const text = await reasoningOf([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: REAL_BLOB.slice(0, 120) } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: REAL_BLOB.slice(120, 180) } }] })}\n\n`,
      // 实机里续段短到 17 字符且不带前缀
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "gC1vPrTXLRMb1fD6N" } }] })}\n\n`,
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("");
  });

  it("reasoning_details 里的 reasoning.opaque + data → 不输出", async () => {
    const text = await reasoningOf([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_details: [{ type: "reasoning.opaque", data: REAL_BLOB }] } }] })}\n\n`,
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("");
  });

  it("reasoning_details 里无 type 只有 data → 不输出", async () => {
    const text = await reasoningOf([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_details: [{ data: REAL_BLOB }] } }] })}\n\n`,
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("");
  });

  it("正常中文 reasoning 原样保留", async () => {
    const text = await reasoningOf([
      'data: {"choices":[{"delta":{"reasoning":"先看问题：用户想要一个排序函数。"}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning":"需要注意空数组的边界情况。"}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("先看问题：用户想要一个排序函数。需要注意空数组的边界情况。");
  });

  it("正常英文 reasoning 原样保留", async () => {
    const text = await reasoningOf([
      'data: {"choices":[{"delta":{"reasoning":"The user wants a sort function. "}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning":"I should handle the empty-array edge case."}}]}\n\n',
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("The user wants a sort function. I should handle the empty-array edge case.");
  });

  it("代码思考原样保留（含长标识符与哈希）", async () => {
    const code =
      "```ts\nconst id = \"0123456789abcdef0123456789abcdef\";\nexport function sort<T>(xs: T[]): T[] {\n  return [...xs].sort();\n}\n```";
    const text = await reasoningOf([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning: code } }] })}\n\n`,
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe(code);
  });

  it("同一轮里 blob 与正常思考混排：正常部分保留、blob 被过滤", async () => {
    const text = await reasoningOf([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning: REAL_BLOB.slice(0, 150) } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning: "先检查一下输入是否合法。" } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning: REAL_BLOB.slice(0, 100) } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning: "然后返回结果。" } }] })}\n\n`,
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("先检查一下输入是否合法。然后返回结果。");
  });

  it("非流式兜底（JSON 响应）里的 blob 也不输出", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { reasoning: REAL_BLOB, content: "答案" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch;
    const client = createOpenAiClient({ baseUrl: "http://mock/v1", apiKey: "k", model: "m", maxRetries: 0 });
    let reasoning = "";
    let content = "";
    for await (const chunk of client.invoke({ messages: [{ role: "user", content: "hi" }] })) {
      if (chunk.kind === "reasoning") reasoning += chunk.text ?? "";
      if (chunk.kind === "text") content += chunk.text ?? "";
    }
    expect(reasoning).toBe("");
    expect(content).toBe("答案");
  });
});

describe("opaqueReasoning 判据", () => {
  it("isOpaqueReasoning：实机 blob 命中，正常文本不命中", () => {
    expect(isOpaqueReasoning(REAL_BLOB)).toBe(true);
    expect(isOpaqueReasoning("rt1u0." + REAL_BLOB.slice(6))).toBe(true);
    expect(isOpaqueReasoning("先想想这个问题：用户要的是排序。")).toBe(false);
    expect(isOpaqueReasoning("Let me think about the edge cases first.")).toBe(false);
    // 短哈希不是加密数据
    expect(isOpaqueReasoning("commit 0123456789abcdef 修好了")).toBe(false);
  });

  it("guard：粘性只在同一段加密流内，遇到可读文本即解除", () => {
    const guard = createOpaqueReasoningGuard();
    expect(guard.shouldDrop(REAL_BLOB.slice(0, 130))).toBe(true);
    expect(guard.shouldDrop("gC1vPrTXLRMb1fD6N")).toBe(true); // 无前缀续段
    expect(guard.shouldDrop("现在开始正常思考。")).toBe(false); // 可读文本 → 解除
    expect(guard.shouldDrop("接着写代码。")).toBe(false);
  });

  it("guard：reset 后正常思考不被误杀", () => {
    const guard = createOpaqueReasoningGuard();
    expect(guard.shouldDrop(REAL_BLOB.slice(0, 130))).toBe(true);
    guard.reset();
    expect(guard.shouldDrop("新一轮的思考。")).toBe(false);
  });
});
