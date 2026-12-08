/**
 * 历史序列化：任何一条消息的 content 都必须是「字符串或内容数组」。
 *
 * 实机故障（SubQ）：工具轮跑完，下一轮请求被上游拒绝
 *   validation_error: input/12/output: must be string; must be array; must match a schema in anyOf
 * 原因是我们把"只有工具调用、没有正文"的助手消息以 `content: null` 发了出去——
 * chat 兼容层翻译成 Responses 的 output 后就不合 schema。用户看到的是"思考到一半突然报错"。
 *
 * 这条测试直接读请求体，断言不存在 null/undefined/对象 形态的 content。
 */
import { afterEach, describe, expect, it } from "vitest";
import { createOpenAiClient } from "../../packages/core/src/llm/openai.ts";

const realFetch = globalThis.fetch;
let captured: Record<string, unknown> | null = null;

afterEach(() => {
  globalThis.fetch = realFetch;
  captured = null;
});

function captureRequest(): void {
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    captured = JSON.parse(String(init.body)) as Record<string, unknown>;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'));
        controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as typeof fetch;
}

async function runWith(messages: unknown[]): Promise<{ role: string; content: unknown }[]> {
  captureRequest();
  const client = createOpenAiClient({ baseUrl: "http://mock/v1", apiKey: "k", model: "m", maxRetries: 0 });
  for await (const _chunk of client.invoke({ messages: messages as never })) {
    // 消费完整条流
  }
  return (captured?.messages ?? []) as { role: string; content: unknown }[];
}

describe("历史序列化", () => {
  it("纯工具轮（正文为空）的助手消息发空字符串而不是 null", async () => {
    const messages = await runWith([
      { role: "user", content: "跑个命令" },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "ops_bash", args: { command: "df -h" } }] },
      { role: "tool", tool_call_id: "c1", content: "/dev/block 126G" },
    ]);
    const assistant = messages.find((m) => m.role === "assistant");
    expect(assistant?.content).toBe("");
    expect(typeof assistant?.content).toBe("string");
  });

  it("既没正文也没工具调用的空助手消息被丢弃（否则上游 item 编号错位）", async () => {
    const messages = await runWith([
      { role: "user", content: "hi" },
      { role: "assistant", content: "" },
      { role: "user", content: "again" },
    ]);
    expect(messages.filter((m) => m.role === "assistant")).toHaveLength(0);
  });

  it("所有消息的 content 都是字符串或数组，绝不出现 null/undefined", async () => {
    const messages = await runWith([
      { role: "user", content: "hi" },
      { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "ops_bash", args: {} }] },
      { role: "tool", tool_call_id: "c1", content: "" },
      { role: "assistant", content: "答案" },
    ]);
    for (const message of messages) {
      const ok = typeof message.content === "string" || Array.isArray(message.content);
      expect(ok).toBe(true);
    }
  });

  it("历史助手消息即使带图片 part 也只发纯文本（output 不接受 image part）", async () => {
    const messages = await runWith([
      { role: "user", content: "看图" },
      {
        role: "assistant",
        content: [
          { type: "text", text: "我看到了" },
          { type: "image", mime: "image/png", base64: "AAAA" },
        ],
      },
    ]);
    const assistant = messages.find((m) => m.role === "assistant");
    expect(typeof assistant?.content).toBe("string");
    expect(assistant?.content).toBe("我看到了");
  });
});
