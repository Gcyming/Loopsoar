/**
 * 会话树：只追加、分支不丢、回滚可逆、快照可恢复。
 *
 * 这些用例钉的是「历史是资产」：
 *   · 分支只是移动指针，原分支条目一字不动；
 *   · 回滚是一条新条目（context-edit），原文仍可取回；
 *   · 投影只走当前路径（分支互不污染）；
 *   · 快照往返后条目与活动叶子逐字一致（崩溃恢复/换端的前提）。
 */
import { describe, expect, it } from "vitest";
import { SessionTree } from "../../packages/core/src/engine/sessionTree.ts";

function make() {
  let t = 1000;
  return new SessionTree({ sessionId: "s1", now: () => (t += 10) });
}

describe("SessionTree：追加与投影", () => {
  it("消息按路径投影，元数据（usage/label/model-change）不进消息", () => {
    const tree = make();
    tree.appendMessage({ role: "user", content: "你好" });
    tree.appendMessage({ role: "assistant", content: "在" });
    tree.appendModelChange("deepseek", "deepseek-chat");
    tree.appendUsage({ rounds: 1, toolCalls: 0, totalTokens: 12, wallClockMs: 5 }, "done");
    tree.appendLabel("第一次对话");
    expect(tree.replay()).toEqual([
      { role: "user", content: "你好" },
      { role: "assistant", content: "在" },
    ]);
  });

  it("compaction 变成一条 system 纪要（位置保持在路径上的原位置）", () => {
    const tree = make();
    tree.appendMessage({ role: "user", content: "早期" });
    tree.appendCompaction({ summary: "## 纪要\n- 用户想做 A", coverIds: [], beforeTokens: 100, afterTokens: 20 });
    tree.appendMessage({ role: "user", content: "最近" });
    expect(tree.replay()).toEqual([
      { role: "user", content: "早期" },
      { role: "system", content: "## 纪要\n- 用户想做 A" },
      { role: "user", content: "最近" },
    ]);
  });

  it("entry id 重复直接拒绝（树不能有两个同名节点）", () => {
    const tree = make();
    tree.appendMessage({ role: "user", content: "a" });
    expect(() => tree.appendMessage({ role: "user", content: "b" }, "root")).not.toThrow();
    const first = tree.all()[0]!;
    expect(() => tree.append({ ...first } as never)).toThrow(/重复/);
  });
});

describe("SessionTree：分支", () => {
  it("branchTo 后新消息挂到旧节点下，原分支保留且两条叶子都在", () => {
    const tree = make();
    const a = tree.appendMessage({ role: "user", content: "问题" });
    const b = tree.appendMessage({ role: "assistant", content: "答案 A" });
    tree.branchTo(a.id);
    const c = tree.appendMessage({ role: "user", content: "换个问法" });
    const d = tree.appendMessage({ role: "assistant", content: "答案 B" });

    expect(tree.replay().map((m) => m.content)).toEqual(["问题", "换个问法", "答案 B"]);
    const leaves = tree.leaves();
    expect(leaves).toContain(b.id);
    expect(leaves).toContain(d.id);
    // 两个分支互不影响
    tree.branchTo(b.id);
    expect(tree.replay().map((m) => m.content)).toEqual(["问题", "答案 A"]);
  });

  it("branchTo 不存在的条目直接抛错（不静默落到根）", () => {
    const tree = make();
    expect(() => tree.branchTo("nope")).toThrow(/不存在/);
  });
});

describe("SessionTree：回滚可逆", () => {
  it("context-edit 替换内容但不删除原文", () => {
    const tree = make();
    const msg = tree.appendMessage({ role: "assistant", content: "错误的答案" });
    tree.appendContextEdit(msg.id, { content: "更正后的答案" });
    expect(tree.replay().map((m) => m.content)).toEqual(["更正后的答案"]);
    // 原文仍可取回（这就是"可逆"）
    expect((tree.entryById(msg.id) as { message: { content: string } }).message.content).toBe("错误的答案");
  });

  it("replacement=null 表示从上下文移除，原文仍在树里", () => {
    const tree = make();
    const a = tree.appendMessage({ role: "user", content: "敏感内容" });
    tree.appendMessage({ role: "assistant", content: "收到" });
    tree.appendContextEdit(a.id, null, "用户要求删除");
    expect(tree.replay().map((m) => m.content)).toEqual(["收到"]);
    expect(tree.entryById(a.id)).toBeTruthy();
  });

  it("改写不存在的条目直接抛错", () => {
    const tree = make();
    expect(() => tree.appendContextEdit("nope", { content: "x" })).toThrow(/不存在/);
  });

  it("同一目标多次改写：最后一次生效（顺序确定）", () => {
    const tree = make();
    const a = tree.appendMessage({ role: "user", content: "v0" });
    tree.appendContextEdit(a.id, { content: "v1" });
    tree.appendContextEdit(a.id, { content: "v2" });
    expect(tree.replay()[0]?.content).toBe("v2");
  });
});

describe("SessionTree：快照往返", () => {
  it("fromSnapshot 后条目、活动叶子、投影逐字一致", () => {
    const tree = make();
    tree.appendMessage({ role: "user", content: "a" });
    const b = tree.appendMessage({ role: "assistant", content: "b" });
    tree.branchTo(b.id);
    tree.appendMessage({ role: "user", content: "c" });

    const snap = tree.snapshot();
    const restored = SessionTree.fromSnapshot(JSON.parse(JSON.stringify(snap)));
    expect(restored.leaf()).toBe(tree.leaf());
    expect(restored.replay()).toEqual(tree.replay());
    expect(restored.all().map((entry) => entry.id)).toEqual(tree.all().map((entry) => entry.id));
    // 恢复后继续写不冲突（id 生成器接着走）
    const next = restored.appendMessage({ role: "assistant", content: "d" });
    expect(tree.entryById(next.id)).toBeUndefined();
  });

  it("快照是纯数据（可 JSON 序列化，不含函数）", () => {
    const tree = make();
    tree.appendMessage({ role: "user", content: "a" });
    expect(() => JSON.stringify(tree.snapshot())).not.toThrow();
  });
});
