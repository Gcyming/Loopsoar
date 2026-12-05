/**
 * 会话树落盘：追加式、坏行可见、切分支只追加指针、恢复后上下文逐字一致。
 *
 * 这里验的是"历史是资产"的持久化部分：任何一次写入都不该让已有条目消失。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionTreeStore } from "../../packages/shell/src/main/sessionTreeStore.ts";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-tree-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("SessionTreeStore", () => {
  it("追加消息后落盘，重新加载得到同样的上下文", () => {
    const store = new SessionTreeStore({ dataDir: dir });
    store.append("s1", (tree) => tree.appendMessage({ role: "user", content: "你好" }));
    store.append("s1", (tree) => tree.appendMessage({ role: "assistant", content: "在" }));

    const reloaded = new SessionTreeStore({ dataDir: dir });
    expect(reloaded.replay("s1")).toEqual([
      { role: "user", content: "你好" },
      { role: "assistant", content: "在" },
    ]);
  });

  it("切分支只追加一行指针，原分支条目仍在（可切回）", () => {
    const store = new SessionTreeStore({ dataDir: dir });
    const a = store.append("s1", (tree) => tree.appendMessage({ role: "user", content: "问题" }));
    const b = store.append("s1", (tree) => tree.appendMessage({ role: "assistant", content: "答案 A" }));
    store.branch("s1", a.id);
    store.append("s1", (tree) => tree.appendMessage({ role: "assistant", content: "答案 B" }));

    const reloaded = new SessionTreeStore({ dataDir: dir });
    expect(reloaded.replay("s1").map((m) => m.content)).toEqual(["问题", "答案 B"]);
    // 切回旧分支：原文仍在
    reloaded.branch("s1", b.id);
    expect(reloaded.replay("s1").map((m) => m.content)).toEqual(["问题", "答案 A"]);
  });

  it("崩溃留下的坏行被跳过并计数（整段历史不因此不可读）", () => {
    const store = new SessionTreeStore({ dataDir: dir });
    store.append("s1", (tree) => tree.appendMessage({ role: "user", content: "a" }));
    fs.appendFileSync(store.fileOf("s1"), '{"kind":"entry","entry":{"id":"eX"', "utf8");
    store.append("s1", (tree) => tree.appendMessage({ role: "assistant", content: "b" }));

    const reloaded = new SessionTreeStore({ dataDir: dir });
    const { snapshot, corrupt } = reloaded.snapshot("s1");
    expect(corrupt).toBe(1);
    expect(snapshot.entries).toHaveLength(2);
    expect(reloaded.replay("s1").map((m) => m.content)).toEqual(["a", "b"]);
  });

  it("重复条目行幂等（重试写入不会出现两个同名节点）", () => {
    const store = new SessionTreeStore({ dataDir: dir });
    store.append("s1", (tree) => tree.appendMessage({ role: "user", content: "a" }));
    const text = fs.readFileSync(store.fileOf("s1"), "utf8");
    fs.writeFileSync(store.fileOf("s1"), text + text, "utf8");
    const reloaded = new SessionTreeStore({ dataDir: dir });
    expect(reloaded.snapshot("s1").snapshot.entries).toHaveLength(1);
  });

  it("未知会话首次访问返回 created=true（不凭空造历史）", () => {
    const store = new SessionTreeStore({ dataDir: dir });
    const { created, snapshot } = store.snapshot("new");
    expect(created).toBe(true);
    expect(snapshot.entries).toEqual([]);
  });

  it("会话 id 被净化（不越出数据目录）", () => {
    const store = new SessionTreeStore({ dataDir: dir });
    expect(path.dirname(store.fileOf("../../evil"))).toBe(path.join(dir, "trees"));
  });

  it("drop 删文件并清缓存；重开同名会话不继承旧树", () => {
    const store = new SessionTreeStore({ dataDir: dir });
    store.append("s1", (tree) => tree.appendMessage({ role: "user", content: "a" }));
    expect(store.drop("s1")).toBe(true);
    // 第一次访问：文件已删 → created=true 且空树（第二次会命中缓存，created=false）。
    const afterDrop = store.snapshot("s1");
    expect(afterDrop.created).toBe(true);
    expect(afterDrop.snapshot.entries).toEqual([]);
  });
});
