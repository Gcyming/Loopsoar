/**
 * 工具批执行器（preflight → 并发 → 按源序回灌）。
 *
 * 为什么需要这一层（现状缺口）：
 *   `tool_loop` 现在是「流式拿到一个 tool_call 就立刻执行一个」，一轮里模型请求了 3 个只读工具
 *   （读 3 个文件 / 抓 2 个页面 / 查 1 次记忆）也得排队串行，长任务里这一项就是纯等待。
 *   而「把它们排成一条流」的代价是：并发执行会让**结果顺序**变得不确定，
 *   模型下一轮看到 tool 消息顺序一乱，就可能把 A 的结果当成 B 的。
 *
 * 本模块固定三条语义（与 Pi 的 executeToolCalls 同构）：
 *   ① 先 preflight（按模型源序）：发 tool_start、做参数/权限前置，失败也在这一步定型；
 *   ② 再执行：相邻的「并发安全」调用合成一组并行跑，遇到不安全调用就单独成一个屏障；
 *      并发度由 maxParallel 限制，绝不无界放大；
 *   ③ 结果**按源序**返回给模型；执行完成顺序只用于发事件（UI 可以按完成序呼吸，模型永远按源序读）。
 *
 * 纯编排：不碰权限、不碰 IO，执行细节由调用方注入。可在无 Electron 环境单测。
 */

export interface BatchToolCall {
  id: string;
  name: string;
  args: unknown;
}

export interface BatchToolResult {
  call: BatchToolCall;
  result: {
    ok: boolean;
    content: string;
    error?: string;
  };
  /** 本次执行耗时（ms）；preflight 失败为 0。 */
  durationMs: number;
  /** 未真正执行（被中止 / preflight 拒绝）时为 false。 */
  executed: boolean;
}

export interface ToolBatchOptions {
  calls: readonly BatchToolCall[];
  /**
   * 执行单个调用。抛错会被收敛成 ok:false（工具失败不该中断整批），
   * 因为模型需要看到「这个工具失败了」，而不是整轮消失。
   */
  execute(call: BatchToolCall): Promise<{ ok: boolean; content: string; error?: string }>;
  /**
   * 该调用能否与其他调用并发。缺省 false（= 全部串行，保持旧行为）。
   * 判定应基于工具声明的权限（只读工具才安全），而不是工具名猜测。
   */
  isConcurrencySafe?: (call: BatchToolCall) => boolean;
  /** 并发上限（>=1；1 = 串行）。 */
  maxParallel?: number;
  /** preflight 钩子（按源序、执行前调用一次）；抛错视为该调用失败。 */
  preflight?: (call: BatchToolCall) => Promise<{ ok: true } | { ok: false; content: string; error?: string }> | { ok: true } | { ok: false; content: string; error?: string };
  /** 每个调用开始执行时（按源序 or 组内开始序）回调，用于发 tool_start 事件。 */
  onStart?: (call: BatchToolCall) => void;
  /** 每个调用落定时（按**完成序**）回调，用于发 tool 事件 / 心跳。 */
  onResult?: (entry: BatchToolResult) => void;
  /** 外部中止：已开始的调用会被放弃（结果标记为已中止），未开始的不再启动。 */
  signal?: AbortSignal;
  /** 可注入时钟（测试确定性）。 */
  now?: () => number;
}

export interface ToolBatchOutcome {
  /** 与 calls 一一对应（源序）；未启动的调用也在数组里，executed=false。 */
  results: BatchToolResult[];
  /** 完成序（只包含真正跑过的调用）。 */
  completionOrder: string[];
  /** 因中止而未启动的数量。 */
  skipped: number;
  aborted: boolean;
}

