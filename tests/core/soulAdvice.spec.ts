/**
 * 器魂的「建议」环节：说完就走，绝不接管。
 *
 * 守的是用户的定调（m02228）：管家不越俎代庖——她只提醒，做不做由 Agent/用户定。
 * 所以这里验的是三条：① 默认一个字都不说；② 阈值不够就不提；③ 一次最多三条、去重。
 */
import { describe, expect, it } from "vitest";
import {
  ADVICE_MAX_ITEMS,
  ADVICE_THRESHOLDS,
  decideAdvice,
  dedupeAdvice,
  renderAdvice,
} from "../../packages/core/src/soul/advice.ts";

describe("decideAdvice：默认什么都不说", () => {
  it("空信号 → 空数组（这是默认行为，不是缺省失败）", () => {
    expect(decideAdvice({})).toEqual([]);
  });

  it("信号都在阈值以下 → 仍不提（不提没用的事）", () => {
    const items = decideAdvice({
      ruleCandidates: ADVICE_THRESHOLDS.ruleCandidates - 1,
      memoryMergeable: ADVICE_THRESHOLDS.memoryMergeable - 1,
      skillCandidates: ADVICE_THRESHOLDS.skillCandidates - 1,
      contextRatio: ADVICE_THRESHOLDS.contextRatio - 0.05,
    });
    expect(items).toEqual([]);
  });

  it("达到阈值才提，且文案里带具体数字（能核对）", () => {
    const items = decideAdvice({ ruleCandidates: ADVICE_THRESHOLDS.ruleCandidates });
    expect(items).toHaveLength(1);
    expect(items[0]?.kind).toBe("rules");
    expect(items[0]?.text).toContain(String(ADVICE_THRESHOLDS.ruleCandidates));
  });

  it("欠着的问题太少 → 不提（一两个属正常求知，不值得当件事说）", () => {
    expect(decideAdvice({ gapBacklog: ADVICE_THRESHOLDS.gapBacklog - 1 })).toEqual([]);
  });

  it("欠着的问题够多 → 提一句，但明确「不是就别为它改道」", () => {
    const items = decideAdvice({ gapBacklog: ADVICE_THRESHOLDS.gapBacklog });
    expect(items[0]?.kind).toBe("quest");
    expect(items[0]?.text).toContain(String(ADVICE_THRESHOLDS.gapBacklog));
    // 关键：不能变成"现在就去查"的指令（那就是越权）。
    expect(items[0]?.text).toContain("不是就别为它改道");
  });

  it("积压天数用「最早那条」而不是「距上次整理」（后者没记录过，编出来就是假的）", () => {
    const before = decideAdvice({ ruleOldestDays: ADVICE_THRESHOLDS.ruleOldestDays - 1 });
    const after = decideAdvice({ ruleOldestDays: ADVICE_THRESHOLDS.ruleOldestDays + 2 });
    expect(before).toEqual([]);
    expect(after).toHaveLength(1);
    expect(after[0]?.key).toBe("rules-stale");
    expect(after[0]?.text).toContain("最早一条");
    // 文案里不能出现"距上次整理"——那个时间我们从来没记录过。
    expect(after[0]?.text).not.toContain("上次整理");
  });
});

describe("decideAdvice：排序与截断", () => {
  it("全部超阈值时最多给三条（多了就是噪音）", () => {
    const items = decideAdvice({
      ruleCandidates: 99,
      memoryMergeable: 99,
      skillCandidates: 99,
      contextRatio: 0.99,
      daysSinceHousekeeping: 99,
    });
    expect(items).toHaveLength(ADVICE_MAX_ITEMS);
  });

  it("按优先级降序：上下文快满 > 规则积压 > 记忆重复", () => {
    const items = decideAdvice({ ruleCandidates: 99, memoryMergeable: 99, contextRatio: 0.99, skillCandidates: 0 });
    expect(items[0]?.kind).toBe("context");
    expect(items.map((item) => item.kind)).toEqual(["context", "rules", "memory"]);
    expect(items.map((item) => item.priority)).toEqual(
      [...items.map((item) => item.priority)].sort((a, b) => b - a),
    );
  });

  it("每条都有唯一 key（去重要用）", () => {
    const items = decideAdvice({ ruleCandidates: 9, memoryMergeable: 9, skillCandidates: 9, contextRatio: 0.99 });
    expect(new Set(items.map((item) => item.key)).size).toBe(items.length);
  });
});

describe("dedupeAdvice", () => {
  it("已说过的 key 不再出现（同一件事只说一次）", () => {
    const items = decideAdvice({ ruleCandidates: 9, memoryMergeable: 9 });
    const seen = new Set([items[0]!.key]);
    expect(dedupeAdvice(items, seen).map((item) => item.key)).not.toContain(items[0]!.key);
  });

  it("输入里的重复 key 也只剩一条（provider 可能返回重复）", () => {
    const one = { kind: "rules" as const, key: "rules", priority: 10, text: "a" };
    const dup = { kind: "rules" as const, key: "rules", priority: 9, text: "b" };
    expect(dedupeAdvice([one, dup], new Set())).toHaveLength(1);
  });
});

describe("renderAdvice：必须说清「这不是指令」", () => {
  it("空数组 → 空串（不注入空段落）", () => {
    expect(renderAdvice([])).toBe("");
  });

  it("开头就声明是背景提醒、不是指令、可以忽略", () => {
    const text = renderAdvice([{ kind: "rules", key: "rules", priority: 10, text: "有 3 条规则候选" }]);
    expect(text).toContain("不是指令");
    expect(text).toContain("忽略");
    expect(text).toContain("有 3 条规则候选");
  });

  it("多条各占一行（模型更不容易当成一句话堆叠成的任务）", () => {
    const text = renderAdvice([
      { kind: "rules", key: "rules", priority: 10, text: "A" },
      { kind: "memory", key: "memory", priority: 9, text: "B" },
    ]);
    expect(text.split("\n").filter((line) => line.startsWith("· ")).length).toBe(2);
    // 每条都要能被单独引用：拼成一句话时模型分不清哪条重要。
    expect(text).toContain("· A");
    expect(text).toContain("· B");
  });
});
