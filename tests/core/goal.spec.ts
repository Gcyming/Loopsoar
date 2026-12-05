/**
 * 目标循环（engine/goal）：自己接着干，但绝不空转。
 *
 * 停止条件是内核能力，所以这里逐条钉：
 *   · 完成 > 预算 > 阻塞 > 无进展 > 轮次上限（优先级不能乱，否则"做完了"会被报成"预算耗尽"）；
 *   · 中止不算失败，且发生在轮次开始前就不再开新轮；
 *   · 连续无进展到阈值即停（防止无人值守时空转烧额度）。
 */
import { describe, expect, it } from "vitest";
import { GoalRunner, type GoalRoundResult } from "../../packages/core/src/engine/goal.ts";

function scripted(results: GoalRoundResult[], onRound?: (round: number) => void) {
  let index = 0;
  return async (state: { round: number; objective: string }): Promise<GoalRoundResult> => {
    onRound?.(state.round);
    const next = results[index++] ?? { progressed: false };
    return next;
  };
}

describe("GoalRunner：停止条件", () => {
  it("模型声明完成即停（不继续烧轮次）", async () => {
    const goal = new GoalRunner({ objective: "改 README", maxRounds: 10 });
    const outcome = await goal.run(scripted([{ progressed: true }, { progressed: true, completed: true }, { progressed: true }]));
    expect(outcome.reason).toBe("completed");
    expect(outcome.rounds).toBe(2);
  });

  it("完成优先于预算：做完了不会因为刚好超预算报成 budget", async () => {
    const goal = new GoalRunner({ objective: "x", maxRounds: 5, tokenBudget: 100 });
    const outcome = await goal.run(scripted([{ progressed: true, tokens: 500, completed: true }]));
    expect(outcome.reason).toBe("completed");
  });

  it("预算用尽即停", async () => {
    const goal = new GoalRunner({ objective: "x", maxRounds: 5, tokenBudget: 100 });
    const outcome = await goal.run(scripted([{ progressed: true, tokens: 60 }, { progressed: true, tokens: 60 }]));
    expect(outcome.reason).toBe("budget");
    expect(outcome.totalTokens).toBe(120);
  });

  it("被阻塞时立刻停，并带出阻塞原因", async () => {
    const goal = new GoalRunner({ objective: "x" });
    const outcome = await goal.run(scripted([{ progressed: false, blockedReason: "需要用户登录" }]));
    expect(outcome.reason).toBe("blocked");
    expect(outcome.note).toContain("需要用户登录");
  });

  it("连续无进展达阈值即停（有进展会清零）", async () => {
    const goal = new GoalRunner({ objective: "x", maxRounds: 10, noProgressRounds: 2 });
    const outcome = await goal.run(scripted([{ progressed: false }, { progressed: true }, { progressed: false }, { progressed: false }]));
    expect(outcome.reason).toBe("no-progress");
    expect(outcome.rounds).toBe(4);
  });

  it("跑到轮次上限仍未完成 → max-rounds（不假装完成）", async () => {
    const goal = new GoalRunner({ objective: "x", maxRounds: 3 });
    const outcome = await goal.run(scripted([{ progressed: true }, { progressed: true }, { progressed: true }, { progressed: true }]));
    expect(outcome.reason).toBe("max-rounds");
    expect(outcome.rounds).toBe(3);
  });

  it("单轮抛错 → error，且保留已跑轮次的历史", async () => {
    const goal = new GoalRunner({ objective: "x", maxRounds: 5 });
    let count = 0;
    const outcome = await goal.run(async () => {
      count += 1;
      if (count === 2) throw new Error("上游 500");
      return { progressed: true };
    });
    expect(outcome.reason).toBe("error");
    expect(outcome.note).toContain("上游 500");
    expect(outcome.history).toHaveLength(1);
  });
});

describe("GoalRunner：中止与外部控制", () => {
  it("signal 已中止 → 一轮都不跑", async () => {
    const controller = new AbortController();
    controller.abort();
    const goal = new GoalRunner({ objective: "x", maxRounds: 5, signal: controller.signal });
    let calls = 0;
    const outcome = await goal.run(async () => {
      calls += 1;
      return { progressed: true };
    });
    expect(outcome.reason).toBe("aborted");
    expect(calls).toBe(0);
  });

  it("轮次之间中止 → 不再开新轮，且不是 error", async () => {
    const controller = new AbortController();
    const goal = new GoalRunner({ objective: "x", maxRounds: 5, signal: controller.signal });
    const outcome = await goal.run(async (state) => {
      if (state.round === 2) controller.abort();
      return { progressed: true };
    });
    expect(outcome.reason).toBe("aborted");
    expect(outcome.rounds).toBe(2);
  });

  it("nextInstruction 返回 null → 调用方声明无需继续（completed）", async () => {
    const goal = new GoalRunner({ objective: "x", maxRounds: 5, nextInstruction: () => null });
    const outcome = await goal.run(scripted([{ progressed: true }]));
    expect(outcome.reason).toBe("completed");
    expect(outcome.rounds).toBe(0);
  });

  it("每轮拿到当前轮次与目标（提示词可据此递进）", async () => {
    const seen: Array<{ round: number; objective: string }> = [];
    const goal = new GoalRunner({ objective: "把 A 改成 B", maxRounds: 3 });
    await goal.run(async (state) => {
      seen.push({ ...state });
      return { progressed: true, completed: true };
    });
    expect(seen[0]).toEqual({ round: 1, objective: "把 A 改成 B" });
  });

  it("空目标直接拒绝（空目标会退化成无限循环）", () => {
    expect(() => new GoalRunner({ objective: "   " })).toThrow(/目标不能为空/);
  });

  it("事件按 start → round* → stop 的顺序上报", async () => {
    const events: string[] = [];
    const goal = new GoalRunner({ objective: "x", maxRounds: 3, onEvent: (e) => events.push(`${e.type}@${e.round}`) });
    await goal.run(scripted([{ progressed: true }, { progressed: true, completed: true }]));
    expect(events).toEqual(["goal/start@0", "goal/round@1", "goal/round@2", "goal/stop@2"]);
  });

  it("事件回调抛错不影响推进", async () => {
    const goal = new GoalRunner({
      objective: "x",
      maxRounds: 2,
      onEvent: () => {
        throw new Error("listener boom");
      },
    });
    const outcome = await goal.run(scripted([{ progressed: true, completed: true }]));
    expect(outcome.reason).toBe("completed");
  });
});