function isAborted(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

function failed(call: BatchToolCall, content: string, error: string): BatchToolResult {
  return { call, result: { ok: false, content, error }, durationMs: 0, executed: false };
}

/**
 * 把调用切成"执行组"：相邻的并发安全调用合成一组，不安全调用各自成组（屏障）。
 * 组内并发、组间串行——这样写操作永远看不到「它后面那个读操作已经跑了一半」。
 */
export function planGroups(
  calls: readonly BatchToolCall[],
  isConcurrencySafe: (call: BatchToolCall) => boolean,
): BatchToolCall[][] {
  const groups: BatchToolCall[][] = [];
  let current: BatchToolCall[] = [];
  for (const call of calls) {
    if (isConcurrencySafe(call)) {
      current.push(call);
      continue;
    }
    if (current.length > 0) {
      groups.push(current);
      current = [];
    }
    groups.push([call]);
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

/** 有界并发执行（保序返回：results[i] 对应 tasks[i]）。 */
async function runPool<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
  const results = new Array<T>(tasks.length);
  let next = 0;
  const width = Math.max(1, Math.min(Math.floor(limit), tasks.length || 1));
  const workers = Array.from({ length: width }, async () => {
    for (;;) {
      const index = next++;
      if (index >= tasks.length) return;
      const task = tasks[index];
      if (!task) return;
      results[index] = await task();
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * 执行一批工具调用。
 *
 * 顺序保证：
 *   · onStart / preflight 按**源序**（模型读到的顺序）；
 *   · onResult 按**完成序**（UI 可以立刻刷出先完成的卡）；
 *   · 返回的 results 与 completionOrder 分离，调用方据此「回灌按源序、事件按完成序」。
 */
export async function runToolBatch(opts: ToolBatchOptions): Promise<ToolBatchOutcome> {
  const now = opts.now ?? (() => Date.now());
  const isSafe = opts.isConcurrencySafe ?? (() => false);
  const maxParallel = Math.max(1, Math.floor(opts.maxParallel ?? 1));
  const results = new Array<BatchToolResult>(opts.calls.length);
  const completionOrder: string[] = [];
  let aborted = false;
  let skipped = 0;

  // ① preflight（源序）：中止在任何时刻都要立即生效，且不能把「没跑」记成「跑失败了」。
  const runnable: BatchToolCall[] = [];
  for (let index = 0; index < opts.calls.length; index++) {
    const call = opts.calls[index]!;
    if (isAborted(opts.signal)) {
      results[index] = failed(call, "[已中止] 本轮已停止，工具未执行", "aborted");
      skipped += 1;
      aborted = true;
      continue;
    }
    try {
      opts.onStart?.(call);
      const pre = opts.preflight ? await opts.preflight(call) : { ok: true as const };
      if (pre && pre.ok === false) {
        results[index] = failed(call, pre.content, pre.error ?? "preflight-failed");
        continue;
      }
      runnable.push(call);
      results[index] = { call, result: { ok: false, content: "[未执行]", error: "not-started" }, durationMs: 0, executed: false };
    } catch (err) {
      results[index] = failed(call, `[错误] 工具前置失败：${err instanceof Error ? err.message : String(err)}`, "preflight-error");
    }
  }

  const indexOf = new Map<string, number>();
  opts.calls.forEach((call, index) => indexOf.set(call.id, index));

  const groups = planGroups(runnable, isSafe);
  for (const group of groups) {
    if (isAborted(opts.signal)) {
      aborted = true;
      for (const call of group) {
        const index = indexOf.get(call.id)!;
        if (results[index]?.executed === false && results[index]?.result.error === "not-started") {
          results[index] = failed(call, "[已中止] 本轮已停止，工具未执行", "aborted");
          skipped += 1;
        }
      }
      continue;
    }
    const tasks = group.map((call) => async (): Promise<BatchToolResult> => {
      const startedAt = now();
      let result: { ok: boolean; content: string; error?: string };
      try {
        result = await opts.execute(call);
      } catch (err) {
        result = { ok: false, content: "", error: err instanceof Error ? err.message : String(err) };
      }
      const entry: BatchToolResult = { call, result, durationMs: Math.max(0, now() - startedAt), executed: true };
      completionOrder.push(call.id);
      try {
        opts.onResult?.(entry);
      } catch {
        // 观察者异常不影响批执行
      }
      return entry;
    });
    const settled = await runPool(tasks, Math.min(maxParallel, group.length));
    for (const entry of settled) {
      const index = indexOf.get(entry.call.id);
      if (index !== undefined) results[index] = entry;
    }
  }

  if (isAborted(opts.signal)) aborted = true;
  return { results, completionOrder, skipped, aborted };
}
