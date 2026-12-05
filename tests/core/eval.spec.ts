/**
 * 评测脚手架本身：聚合、超时、抛错隔离、进度回调。
 *
 * 脚手架错了比场景错了更危险（会把失败报成通过），所以它自己必须有测试。
 */
import { describe, expect, it } from "vitest";
import { check, expectCheck, formatEvalReport, runEvalSuite, type EvalScenario } from "../../packages/core/src/engine/eval.ts";

describe("runEvalSuite：聚合", () => {
  it("全部通过时 passed=total，failed=0", async () => {
    const scenarios: EvalScenario[] = [
      { name: "a", run: () => [check("x", true)] },
      { name: "b", run: async () => [check("y", true)] },
    ];
    const report = await runEvalSuite(scenarios);
    expect(report.total).toBe(2);
    expect(report.passed).toBe(2);
    expect(report.failed).toBe(0);
    expect(report.results.map((r) => r.name)).toEqual(["a", "b"]);
  });

  it("任一检查点失败 → 该场景失败，failure 取第一条失败", async () => {
    const report = await runEvalSuite([
      { name: "s", run: () => [check("ok1", true), check("bad", false, "观测值=3"), check("bad2", false)] },
    ]);
    expect(report.failed).toBe(1);
    expect(report.results[0]?.failure).toContain("bad");
    expect(report.results[0]?.failure).toContain("观测值=3");
  });

  it("场景抛错 → 判失败但不影响其它场景", async () => {
    const report = await runEvalSuite([
      { name: "boom", run: () => { throw new Error("炸了"); } },
      { name: "ok", run: () => [check("x", true)] },
    ]);
    expect(report.results[0]?.passed).toBe(false);
    expect(report.results[0]?.failure).toContain("炸了");
    expect(report.results[1]?.passed).toBe(true);
  });

  it("场景超时 → 判失败并说明超时毫秒数", async () => {
    const report = await runEvalSuite([{ name: "slow", timeoutMs: 50, run: () => new Promise(() => {}) }], { timeoutMs: 60 });
    expect(report.failed).toBe(1);
    expect(report.results[0]?.failure).toContain("超时");
  });

  it("进度回调抛错不影响评测结果", async () => {
    const report = await runEvalSuite([{ name: "a", run: () => [check("x", true)] }], {
      onScenario: () => {
        throw new Error("cb boom");
      },
    });
    expect(report.passed).toBe(1);
  });

  it("空场景集返回 0/0（CI 里据此可判断是「没配」而不是「全过」）", async () => {
    const report = await runEvalSuite([]);
    expect(report).toMatchObject({ total: 0, passed: 0, failed: 0 });
  });
});

describe("检查点辅助", () => {
  it("check 只在有 detail 时带上说明", () => {
    expect(check("a", true)).toEqual({ name: "a", ok: true });
    expect(check("a", false, "原因")).toEqual({ name: "a", ok: false, detail: "原因" });
  });

  it("expectCheck 的说明只在失败时求值（避免通过路径上的开销）", () => {
    let evaluated = 0;
    const ok = expectCheck("ok", true, () => {
      evaluated += 1;
      return "不该求值";
    });
    expect(ok).toEqual({ name: "ok", ok: true });
    expect(evaluated).toBe(0);
    const bad = expectCheck("bad", false, () => {
      evaluated += 1;
      return "观测=1";
    });
    expect(bad.detail).toBe("观测=1");
    expect(evaluated).toBe(1);
  });
});

describe("formatEvalReport", () => {
  it("摘要含通过率，失败场景带原因与检查点", async () => {
    const report = await runEvalSuite([
      { name: "good", run: () => [check("x", true)] },
      { name: "bad", run: () => [check("y", false, "应当为 3")] },
    ]);
    const text = formatEvalReport(report);
    expect(text).toContain("1/2 通过");
    expect(text).toContain("✓ good");
    expect(text).toContain("✗ bad");
    expect(text).toContain("应当为 3");
  });
});
