/**
 * 建议环节接在循环里：注入一次、标明可忽略、出事不拖垮任务。
 *
 * 为什么单独测循环而不是只测纯函数：`decideAdvice` 再对，
 * 接线接错（每轮都说 / 说成指令 / 抛错中断）用户一样倒霉。
 */
import { describe, expect, it } from "vitest";
import { runToolLoop } from "../../packages/core/src/tool_loop.ts";
import { MockLlmClient, type LlmChunk, type LlmRequest } from "../../packages/core/src/llm/index.ts";
import { SteerBus } from "../../packages/core/src/steerBus.ts";
import type { AdviceItem } from "../../packages/core/src/soul/advice.ts";

function baseOpts() {
  return {
    tools: () => [{ name: "noop", description: "noop", parameters: {} }],
    limits: { maxRounds: 10, maxToolCalls: 10, maxTotalTokens: 1_000_000, maxWallClockMs: 60_000 },
    budget: { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
    steers: new SteerBus(),
    heartbeatMs: 10_000,
    executeTool: { invoke: async () => ({ ok: true, content: "ok" }) },
    // 循环要求 sink 必填；用例只关心 advice 时不关心事件流，给个空收集器。
    sink: () => {},
  };
}

const advice: AdviceItem[] = [{ kind: "rules", key: "rules-backlog", priority: 60, text: "有 3 条规则候选待确认" }];

/**
 * 会记账的模拟客户端。
 *
 * MockLlmClient 只播脚本、不存请求；而这里要断言的正是"模型到底收到了什么"
 * ——拿不到请求就只能在文案上猜，那是假测试。
 */
class RecordingMock extends MockLlmClient {
  requests: LlmRequest[] = [];
  override async *invoke(req: LlmRequest): AsyncIterable<LlmChunk> {
    this.requests.push(req);
    yield* super.invoke(req);
  }
}

/** 一轮工具 + 一轮收尾：让循环真的走两次请求。 */
function toolThenDone(): RecordingMock {
  const llm = new RecordingMock();
  llm.addScript([{ kind: "tool_call", toolCall: { id: "c1", name: "noop", args: {} } }]);
  llm.addScript([{ kind: "text", text: "完成" }, { kind: "done" }]);
  return llm;
}

const textOf = (messages: { content: unknown }[]): string => messages.map((m) => String(m.content)).join("\n");

describe("advice 接线", () => {
  it("只在第一轮注入（第二轮不再重复同一句）", async () => {
    const llm = toolThenDone();
    await runToolLoop({ ...baseOpts(), llm, advice: () => advice });

    const count = (req: { messages: { content: unknown }[] }) =>
      req.messages.filter((m) => String(m.content).includes("小芽提示")).length;
    expect(llm.requests.length).toBeGreaterThanOrEqual(2);
    expect(count(llm.requests[0]!)).toBe(1);
    // 第二轮那条仍在历史里，但**没有再多一条**（不会越说越多）。
    expect(count(llm.requests[1]!)).toBe(1);
  });

  it("注入文本必须写明「不是指令」（否则模型会停下手上的活去整理）", async () => {
    const llm = toolThenDone();
    await runToolLoop({ ...baseOpts(), llm, advice: () => advice });
    const text = textOf(llm.requests[0]!.messages);
    expect(text).toContain("不是指令");
    expect(text).toContain("有 3 条规则候选待确认");
  });

  it("返回空数组 → 一个字都不注入（默认行为）", async () => {
    const llm = toolThenDone();
    await runToolLoop({ ...baseOpts(), llm, advice: () => [] });
    expect(textOf(llm.requests[0]!.messages)).not.toContain("小芽提示");
  });

  it("建议源抛错 → 任务照常跑完（提醒不许变成故障）", async () => {
    const llm = toolThenDone();
    const outcome = await runToolLoop({
      ...baseOpts(),
      llm,
      advice: () => {
        throw new Error("信号源坏了");
      },
    });
    expect(outcome.status).toBe("done");
    expect(textOf(llm.requests[0]!.messages)).not.toContain("小芽提示");
  });

  it("第一轮就能拿到上下文占用（否则「上下文快满」这条永远发不出来）", async () => {
    const llm = toolThenDone();
    const seen: (number | undefined)[] = [];
    await runToolLoop({
      ...baseOpts(),
      llm,
      // 给一个很小的窗口，让估算比例轻松超过阈值。
      context: { windowTokens: 200 },
      advice: ({ contextRatio }) => {
        seen.push(contextRatio);
        return [];
      },
    });
    // 这条断言守的是顺序：建议环节必须在压缩之后，否则第一轮拿到的是 undefined。
    expect(seen[0]).toBeTypeOf("number");
    expect(seen[0]).toBeGreaterThan(0);
  });

  it("progress 事件带结构化条目（UI 不必解析文案）", async () => {
    const llm = toolThenDone();
    const events: { type: string; data?: { advice?: AdviceItem[] } }[] = [];
    await runToolLoop({ ...baseOpts(), llm, sink: (e) => events.push(e as never), advice: () => advice });
    const withAdvice = events.find((e) => e.data?.advice);
    expect(withAdvice?.data?.advice?.[0]?.key).toBe("rules-backlog");
  });

  it("超过三条时只注入三条（再多就不是提醒，是任务清单）", async () => {
    const llm = toolThenDone();
    const many: AdviceItem[] = [1, 2, 3, 4].map((n) => ({
      kind: "rules" as const,
      key: "k" + n,
      priority: 100 - n,
      text: "第 " + n + " 条",
    }));
    await runToolLoop({ ...baseOpts(), llm, advice: () => many });
    const text = textOf(llm.requests[0]!.messages);
    expect(text).toContain("第 3 条");
    expect(text).not.toContain("第 4 条");
  });
});