/**
 * 工具批执行：并发收益 / 顺序不变 / 屏障语义 / 失败隔离。
 *
 * 这一组用例钉的是「并行不会改变模型看到的世界」：
 *   · 完成顺序可以乱（事件按完成序发，UI 可先刷先完成的卡）；
 *   · **回灌顺序永远按模型源序**（否则模型会把 A 的结果当成 B 的）；
 *   · 写类调用是屏障：并发组里绝不会夹着一个写操作；
 *   · 单个工具抛错只影响它自己，整批不中断。
 */
import { describe, expect, it } from "vitest";
import { planGroups, runToolBatch, type BatchToolCall } from "../../packages/core/src/engine/toolBatch.ts";

function calls(...specs: Array<[string, number, boolean]>): BatchToolCall[] {
  return specs.map(([name, delay, safe], index) => ({
    id: `c${index + 1}`,
    name,
    args: { delay, safe },
  }));
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("runToolBatch：并发与顺序", () => {
  it("三个只读调用真并发（总耗时 ≈ 最慢一个，而不是三者之和）", async () => {
    let inFlight = 0;
    let peak = 0;
    const started = Date.now();
    const outcome = await runToolBatch({
      calls: calls(["a", 60, true], ["b", 60, true], ["c", 60, true]),
      isConcurrencySafe: (call) => (call.args as { safe: boolean }).safe,
      maxParallel: 4,
      execute: async (call) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await sleep((call.args as { delay: number }).delay);
        inFlight -= 1;
        return { ok: true, content: call.name };
      },
    });
    const elapsed = Date.now() - started;
    expect(peak).toBe(3);
    expect(elapsed).toBeLessThan(150); // 串行至少 180ms
    expect(outcome.results.map((entry) => entry.result.content)).toEqual(["a", "b", "c"]);
  });

  it("结果按源序返回，完成序单独记录（模型顺序不受调度影响）", async () => {
    const outcome = await runToolBatch({
      calls: calls(["slow", 60, true], ["fast", 5, true]),
      isConcurrencySafe: (call) => (call.args as { safe: boolean }).safe,
      maxParallel: 4,
      execute: async (call) => {
        await sleep((call.args as { delay: number }).delay);
        return { ok: true, content: call.name };
      },
    });
    expect(outcome.results.map((entry) => entry.call.name)).toEqual(["slow", "fast"]);
    // fast 先完成 → 完成序里排在前面
    expect(outcome.completionOrder).toEqual(["c2", "c1"]);
  });

  it("写类调用是屏障：绝不与只读调用同组", () => {
    const planned = planGroups(
      calls(["r1", 0, true], ["r2", 0, true], ["w", 0, false], ["r3", 0, true]),
      (call) => (call.args as { safe: boolean }).safe,
    );
    expect(planned.map((group) => group.map((call) => call.name))).toEqual([["r1", "r2"], ["w"], ["r3"]]);
  });

  it("单个工具抛错只影响它自己", async () => {
    const outcome = await runToolBatch({
      calls: calls(["boom", 5, true], ["ok", 5, true]),
      isConcurrencySafe: () => true,
      maxParallel: 2,
      execute: async (call) => {
        if (call.name === "boom") throw new Error("工具内部炸了");
        return { ok: true, content: "fine" };
      },
    });
    expect(outcome.results[0]?.result.ok).toBe(false);
    expect(outcome.results[0]?.result.error).toBe("工具内部炸了");
    expect(outcome.results[1]?.result.ok).toBe(true);
    expect(outcome.results.every((entry) => entry.executed)).toBe(true);
  });

  it("preflight 拒绝：不执行，但结果仍占位（保持与 tool_calls 配对）", async () => {
    const executed: string[] = [];
    const outcome = await runToolBatch({
      calls: calls(["blocked", 0, true], ["run", 0, true]),
      isConcurrencySafe: () => true,
      preflight: (call) => (call.name === "blocked" ? { ok: false, content: "阶段已关闭", error: "loop-stage-denied" } : { ok: true }),
      execute: async (call) => {
        executed.push(call.name);
        return { ok: true, content: "ok" };
      },
    });
    expect(executed).toEqual(["run"]);
    expect(outcome.results).toHaveLength(2);
    expect(outcome.results[0]?.executed).toBe(false);
    expect(outcome.results[0]?.result.error).toBe("loop-stage-denied");
  });

  it("中止：已开始的放弃、未开始的标记中止（不伪造成功）", async () => {
    const controller = new AbortController();
    const outcome = await runToolBatch({
      calls: calls(["first", 40, false], ["second", 10, false]),
      isConcurrencySafe: () => false,
      maxParallel: 1,
      signal: controller.signal,
      execute: async (call) => {
        setTimeout(() => controller.abort(), 5);
        await sleep((call.args as { delay: number }).delay).catch(() => undefined);
        return { ok: true, content: "late" };
      },
    });
    expect(outcome.aborted).toBe(true);
    expect(outcome.results[1]?.executed).toBe(false);
    expect(outcome.results[1]?.result.error).toBe("aborted");
  });

  it("maxParallel=1 等价串行（旧行为）", async () => {
    let peak = 0;
    let inFlight = 0;
    await runToolBatch({
      calls: calls(["a", 10, true], ["b", 10, true]),
      isConcurrencySafe: () => true,
      maxParallel: 1,
      execute: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await sleep(10);
        inFlight -= 1;
        return { ok: true, content: "" };
      },
    });
    expect(peak).toBe(1);
  });

  it("事件按完成序回调（UI 先看到快的）", async () => {
    const seen: string[] = [];
    await runToolBatch({
      calls: calls(["slow", 40, true], ["fast", 5, true]),
      isConcurrencySafe: () => true,
      maxParallel: 2,
      execute: async (call) => {
        await sleep((call.args as { delay: number }).delay);
        return { ok: true, content: call.name };
      },
      onResult: (entry) => seen.push(entry.call.name),
    });
    expect(seen).toEqual(["fast", "slow"]);
  });
});
