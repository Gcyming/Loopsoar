/**
 * 内核评测（eval）：把「内核应当保证的行为」变成可重复执行的检查集。
 *
 * 为什么内核要自带评测：
 *   · 单元测试回答「这个函数对不对」，评测回答「这个引擎在真实任务形态下还守不守规矩」；
 *   · 各家的 agent harness 都在往"可回归的任务级评测"走（T3 的场景评测、Pi 的 evals），
 *     因为内核改一处策略（并发、压缩、审批）往往同时影响多条路径，单测覆盖不到组合面；
 *   · 评测结果本身是**证据**：同一套场景在改前/改后各跑一次，就能说清"是否退化"。
 *
 * 设计约束：
 *   · 场景是纯函数（`run(signal)`），失败=抛错或返回 `ok:false`，**不允许网络**；
 *   · 单个场景超时即判定失败（防止场景自己挂住把整轮评测拖死）；
 *   · 单场景抛错不影响其它场景（逐个捕获），最终报告里如实列出原因；
 *   · 报告是纯 JSON（可入库、可对比两次运行的差异）。
 */

export interface EvalCheck {
  /** 检查点名字（报告里直接展示）。 */
  name: string;
  ok: boolean;
  /** 失败说明 / 观测值（ok=true 时可选，用于记录度量）。 */
  detail?: string;
}

export interface EvalScenarioResult {
  name: string;
  passed: boolean;
  durationMs: number;
  checks: EvalCheck[];
  /** 失败原因（超时/抛错/检查点不通过的第一条）。 */
  failure?: string;
  metrics?: Record<string, number>;
}

export interface EvalScenario {
  name: string;
  /** 场景说明（进报告，写清"它在守护什么"）。 */
  about?: string;
  /** 超时（ms，默认 5000）。 */
  timeoutMs?: number;
  /** 返回检查点；也可以直接抛错表示失败。 */
  run(signal: AbortSignal): Promise<EvalCheck[]> | EvalCheck[];
}

export interface EvalReport {
  startedAt: number;
  durationMs: number;
  total: number;
  passed: number;
  failed: number;
  results: EvalScenarioResult[];
}

export interface RunEvalOptions {
  /** 单场景默认超时（ms）。 */
  timeoutMs?: number;
  /** 进度回调（CLI 用它在跑的时候打印）。 */
  onScenario?: (result: EvalScenarioResult) => void;
  now?: () => number;
}

/** 构造一个检查点（语法糖，保证名字必填）。 */
export function check(name: string, ok: boolean, detail?: string): EvalCheck {
  return { name, ok, ...(detail ? { detail } : {}) };
}

/** 断言式检查点：`expectCheck(name, condition, () => 说明)`（说明只在失败时求值，避免开销）。 */
export function expectCheck(name: string, ok: boolean, detail?: () => string): EvalCheck {
  return { name, ok, ...(!ok && detail ? { detail: detail() } : {}) };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`场景超时（${timeoutMs}ms）`));
    }, timeoutMs);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("场景被中止"));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/**
 * 跑一整套场景。
 *
 * 失败语义：
 *   · 场景抛错 → passed=false，failure=错误信息，checks 为空；
 *   · 场景超时 → 同上，failure 含超时毫秒数；
 *   · 任检查点 ok=false → passed=false，failure 取第一条失败的名字+说明。
 */
export async function runEvalSuite(scenarios: readonly EvalScenario[], opts: RunEvalOptions = {}): Promise<EvalReport> {
  const now = opts.now ?? (() => Date.now());
  const defaultTimeout = Math.max(50, Math.floor(opts.timeoutMs ?? 5_000));
  const startedAt = now();
  const startedHr = process.hrtime.bigint();
  const results: EvalScenarioResult[] = [];

  for (const scenario of scenarios) {
    const controller = new AbortController();
    const begin = now();
    let result: EvalScenarioResult;
    try {
      const checks = await withTimeout(
        Promise.resolve().then(() => scenario.run(controller.signal)),
        Math.max(50, Math.floor(scenario.timeoutMs ?? defaultTimeout)),
        controller.signal,
      );
      const failedCheck = checks.find((entry) => !entry.ok);
      result = {
        name: scenario.name,
        passed: !failedCheck,
        durationMs: Math.max(0, now() - begin),
        checks,
        ...(failedCheck
          ? { failure: `${failedCheck.name}${failedCheck.detail ? `：${failedCheck.detail}` : ""}` }
          : {}),
      };
    } catch (err) {
      result = {
        name: scenario.name,
        passed: false,
        durationMs: Math.max(0, now() - begin),
        checks: [],
        failure: err instanceof Error ? err.message : String(err),
      };
    }
    results.push(result);
    try {
      opts.onScenario?.(result);
    } catch {
      // 进度回调异常不影响评测
    }
  }

  const durationMs = Number(process.hrtime.bigint() - startedHr) / 1e6;
  void now;
  const passed = results.filter((entry) => entry.passed).length;
  return {
    startedAt,
    durationMs: Math.round(durationMs),
    total: results.length,
    passed,
    failed: results.length - passed,
    results,
  };
}

/** 人读摘要（CLI/诊断面板直接用）。 */
export function formatEvalReport(report: EvalReport): string {
  const lines: string[] = [
    `内核评测：${report.passed}/${report.total} 通过（${report.durationMs}ms）`,
  ];
  for (const result of report.results) {
    lines.push(`${result.passed ? "✓" : "✗"} ${result.name}（${result.durationMs}ms）${result.failure ? ` — ${result.failure}` : ""}`);
    if (!result.passed) {
      for (const entry of result.checks.filter((c) => !c.ok)) {
        lines.push(`    · ${entry.name}${entry.detail ? `：${entry.detail}` : ""}`);
      }
    }
  }
  return lines.join("\n");
}
