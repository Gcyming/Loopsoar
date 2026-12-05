/**
 * 工具输出溢出落盘：路径可读、失败可降级、按会话清理。
 *
 * 这一层的唯一职责是「让截断可追溯」：模型拿到的是首尾 + 一个能直接交给 file_read 的路径。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MAX_SPILL_BYTES, SpillStore } from "../../packages/shell/src/main/spillStore.ts";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-spill-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("SpillStore", () => {
  it("落盘并返回可读绝对路径，内容逐字一致", () => {
    const store = new SpillStore({ dataDir: dir });
    const text = "行".repeat(1000);
    const file = store.write({ sessionId: "s1", toolName: "file_read", text });
    expect(file).toBeTruthy();
    expect(path.isAbsolute(file!)).toBe(true);
    expect(fs.readFileSync(file!, "utf8")).toBe(text);
  });

  it("工具名里的非法字符被替换（不产生子目录穿越）", () => {
    const store = new SpillStore({ dataDir: dir });
    const file = store.write({ sessionId: "s1", toolName: "../../evil/name", text: "x" });
    expect(file).toBeTruthy();
    expect(path.dirname(file!)).toBe(path.join(dir, "spills"));
  });

  it("空内容不落盘（返回 undefined，调用方按未落盘提示）", () => {
    const store = new SpillStore({ dataDir: dir });
    expect(store.write({ sessionId: "s1", toolName: "t", text: "" })).toBeUndefined();
    expect(store.stats().failed).toBe(1);
  });

  it("超过上限不落盘（不让日志把磁盘写满）", () => {
    const store = new SpillStore({ dataDir: dir });
    const huge = "x".repeat(MAX_SPILL_BYTES + 1);
    expect(store.write({ sessionId: "s1", toolName: "t", text: huge })).toBeUndefined();
  });

  it("dropSession 只删该会话的文件", () => {
    const store = new SpillStore({ dataDir: dir });
    const a = store.write({ sessionId: "sa", toolName: "t", text: "a" })!;
    const b = store.write({ sessionId: "sb", toolName: "t", text: "b" })!;
    expect(store.dropSession("sa")).toBe(1);
    expect(fs.existsSync(a)).toBe(false);
    expect(fs.existsSync(b)).toBe(true);
  });
});
