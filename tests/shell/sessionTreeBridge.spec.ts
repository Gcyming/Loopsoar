/**
 * 会话树 ⇄ ChatService 桥：切分支立刻影响上下文，树为空时逐字回退线性历史。
 *
 * 这一层的关键是"渐进替换"：树没内容时行为必须与旧路径完全一致（老会话不能突然失忆），
 * 树有内容后 `getHistory` 必须跟随活动叶子（否则建了树却还在用数组）。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionTreeStore } from "../../packages/shell/src/main/sessionTreeStore.ts";
import { createSessionTreeBridge } from "../../packages/shell/src/main/sessionTreeBridge.ts";

let dir: string;
let trees: SessionTreeStore;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-bridge-"));
  trees = new SessionTreeStore({ dataDir: dir });
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function bridge(linear: Array<{ role: "user" | "assistant"; content: string; ts?: number }>, onError?: (w: string, e: unknown) => void) {
  return createSessionTreeBridge({
    trees,
    linear: () => linear,
    currentSessionId: () => "s1",
    ...(onError ? { onError } : {}),
  });
}

describe("createSessionTreeBridge：读", () => {
  it("树为空 → 逐字回退线性历史（老会话不失忆）", () => {
    const linear = [{ role: "user" as const, content: "旧消息", ts: 1 }];
    const b = bridge(linear);
    expect(b.getHistory("s1")).toEqual(linear);
    expect(b.stats().linearReads).toBe(1);
    expect(b.stats().treeReads).toBe(0);
  });

  it("只有 label/usage 的空树仍走线性历史（不能替代真实消息）", () => {
    trees.append("s1", (tree) => tree.appendLabel("标签"));
    const linear = [{ role: "user" as const, content: "旧消息" }];
    const b = bridge(linear);
    expect(b.getHistory("s1")).toEqual(linear);
  });

  it("树有消息后优先用树（并过滤掉空内容/系统消息）", () => {
    trees.append("s1", (tree) => tree.appendMessage({ role: "user", content: "新问题" }));
    trees.append("s1", (tree) => tree.appendMessage({ role: "assistant", content: "" }));
    trees.append("s1", (tree) => tree.appendMessage({ role: "system", content: "系统段" }));
    const b = bridge([{ role: "user", content: "旧消息" }]);
    expect(b.getHistory("s1")).toEqual([{ role: "user", content: "新问题" }]);
    expect(b.stats().treeReads).toBe(1);
  });

  it("切分支后 getHistory 立刻反映新分支（同一 store 实例）", () => {
    const b = bridge([]);
    b.recordTurn({ sessionId: "s1", userText: "问题", finalText: "答案 A" });
    const first = b.getHistory("s1");
    const questionId = trees.snapshot("s1").snapshot.entries.find((e) => e.type === "message")!.id;
    b.branchTo("s1", questionId);
    b.recordTurn({ sessionId: "s1", userText: "换问法", finalText: "答案 B" });
    expect(b.getHistory("s1").map((m) => m.content)).toEqual(["问题", "换问法", "答案 B"]);
    expect(first.map((m) => m.content)).toEqual(["问题", "答案 A"]);
  });

  it("缺省 sessionId 时用 currentSessionId", () => {
    trees.append("s1", (tree) => tree.appendMessage({ role: "user", content: "树里的" }));
    const b = bridge([{ role: "user", content: "线性的" }]);
    expect(b.getHistory(undefined)).toEqual([{ role: "user", content: "树里的" }]);
  });

  it("树读异常 → 回退线性历史并记账（不让索引坏了就说不成话）", () => {
    const broken = {
      replay: () => {
        throw new Error("索引损坏");
      },
      append: () => {
        throw new Error("写失败");
      },
      branch: () => {
        throw new Error("切分支失败");
      },
      drop: () => false,
    } as unknown as SessionTreeStore;
    const errors: string[] = [];
    const b = createSessionTreeBridge({
      trees: broken,
      linear: () => [{ role: "user", content: "保底" }],
      currentSessionId: () => "s1",
      onError: (where) => errors.push(where),
    });
    expect(b.getHistory("s1")).toEqual([{ role: "user", content: "保底" }]);
    expect(b.stats().errors).toBe(1);
    expect(errors).toEqual(["getHistory"]);
  });
});

describe("createSessionTreeBridge：写", () => {
  it("recordTurn 写 user + assistant 两条，空内容不写", () => {
    const b = bridge([]);
    b.recordTurn({ sessionId: "s1", userText: "  提问  ", finalText: "回答" });
    b.recordTurn({ sessionId: "s1", userText: "再问", finalText: "   " });
    expect(trees.replay("s1").map((m) => m.content)).toEqual(["提问", "回答", "再问"]);
    expect(b.stats().appended).toBe(3);
  });

  it("缺 sessionId 直接忽略（不写进空会话）", () => {
    const b = bridge([]);
    b.recordTurn({ sessionId: "", userText: "x", finalText: "y" });
    expect(b.stats().appended).toBe(0);
  });

  it("写失败不抛错（对话不能因为历史落盘失败而中断）", () => {
    const broken = {
      replay: () => [],
      append: () => {
        throw new Error("磁盘满");
      },
    } as unknown as SessionTreeStore;
    const b = createSessionTreeBridge({ trees: broken, linear: () => [] });
    expect(() => b.recordTurn({ sessionId: "s1", userText: "x", finalText: "y" })).not.toThrow();
    expect(b.stats().errors).toBeGreaterThan(0);
  });

  it("branchTo 失败返回 false 而不是抛错", () => {
    const broken = {
      replay: () => [],
      branch: () => {
        throw new Error("目标不存在");
      },
    } as unknown as SessionTreeStore;
    const b = createSessionTreeBridge({ trees: broken, linear: () => [] });
    expect(b.branchTo("s1", "nope")).toBe(false);
  });
});
