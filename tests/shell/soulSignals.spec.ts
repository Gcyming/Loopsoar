/**
 * 建议信号源（壳层）：读不到就当没有。
 *
 * 这一层的唯一职责是「不让提醒变成坑」：store 还没建好、读失败、字段是坏的，
 * 都必须安静地退化成"没有信号"，而不是把正在跑的任务打断。
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  __resetSoulSignalsForTests,
  installSoulSignals,
  installSoulSignalsFrom,
  readSoulSignals,
} from "../../packages/shell/src/main/soulSignals.ts";

afterEach(() => {
  __resetSoulSignalsForTests();
});

describe("readSoulSignals", () => {
  it("没安装 → 空对象（等于一条建议都不出）", () => {
    expect(readSoulSignals()).toEqual({});
  });

  it("安装后读真实计数", () => {
    installSoulSignals({
      ruleCandidateCount: () => 5,
      memoryMergeableCount: () => 2,
      skillCandidateCount: () => 4,
      oldestCandidateDays: () => 9,
    });
    expect(readSoulSignals()).toEqual({
      ruleCandidates: 5,
      memoryMergeable: 2,
      skillCandidates: 4,
      ruleOldestDays: 9,
    });
  });

  it("某个信号抛错 → 只丢那一个，其余照常", () => {
    installSoulSignals({
      ruleCandidateCount: () => {
        throw new Error("store 坏了");
      },
      memoryMergeableCount: () => 3,
    });
    const signals = readSoulSignals();
    expect(signals.ruleCandidates).toBeUndefined();
    expect(signals.memoryMergeable).toBe(3);
  });

  it("负数/NaN 当成没有（坏数据不该变成负数提醒）", () => {
    installSoulSignals({ ruleCandidateCount: () => Number.NaN, memoryMergeableCount: () => -5 });
    const signals = readSoulSignals();
    expect(signals.ruleCandidates).toBeUndefined();
    expect(signals.memoryMergeable).toBeUndefined();
  });

  it("重复安装以最后一次为准（组合根重载不会留下旧源）", () => {
    installSoulSignals({ ruleCandidateCount: () => 1 });
    installSoulSignals({ ruleCandidateCount: () => 7 });
    expect(readSoulSignals().ruleCandidates).toBe(7);
  });

  it("没有候选时积压天数不塞进信号（null = 不提，不是 0 天）", () => {
    installSoulSignals({ oldestCandidateDays: () => null as unknown as number });
    expect(readSoulSignals().ruleOldestDays).toBeUndefined();
  });
});
describe("installSoulSignalsFrom：四个信号都真的接上了", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const now = 1_800_000_000_000;

  it("规则候选 / 技能草稿 / 记忆重复 / 积压天数一次装好", () => {
    installSoulSignalsFrom({
      rules: { list: () => [{ createdAt: now - 9 * DAY }, { createdAt: now - 2 * DAY }] },
      skills: {
        list: () => [
          { frontmatter: { tags: ["auto-candidate"] } },
          { frontmatter: { tags: ["auto-candidate"] } },
          { frontmatter: { tags: ["manual"] } },
        ],
      },
      memory: { reviewCandidates: () => [
        { id: "a", content: "一条重复的记忆条目内容", status: "active", category: "fact", tags: [], importance: 5, timestamp: 0, lastAccessed: 0, links: [], backlinks: [], repeated: 0, layer: "semantic", accessCount: 0, confidence: 1, source: "tool", workspaceId: "w", mergeTrail: [] },
        { id: "b", content: "一条重复的记忆条目内容", status: "active", category: "fact", tags: [], importance: 5, timestamp: 0, lastAccessed: 0, links: [], backlinks: [], repeated: 0, layer: "semantic", accessCount: 0, confidence: 1, source: "tool", workspaceId: "w", mergeTrail: [] },
      ] },
      now: () => now,
    });
    expect(readSoulSignals()).toEqual({
      ruleCandidates: 2,
      skillCandidates: 2,
      memoryMergeable: 2,
      // 用最早那条算：9 天前 → 9 天。不假装知道"上次整理时间"。
      ruleOldestDays: 9,
    });
  });

  it("没有候选时积压天数是 null → 不塞进信号（不是 0 天）", () => {
    installSoulSignalsFrom({ rules: { list: () => [] }, now: () => now });
    expect(readSoulSignals().ruleOldestDays).toBeUndefined();
    expect(readSoulSignals().ruleCandidates).toBe(0);
  });

  it("候选没有 createdAt → 积压天数不知道，不编一个 0", () => {
    installSoulSignalsFrom({ rules: { list: () => [{}] }, now: () => now });
    expect(readSoulSignals().ruleOldestDays).toBeUndefined();
  });

  it("缺口账本的条目数会变成建议信号（欠着几个问题）", () => {
    installSoulSignalsFrom({
      gaps: { ledger: () => ({ entries: [{ term: "甲" }, { term: "乙" }, { term: "丙" }] }) },
    });
    expect(readSoulSignals().gapBacklog).toBe(3);
  });

  it("只装一部分也不报错（组合根按需注入）", () => {
    installSoulSignalsFrom({ skills: { list: () => [] } });
    expect(readSoulSignals()).toEqual({ skillCandidates: 0 });
  });
});
