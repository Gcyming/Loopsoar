/**
 * 记忆重复检测：确定性、可解释、宁漏不误。
 *
 * 为什么这些用例重要：错合并会把两条独立事实永久粘成一条，
 * 比"多提醒一次"贵得多。所以每条用例都在守一个**不该被合**的边界。
 */
import { describe, expect, it } from "vitest";
import {
  countDuplicates,
  findDuplicateGroups,
  normalizeFactText,
} from "../../packages/core/src/memory/duplicates.ts";
import { createFact, type MemoryFact } from "../../packages/core/src/memory/fact.ts";

function fact(id: string, content: string, over: Partial<MemoryFact> = {}): MemoryFact {
  return { ...createFact({ id, content, category: "fact" }), ...over };
}

describe("normalizeFactText", () => {
  it("去空白/标点/大小写，让「看起来一样」的两种写法归一", () => {
    expect(normalizeFactText("读文件要先看大小。")).toBe(normalizeFactText("读文件 要先看大小"));
  });

  it("去掉列表序号前缀（模型常带 - / 1. 写记忆）", () => {
    expect(normalizeFactText("- 用户偏好中文")).toBe(normalizeFactText("用户偏好中文"));
    expect(normalizeFactText("1. 用户偏好中文")).toBe(normalizeFactText("用户偏好中文"));
  });
});

describe("findDuplicateGroups", () => {
  it("正文归一后相同 → 一组", () => {
    const groups = findDuplicateGroups([
      fact("a", "部署前必须先跑全量测试。"),
      fact("b", "部署前必须先跑全量测试"),
      fact("c", "完全不相关的一条记忆"),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.reason).toBe("same-content");
    expect(groups[0]?.ids).toEqual(["a", "b"]);
  });

  it("只有标题相同、正文完全不同 → 不合并（同标题可以说不同的事）", () => {
    const groups = findDuplicateGroups([
      fact("a", "第一条完全不同的正文内容在这里出现", { title: "项目约定" }),
      fact("b", "第二条也和上面那条毫无关系的正文", { title: "项目约定" }),
    ]);
    // same-title 分组仍会报告，但这是**提示去看**而不是自动合并的依据——
    // 所以这里断言它确实被单独成组，且带明确 reason，便于 UI 说明"仅标题相同"。
    expect(groups).toHaveLength(1);
    expect(groups[0]?.reason).toBe("same-title");
  });

  it("跨工作区不合并（A 项目的记忆不该被 B 项目吃掉）", () => {
    const groups = findDuplicateGroups([
      fact("a", "同一条内容在两个项目里都成立", { workspaceId: "w1" }),
      fact("b", "同一条内容在两个项目里都成立", { workspaceId: "w2" }),
    ]);
    expect(groups).toEqual([]);
  });

  it("跨 agent 不合并（同内容并存是有意的）", () => {
    const groups = findDuplicateGroups([
      fact("a", "同一个事实被两个 agent 各自记住", { agentId: "loopsoar" }),
      fact("b", "同一个事实被两个 agent 各自记住", { agentId: "helper" }),
    ]);
    expect(groups).toEqual([]);
  });

  it("已失效 / 非活跃条目不参与（否则数字虚高）", () => {
    const groups = findDuplicateGroups([
      fact("a", "一条已经被新事实取代的旧记忆"),
      fact("b", "一条已经被新事实取代的旧记忆", { invalidatedAt: Date.now() }),
      fact("c", "一条已经归档的旧记忆内容"),
      fact("d", "一条已经归档的旧记忆内容", { status: "archived" }),
    ]);
    expect(groups).toEqual([]);
  });

  it("太短的不算（「是」「OK」撞上纯属巧合）", () => {
    const groups = findDuplicateGroups([fact("a", "OK"), fact("b", "OK")]);
    expect(groups).toEqual([]);
  });

  it("正文与标题同时命中只报一次（不重复计数）", () => {
    const groups = findDuplicateGroups([
      fact("a", "完全一样的一条长内容是这一条", { title: "同样标题" }),
      fact("b", "完全一样的一条长内容是这一条", { title: "同样标题" }),
    ]);
    expect(groups).toHaveLength(1);
  });

  it("minGroup=3 时两条不成组", () => {
    const facts = [fact("a", "三条以上才算的同一句内容"), fact("b", "三条以上才算的同一句内容")];
    expect(findDuplicateGroups(facts, { minGroup: 3 })).toEqual([]);
  });

  it("limit 限制组数（一次给几十组用户无从下手）", () => {
    const facts: MemoryFact[] = [];
    for (let i = 0; i < 6; i++) {
      facts.push(fact("a" + i, "第" + i + "组重复内容的正文"));
      facts.push(fact("b" + i, "第" + i + "组重复内容的正文"));
    }
    expect(findDuplicateGroups(facts, { limit: 2 })).toHaveLength(2);
  });
});

describe("countDuplicates", () => {
  it("数的是条数不是组数（用户看到「N 条」）", () => {
    expect(
      countDuplicates([
        fact("a", "同一条内容出现三次的情况一"),
        fact("b", "同一条内容出现三次的情况一"),
        fact("c", "同一条内容出现三次的情况一"),
      ]),
    ).toBe(3);
  });

  it("没有重复 → 0（提醒阈值会因此不出）", () => {
    expect(countDuplicates([fact("a", "唯一的一条内容甲"), fact("b", "唯一的一条内容乙")])).toBe(0);
  });

  it("同样输入跑两次结果完全一致（可复现，不是随机的「好像重复」）", () => {
    const facts = [fact("a", "可复现性验证用的同一句内容"), fact("b", "可复现性验证用的同一句内容")];
    expect(countDuplicates(facts)).toBe(countDuplicates(facts));
  });
});
