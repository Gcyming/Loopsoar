/**
 * 循环策略（纯逻辑，从 tool_loop 抽出的可测单元）。
 *
 * 为什么抽出来：
 *   `runToolLoop` 现在同时承担「编排」和「策略」两件事，30+ 个选项互相耦合，
 *   单测只能整轮跑一遍才知道防循环生效没有。策略一旦独立，就能直接钉住边界值：
 *   第几次重复开始警告、第几次停下、几轮无进度算死循环。
 *
 * 三条不可动摇的语义（与抽出前逐字一致）：
 *   · 重复调用**从第 2 次开始**才是"重复"（第一次是正常调用）；
 *   · 达到 warn 阈值只追加提示、不阻断；达到 stop 阈值立即停止（防烧额度）；
 *   · 只有「有文本进展」或「有工具成功」才算进度；工具失败不算（否则失败重试会掩盖死循环）。
 */

/** 防循环阈值：warn 追加提示，stop 直接停止。 */
export interface RepeatGuardOptions {
  /** 相同名称+参数第几次开始提示（默认 5）。 */
  warnAt?: number;
  /** 相同名称+参数第几次停止（默认 30）。 */
  stopAt?: number;
}

export interface RepeatNote {
  /** 这是第几次（1 = 第一次调用）。 */
  count: number;
  /** 是否应追加"别重复了"的提示。 */
  warn: boolean;
  /** 是否应立刻停止本轮。 */
  stop: boolean;
}

/**
 * 稳定序列化参数（对象键排序、忽略 undefined/function/symbol、不劈开共享引用）。
 *
 * 为什么不用 JSON.stringify 原样：模型返回的 JSON 参数键顺序不稳定
 * （`{a:1,b:2}` 与 `{b:2,a:1}` 语义相同），直接序列化会漏判同一调用。
 * 循环引用/无法序列化时抛错，由调用方退化为按名称计数。
 */
export function canonicalizeArgs(args: unknown): string {
  const sortValue = (value: unknown, seen: WeakSet<object>): unknown => {
    if (value === null) return null;
    if (typeof value !== "object") {
      if (typeof value === "number" && !Number.isFinite(value)) return String(value);
      if (typeof value === "bigint") return value.toString();
      if (typeof value === "undefined" || typeof value === "function" || typeof value === "symbol") return undefined;
      return value;
    }
    if (seen.has(value)) throw new Error("circular-args");
    if (value instanceof Date) return value.toISOString();
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        return value.map((item) => {
          const sorted = sortValue(item, seen);
          return sorted === undefined ? null : sorted;
        });
      }
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(value as Record<string, unknown>).sort()) {
        const sorted = sortValue((value as Record<string, unknown>)[key], seen);
        if (sorted !== undefined) out[key] = sorted;
      }
      return out;
    } finally {
      seen.delete(value);
    }
  };
  const normalized = args === undefined ? {} : args;
  return JSON.stringify(sortValue(normalized, new WeakSet<object>()));
}

/**
 * 相同工具 + 相同参数的去重计数。
 *
 * 为什么要按「名称 + 参数」而不是只按名称：同一工具换参数是正常探索
 * （读不同文件、点不同按钮），只按名称会把正常任务误判成死循环。
 */
export class RepeatGuard {
  private readonly counts = new Map<string, number>();
  private readonly warnAt: number;
  private readonly stopAt: number;

  constructor(opts: RepeatGuardOptions = {}) {
    const warn = Math.max(2, Math.floor(opts.warnAt ?? 5));
    this.warnAt = warn;
    this.stopAt = Math.max(warn + 1, Math.floor(opts.stopAt ?? 30));
  }

  /**
   * 计数键：名称 + 稳定序列化的参数。
   * 序列化失败（循环引用/大对象）时退化为按名称计数——宁可多提示，也不漏判死循环；
   * note 与 countOf 必须共用同一个键函数，否则「记了但查不到」。
   */
  private keyOf(name: string, args: unknown): string {
    try {
      return `${name}:${canonicalizeArgs(args)}`;
    } catch {
      return `${name}:<unserializable>`;
    }
  }

  /** 记一次调用并返回判定（不修改调用方数据）。 */
  note(name: string, args: unknown): RepeatNote {
    const key = this.keyOf(name, args);
    const previous = this.counts.get(key) ?? 0;
    const count = previous + 1;
    this.counts.set(key, count);
    return {
      count,
      // 第一次不算重复；从第二次起、达到阈值才提示（与旧实现一致）。
      warn: count >= this.warnAt && previous > 0,
      stop: count >= this.stopAt,
    };
  }

  /** 当前某个调用的次数（诊断/测试用）。 */
  countOf(name: string, args: unknown): number {
    return this.counts.get(this.keyOf(name, args)) ?? 0;
  }

  reset(): void {
    this.counts.clear();
  }
}

/**
 * 工具调用 ID 注册表（一次 run 内唯一）。
 *
 * 模型流里常见的异常：缺失 id、同一轮多个工具调用共用同一个 id、
 * 或每轮复用同一 id。直接透传会让 assistant.tool_calls 与 tool 消息、
 * 以及 UI 工具卡片按 id 配对时互相覆盖。这里对空/重复 id 现场生成稳定唯一 id，
 * 并记入 used，保证后续 assistant/tool 消息使用同一（规范化后的）id。
 */
export class ToolCallIdRegistry {
  private readonly used = new Set<string>();

  reserve(rawId: unknown, round: number, index: number): string {
    const trimmed = typeof rawId === "string" ? rawId.trim() : "";
    if (trimmed && !this.used.has(trimmed)) {
      this.used.add(trimmed);
      return trimmed;
    }
    let attempt = 0;
    let candidate = `call_r${round}_${index}`;
    while (this.used.has(candidate)) {
      attempt += 1;
      candidate = `call_r${round}_${index}_${attempt}`;
    }
    this.used.add(candidate);
    return candidate;
  }
}

/**
 * 无进度检测。
 *
 * 语义：一轮里既没有文本进展、也没有工具成功 → 记一次空转；达到阈值判定死循环。
 * 调用方负责在「有进展」时调 `progress()`（会清零）。
 */
export class NoProgressTracker {
  private streak = 0;
  private readonly threshold: number;

  constructor(threshold = 5) {
    this.threshold = Math.max(1, Math.floor(threshold));
  }

  progress(): void {
    this.streak = 0;
  }

  /** 记一轮空转，返回当前连续空转轮数。 */
  idle(): number {
    this.streak += 1;
    return this.streak;
  }

  streakCount(): number {
    return this.streak;
  }

  /** 是否已达到"判定死循环"的阈值。 */
  exceeded(): boolean {
    return this.streak >= this.threshold;
  }

  limit(): number {
    return this.threshold;
  }
}
