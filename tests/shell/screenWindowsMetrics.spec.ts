import { describe, expect, it } from "vitest";
import {
  autonomous,
  percentile,
  summarizeScreenResults,
} from "../../packages/services/src/screenMetrics.ts";

describe("Windows 屏幕操纵指标口径", () => {
  it("人工帮助、超时和失败都占分母，不能只报成功样本", () => {
    expect(autonomous(["pass", "help", "timeout", "fail"])).toBe(0.25);
    expect(autonomous(["pass", "pass"])).toBe(1);
    expect(() => autonomous([])).toThrow("NO_DATA");
  });

  it("分位计时包含失败与超时，且采用最近秩而不是丢样本", () => {
    expect(percentile([], 0.95)).toBeNull();
    expect(percentile([10, 20, 30, 40], 0.5)).toBe(20);
    expect(percentile([10, 20, 30, 40], 0.95)).toBe(40);
    expect(() => percentile([10, Number.NaN], 0.95)).toThrow("INVALID_SAMPLE");
    expect(() => percentile([10], 1.1)).toThrow("INVALID_PERCENTILE");
  });

  it("汇总区分自主成功、人工帮助和未完成，并保留每个任务的计数", () => {
    const summary = summarizeScreenResults([
      { taskId: "t1", outcome: "pass", durationMs: 120 },
      { taskId: "t1", outcome: "help", durationMs: 300 },
      { taskId: "t2", outcome: "timeout", durationMs: 900 },
      { taskId: "t2", outcome: "fail", durationMs: 240 },
    ]);
    expect(summary).toEqual({
      total: 4,
      passed: 1,
      helped: 1,
      timedOut: 1,
      failed: 1,
      autonomousRate: 0.25,
      p50Ms: 240,
      p95Ms: 900,
      byTask: {
        t1: { total: 2, passed: 1, helped: 1, timedOut: 0, failed: 0 },
        t2: { total: 2, passed: 0, helped: 0, timedOut: 1, failed: 1 },
      },
    });
    expect(() => summarizeScreenResults([
      { taskId: "", outcome: "pass", durationMs: 1 },
    ])).toThrow("INVALID_SAMPLE");
  });
});
