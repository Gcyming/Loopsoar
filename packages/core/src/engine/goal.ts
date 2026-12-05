/**
 * 目标循环（Goal）：让 agent「自己接着干」，而不是每轮都要人再催一次。
 *
 * 为什么这是内核能力而不是 UI 功能（Codex / DSH / T3 的做法一致）：
 *   长任务（读 20 个页面、跑 3 次构建、写完再自测）几乎必然跨多次模型调用。
 *   若"继续"由用户点，实际体验就是「每做一步停一下」；若由 UI 自己循环调用，
 *   停止条件就散落在 UI 里，且后台/headless/移动端各写一套。
 *   所以：**目标、轮次预算、停止条件的判定必须在内核里**，UI 只显示进度与暂停。
 *
 * 三条硬语义：
 *   ① 停止条件必须可解释：每次结束都给出 reason（完成/预算/无进展/被中止/被阻塞）；
 *   ② **一轮都不许"白跑"**：连续无进展达阈值即停（防止空转烧额度）；
 *   ③ 人随时可以打断：signal 优先级最高，且中止不算失败（不写"任务失败"）。
 *
 * 纯逻辑：真正跑一轮的函数由调用方注入（ChatService / headless 都能用）。
 */
import type { KernelEventType } from "./events.js";

export type GoalStopReason =
  | "completed"
  | "max-rounds"
  | "no-progress"
  | "aborted"
  | "blocked"
  | "budget"
  | "error";

export interface GoalRoundResult {
  /** 本轮是否产生了实质进展（新内容/工具成功/文件变化）。 */
  progressed: boolean;
  /** 本轮结束后目标是否已达成。 */
  completed?: boolean;
  /** 需要人介入的阻塞原因（权限被拒、缺信息、需要用户选择）。 */
  blockedReason?: string;
  /** 本轮消耗的 token（用于预算闸）。 */
  tokens?: number;
  /** 本轮结束时模型/引擎给的说明（进时间线）。 */
  note?: string;
}

export interface GoalOptions {
  /** 目标描述（进每轮提示与事件）。 */
  objective: string;
  /** 最多跑几轮（默认 12；硬上限 100）。 */
  maxRounds?: number;
  /** 连续无进展多少轮后停（默认 2）。 */
  noProgressRounds?: number;
  /** 总 token 预算（到达即停，缺省不限）。 */
  tokenBudget?: number;
  /** 每轮开始前调用（可注入"这一轮该做什么"的提示）；返回 null 表示不再继续。 */
  nextInstruction?: (state: { round: number; objective: string }) => string | null;
  /** 事件上报（可选）：宿主据此写进事件日志/时间线。 */
  onEvent?: (event: { type: "goal/start" | "goal/round" | "goal/stop"; round: number; reason?: GoalStopReason; note?: string }) => void;
  /** 外部中止。 */
  signal?: AbortSignal;
}

export interface GoalOutcome {
  reason: GoalStopReason;
  rounds: number;
  /** 实际跑过的轮次结果（按顺序）。 */
  history: GoalRoundResult[];
  totalTokens: number;
  /** 人读说明（直接进时间线/工具结果）。 */
  note: string;
}

export interface GoalState {
  round: number;
  objective: string;
}

/**
 * 目标执行器。
 *
 * 用法：
 *   const goal = new GoalRunner({ objective: "把 README 改成中文版", maxRounds: 6 });
 *   const outcome = await goal.run(async (state) => {
 *     const r = await chat.stream({ message: state.objective + "（第 " + state.round + " 轮）" });
 *     return { progressed: r.status === "done", completed: /已完成/.test(r.finalText) };
 *   });
 */
export class GoalRunner {
  private readonly opts: Required<Pick<GoalOptions, "objective" | "maxRounds" | "noProgressRounds">> & GoalOptions;

  constructor(options: GoalOptions) {
    const objective = (options.objective ?? "").trim();
    if (!objective) throw new Error("目标不能为空（空目标会退化成无限循环）");
    this.opts = {
      ...options,
      objective,
      maxRounds: Math.max(1, Math.min(100, Math.floor(options.maxRounds ?? 12))),
      noProgressRounds: Math.max(1, Math.floor(options.noProgressRounds ?? 2)),
    };
  }

  /** 当前状态（UI 显示"第 N 轮 / 目标"）。 */
  state(round: number): GoalState {
    return { round, objective: this.opts.objective };
  }

  /**
   * 跑目标，直到出现停止条件。
   *
   * @param step 跑一轮；由调用方实现（真实 ChatService / headless / 测试替身皆可）。
   */
  async run(step: (state: GoalState) => Promise<GoalRoundResult>): Promise<GoalOutcome> {
    const history: GoalRoundResult[] = [];
    let idle = 0;
    let totalTokens = 0;
    const stop = (reason: GoalStopReason, note: string, round: number): GoalOutcome => {
      this.emit({ type: "goal/stop", round, reason, note });
      return { reason, rounds: history.length, history, totalTokens, note };
    };

    this.emit({ type: "goal/start", round: 0, note: this.opts.objective });
    for (let round = 1; round <= this.opts.maxRounds; round += 1) {
      // ① 中止优先：人点了停止就不再开新一轮（中止不是失败）。
      if (this.opts.signal?.aborted) {
        return stop("aborted", `目标已停止（第 ${round} 轮开始前收到中止）`, round);
      }
      // ② 每轮开始前允许调用方改写/放弃这一轮（返回 null = 不再继续）。
      const instruction = this.opts.nextInstruction?.(this.state(round));
      if (instruction === null) {
        return stop("completed", `目标已结束（第 ${round} 轮前调用方声明无需继续）`, round);
      }

      let result: GoalRoundResult;
      try {
        result = await step(this.state(round));
      } catch (err) {
        return stop("error", `第 ${round} 轮异常：${err instanceof Error ? err.message : String(err)}`, round);
      }
      history.push(result);
      totalTokens += Math.max(0, result.tokens ?? 0);
      this.emit({ type: "goal/round", round, note: result.note });

      // ③ 完成优先于预算：已经做完就不该因为"刚好超预算"报成预算停。
      if (result.completed) return stop("completed", result.note ?? `目标在第 ${round} 轮完成`, round);
      if (result.blockedReason) return stop("blocked", `第 ${round} 轮被阻塞：${result.blockedReason}`, round);
      if (typeof this.opts.tokenBudget === "number" && totalTokens >= this.opts.tokenBudget) {
        return stop("budget", `Token 预算已用尽（${totalTokens}/${this.opts.tokenBudget}）`, round);
      }
      // ④ 无进展计数：progressed=false 才累加；有进展立刻清零（失败重试不算进展）。
      idle = result.progressed ? 0 : idle + 1;
      if (idle >= this.opts.noProgressRounds) {
        return stop("no-progress", `连续 ${idle} 轮没有实质进展，已停止（避免空转烧额度）`, round);
      }
    }
    return stop("max-rounds", `已达轮次上限 ${this.opts.maxRounds} 轮，目标未声明完成`, this.opts.maxRounds);
  }

  private emit(event: { type: "goal/start" | "goal/round" | "goal/stop"; round: number; reason?: GoalStopReason; note?: string }): void {
    try {
      this.opts.onEvent?.(event);
    } catch {
      // 观察者异常不影响目标推进
    }
  }
}

/** 目标事件 → 内核事件类型（宿主写 EventLog 时用；映射保持单一产地）。 */
export const GOAL_EVENT_MAP: Readonly<Record<string, KernelEventType>> = {
  "goal/start": "progress",
  "goal/round": "progress",
  "goal/stop": "progress",
};
