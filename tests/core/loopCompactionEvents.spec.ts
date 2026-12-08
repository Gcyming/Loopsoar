/**
 * loop 内压缩：真的会在事件流里产出「开始 / 完成」两个节点。
 *
 * 直接调 core 的 runToolLoop（假 LLM + 极小窗口），断言事件序列里出现
 * compactionPhase start 与 end，且 start 在前——这比在真机里凑历史可靠得多。
 */
import { describe, expect, it } from "vitest";
import { runToolLoop } from "../../packages/core/src/tool_loop.ts";
import type { LlmChunk, LlmClient, LlmRequest } from "../../packages/core/src/llm/index.ts";
import { SteerBus } from "../../packages/core/src/steerBus.ts";

/** 假 LLM：第一次回一大段正文（把上下文撑大），之后一句话收尾。 */
function fakeLlm(): LlmClient {
  let call = 0;
  return {
    async *invoke(req: LlmRequest): AsyncGenerator<LlmChunk> {
      void req;
      call += 1;
      if (call === 1) {
        yield { kind: "text", text: "很长的回复。".repeat(300) };
        yield { kind: "finish", reason: "stop" };
        return;
      }
      yield { kind: "text", text: "收尾。" };
      yield { kind: "finish", reason: "stop" };
    },
  } as LlmClient;
}

describe("loop 内压缩可见性", () => {
  it("越线时先发 start、压缩后发 end", async () => {
    const events: { type: string; data: Record<string, unknown> }[] = [];
    const history = Array.from({ length: 40 }, (_v, index) => ({
      role: (index % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: "历史消息内容".repeat(40),
    }));

    const outcome = await runToolLoop({
      llm: fakeLlm(),
      messages: [{ role: "system", content: "系统" }, ...history],
      tools: () => [],
      executeTool: async () => ({ ok: true, content: "" }),
      limits: { maxRounds: 2, maxToolCalls: 4 },
      budget: { rounds: 0, toolCalls: 0, totalTokens: 0, startedAt: Date.now() },
      sink: (event: { type: string; data: unknown }) => {
        events.push({ type: event.type, data: (event.data ?? {}) as Record<string, unknown> });
      },
      steers: new SteerBus(),
      context: { windowTokens: 1200, triggerRatio: 0.5, targetRatio: 0.3, keepRecent: 4 },
    });

    // 收束方式（budget/stop）与本断言无关，只关心压缩播报是否成对出现
    void outcome;
    const starts = events.filter((event) => event.data.compactionPhase === "start");
    const ends = events.filter((event) => event.data.compactionPhase === "end");
    expect(starts.length).toBeGreaterThan(0);
    expect(ends.length).toBeGreaterThan(0);
    // start 必须在 end 之前（顺序决定 UI 读起来像不像「运行中 → 完成」）
    expect(events.indexOf(starts[0]!)).toBeLessThan(events.indexOf(ends[0]!));
  });
});
