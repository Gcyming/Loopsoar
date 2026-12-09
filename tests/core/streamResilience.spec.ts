/**
 * 模型调用稳定性：瞬时断流要"续接"，不是整轮失败。
 *
 * 真机症状（用户截图）：这一轮做到一半突然报 `terminated`。
 * 根因：undici 在对端关连接时抛 `TypeError: terminated`，它既不是 RetryableError，
 * 也不在旧的重试正则里 → 整轮直接失败，已输出的内容白丢。
 */
import { afterEach, describe, expect, it } from "vitest";
import { createOpenAiClient, isTransientNetworkError } from "../../packages/core/src/llm/openai.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/**
 * 造一个"发完这些块之后连接被掐"的 SSE 响应。
 *
 * 注意 error 必须发生在**下一次 pull**：在同一次 pull 里 enqueue 后立刻 error，
 * 队列里的数据会被丢弃，消费端一条都收不到——那是测试脚手架的假象，不是被测行为。
 */
function sseStream(chunks: string[], opts: { destroyAfter?: number } = {}): Response {
  const encoder = new TextEncoder();
  let index = 0;
  let broken = false;
  const stream = new ReadableStream({
    pull(controller) {
      if (broken) {
        controller.error(new TypeError("terminated"));
        return;
      }
      if (index >= chunks.length) {
        if (opts.destroyAfter !== undefined) {
          broken = true;
          controller.error(new TypeError("terminated"));
          return;
        }
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunks[index] ?? ""));
      index += 1;
      if (opts.destroyAfter !== undefined && index >= opts.destroyAfter) broken = true;
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("瞬时网络错误判定", () => {
  it("terminated 算瞬时（这是真机上最高频的那个）", () => {
    expect(isTransientNetworkError(new TypeError("terminated"))).toBe(true);
  });

  it("其它手机网络常见故障也算", () => {
    expect(isTransientNetworkError(new Error("socket hang up"))).toBe(true);
    expect(isTransientNetworkError(new Error("read ECONNRESET"))).toBe(true);
    expect(isTransientNetworkError(new Error("getaddrinfo EAI_AGAIN"))).toBe(true);
    expect(isTransientNetworkError(new Error("other side closed"))).toBe(true);
  });

  it("业务错误不算（不能把 401/400 当网络抖动重试）", () => {
    expect(isTransientNetworkError(new Error("invalid api key"))).toBe(false);
    expect(isTransientNetworkError(new Error("model not found"))).toBe(false);
  });
});

describe("中途断流 → 续接而不是失败", () => {
  it("已输出正文后连接被掐：产出 done(interrupted) 而不是 error", async () => {
    globalThis.fetch = (async () =>
      sseStream(['data: {"choices":[{"delta":{"content":"前半段正文"}}]}\n\n'], { destroyAfter: 1 })) as typeof fetch;
    const client = createOpenAiClient({ baseUrl: "http://mock/v1", apiKey: "k", model: "m", maxRetries: 0 });
    const seen: string[] = [];
    let finishReason: string | undefined;
    for await (const chunk of client.invoke({ messages: [{ role: "user", content: "hi" }] })) {
      if (chunk.kind === "text") seen.push(chunk.text);
      if (chunk.kind === "error") seen.push("ERROR:" + chunk.message);
      if (chunk.kind === "done") finishReason = chunk.finishReason;
    }
    expect(seen.join("")).toBe("前半段正文");
    expect(finishReason).toBe("interrupted");
  });

  it("一个字节都没出来就断：仍然报错（没有可续接的内容）", async () => {
    globalThis.fetch = (async () => sseStream([], { destroyAfter: 0 })) as typeof fetch;
    const client = createOpenAiClient({ baseUrl: "http://mock/v1", apiKey: "k", model: "m", maxRetries: 0 });
    const messages: string[] = [];
    for await (const chunk of client.invoke({ messages: [{ role: "user", content: "hi" }] })) {
      if (chunk.kind === "error") messages.push(chunk.message);
    }
    expect(messages.join(" ")).toMatch(/失败|terminated/);
  });
});
