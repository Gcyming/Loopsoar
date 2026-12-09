/**
 * 检索饱和的**循环级**验证：模型换着说法连搜，必须被叫停并转成"直接作答"。
 *
 * 比纯函数测试更接近真机：跑真的 runToolLoop，看事件流与工具封禁是否生效。
 */
import { describe, expect, it } from "vitest";
import { runToolLoop, type ToolExecutor } from "../../packages/core/src/tool_loop.ts";
import { MockLlmClient } from "../../packages/core/src/llm/index.ts";
import { SteerBus } from "../../packages/core/src/steerBus.ts";
import type { LoopEvent } from "../../packages/core/src/events.ts";

const QUERIES = ["二分查找 时间复杂度", "二分查找 时间复杂度是多少", "二分查找的时间复杂度", "二分查找 算法 复杂度"];
const SAME_RESULT = "1. https://blog.csdn.net/a/1 二分查找 O(log n)\n2. https://oi-wiki.org/basic/binary/ 复杂度";

function baseOpts() {
  return {
    tools: () => [{ name: "web_search", description: "搜索", parameters: { type: "object" } }],
    limits: { maxRounds: 10, maxToolCalls: 20, maxTotalTokens: 1_000_000, maxWallClockMs: 60_000 },
    budget: { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
    steers: new SteerBus(),
    heartbeatMs: 10_000,
  };
}

describe("检索饱和在循环里生效", () => {
  it("换着说法连搜会被叫停，检索工具被封，最终仍能收束", async () => {
    const llm = new MockLlmClient();
    // 每轮都是"换个说法再搜一次"
    for (const [index, query] of QUERIES.entries()) {
      llm.addScript([
        { kind: "tool_call", toolCall: { id: "c" + index, name: "web_search", args: { query } } },
        { kind: "done", finishReason: "tool_calls" },
      ]);
    }
    // 封禁之后模型给出结论
    llm.addScript([{ kind: "text", text: "结论：O(log n)。" }, { kind: "done", finishReason: "stop" }]);

    const searched: string[] = [];
    const executeTool: ToolExecutor = {
      invoke: async (call) => {
        searched.push(String((call.args as { query?: string }).query ?? ""));
        return { ok: true, content: SAME_RESULT };
      },
    };
    const events: LoopEvent[] = [];
    const outcome = await runToolLoop({ ...baseOpts(), llm, executeTool, sink: (e) => events.push(e) });

    // 换了 4 种说法，但真正执行的搜索必须更少（饱和后工具被封）
    expect(searched.length).toBeLessThan(QUERIES.length);
    const notes = events.filter((e) => e.type === "progress").map((e) => String(e.data?.note ?? ""));
    expect(notes.some((note) => /停止检索|没有新信息/.test(note))).toBe(true);
    expect(outcome.status).toBe("done");
    expect(outcome.finalText).toContain("O(log n)");
  });

  it("每次都有新来源时不触发饱和（不会把正常调研当成绕圈）", async () => {
    const llm = new MockLlmClient();
    // 三个**语义与字面都不同**的查询（避免用"第N个"这种只差一个字的模板，
    // 那在文本相似度上确实算"同一件事"，会误伤这条用例本身）
    const distinct = ["珠穆朗玛峰 海拔多少米", "Kubernetes pod 调度亲和性", "法国首都 是哪个城市"];
    for (const [index, query] of distinct.entries()) {
      llm.addScript([
        { kind: "tool_call", toolCall: { id: "c" + index, name: "web_search", args: { query } } },
        { kind: "done", finishReason: "tool_calls" },
      ]);
    }
    llm.addScript([{ kind: "text", text: "汇总完成。" }, { kind: "done", finishReason: "stop" }]);
    let counter = 0;
    const executeTool: ToolExecutor = {
      invoke: async () => {
        counter += 1;
        // 每次都是不同的来源 → 有信息增量
        return { ok: true, content: `https://site${counter}.example/a https://other${counter}.example/b` };
      },
    };
    const events: LoopEvent[] = [];
    await runToolLoop({ ...baseOpts(), llm, executeTool, sink: (e) => events.push(e) });
    const notes = events.filter((e) => e.type === "progress").map((e) => String(e.data?.note ?? ""));
    expect(notes.some((note) => /停止检索/.test(note))).toBe(false);
  });
});
