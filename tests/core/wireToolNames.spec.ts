/**
 * 线上工具名：撞 OpenAI 托管工具保留字时必须改名。
 *
 * 端到端复现不了（要真跑一轮工具），但**请求体里叫什么**是确定的：
 * 这里拦 fetch 抓 body，直接断言两条路径——声明工具 与 回放的 assistant 历史。
 *
 * 真实故障：网关看到 assistant 历史里名为 `web_search` 的 function call，
 * 把它当自带托管工具还原，于是下一轮出现
 * `400 Unsupported Responses output item: web_search_call`。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOpenAiClient } from "../../packages/core/src/llm/openai.ts";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

function captureBody(): { body: () => Record<string, unknown> } {
  let captured: Record<string, unknown> = {};
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    captured = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    // 返回一个"立刻结束"的 SSE：测试只关心请求体
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n'));
        controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
  return { body: () => captured };
}

describe("线上工具名", () => {
  it("声明的工具用改名后的线上名", async () => {
    const cap = captureBody();
    const client = createOpenAiClient({ baseUrl: "http://mock/v1", apiKey: "k", model: "m", maxRetries: 0 });
    for await (const _chunk of client.invoke({
      messages: [{ role: "user", content: "hi" }],
      tools: [
        { name: "web_search", description: "搜", parameters: { type: "object" } },
        { name: "file_read", description: "读", parameters: { type: "object" } },
      ],
    })) {
      void _chunk;
    }
    const tools = (cap.body().tools ?? []) as { function: { name: string } }[];
    const names = tools.map((t) => t.function.name);
    expect(names).toContain("ls_fn_web_search");
    expect(names).toContain("file_read");
    expect(names).not.toContain("web_search");
  });

  it("回放的 assistant 历史也用线上名（这才是 400 的来源）", async () => {
    const cap = captureBody();
    const client = createOpenAiClient({ baseUrl: "http://mock/v1", apiKey: "k", model: "m", maxRetries: 0 });
    for await (const _chunk of client.invoke({
      messages: [
        { role: "user", content: "搜一下" },
        {
          role: "assistant",
          content: "",
          tool_calls: [{ id: "c1", name: "web_search", args: { query: "x" } }],
        },
        { role: "tool", tool_call_id: "c1", content: "结果" },
      ],
    })) {
      void _chunk;
    }
    const messages = (cap.body().messages ?? []) as { tool_calls?: { function: { name: string } }[] }[];
    const assistant = messages.find((m) => Array.isArray(m.tool_calls));
    expect(assistant?.tool_calls?.[0]?.function.name).toBe("ls_fn_web_search");
  });
});
