export type ScreenOutcome = "pass" | "help" | "timeout" | "fail";

export interface ScreenTaskSample {
  readonly taskId: string;
  readonly outcome: ScreenOutcome;
  readonly durationMs: number;
}

export interface ScreenTaskCounts {
  readonly total: number;
  readonly passed: number;
  readonly helped: number;
  readonly timedOut: number;
  readonly failed: number;
}

export interface ScreenMetricsSummary extends ScreenTaskCounts {
  readonly autonomousRate: number;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly byTask: Readonly<Record<string, ScreenTaskCounts>>;
}

const OUTCOMES: readonly ScreenOutcome[] = ["pass", "help", "timeout", "fail"];

/** 人工帮助不是自主成功，但必须和超时、失败一起进入总分母。 */
export function autonomous(results: readonly ScreenOutcome[]): number {
  if (!results.length) throw new Error("NO_DATA");
  let passed = 0;
  for (const outcome of results) {
    if (!OUTCOMES.includes(outcome)) throw new Error("INVALID_SAMPLE");
    if (outcome === "pass") passed += 1;
  }
  return passed / results.length;
}

/** 最近秩分位数：对失败和超时样本一视同仁，不允许只统计成功子集。 */
export function percentile(values: readonly number[], p: number): number | null {
  if (!Number.isFinite(p) || p <= 0 || p > 1) throw new Error("INVALID_PERCENTILE");
  if (!values.length) return null;
  for (const value of values) {
    if (!Number.isFinite(value) || value < 0) throw new Error("INVALID_SAMPLE");
  }
  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.max(1, Math.ceil(p * sorted.length));
  return sorted[rank - 1]!;
}

export function summarizeScreenResults(
  samples: readonly ScreenTaskSample[],
): ScreenMetricsSummary {
  const totals = { total: 0, passed: 0, helped: 0, timedOut: 0, failed: 0 };
  const byTask: Record<string, { total: number; passed: number; helped: number; timedOut: number; failed: number }> = {};
  const durations: number[] = [];
  const outcomes: ScreenOutcome[] = [];
  for (const sample of samples) {
    if (
      !sample ||
      typeof sample.taskId !== "string" ||
      !sample.taskId.trim() ||
      !OUTCOMES.includes(sample.outcome) ||
      !Number.isFinite(sample.durationMs) ||
      sample.durationMs < 0
    ) {
      throw new Error("INVALID_SAMPLE");
    }
    const bucket = byTask[sample.taskId] ?? {
      total: 0,
      passed: 0,
      helped: 0,
      timedOut: 0,
      failed: 0,
    };
    bucket.total += 1;
    totals.total += 1;
    durations.push(sample.durationMs);
    outcomes.push(sample.outcome);
    if (sample.outcome === "pass") {
      bucket.passed += 1;
      totals.passed += 1;
    } else if (sample.outcome === "help") {
      bucket.helped += 1;
      totals.helped += 1;
    } else if (sample.outcome === "timeout") {
      bucket.timedOut += 1;
      totals.timedOut += 1;
    } else {
      bucket.failed += 1;
      totals.failed += 1;
    }
    byTask[sample.taskId] = bucket;
  }
  return {
    ...totals,
    autonomousRate: outcomes.length ? autonomous(outcomes) : 0,
    p50Ms: percentile(durations, 0.5),
    p95Ms: percentile(durations, 0.95),
    byTask,
  };
}
