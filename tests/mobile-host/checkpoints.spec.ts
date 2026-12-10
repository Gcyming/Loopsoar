/**
 * 文件检查点：改坏之前留一份，随时整体撤回。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CheckpointStore } from "../../packages/mobile-host/src/checkpointTools.ts";

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ls-cp-data-"));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-cp-root-"));
  const store = new CheckpointStore(dataDir, () => root);
  return { dataDir, root, store };
}

describe("检查点", () => {
  it("保存后能把文件恢复成保存时的内容", () => {
    const { root, store } = setup();
    const file = path.join(root, "a.txt");
    fs.writeFileSync(file, "原始内容");
    const entry = store.save("s1", "改之前", ["a.txt"]);
    fs.writeFileSync(file, "被模型改坏了");
    const result = store.restore("s1", entry.id);
    expect(result.restored).toEqual(["a.txt"]);
    expect(fs.readFileSync(file, "utf8")).toBe("原始内容");
  });

  it("只快照清单里的文件（不是整盘备份）", () => {
    const { root, store } = setup();
    fs.writeFileSync(path.join(root, "a.txt"), "a");
    fs.writeFileSync(path.join(root, "b.txt"), "b");
    const entry = store.save("s1", "只存 a", ["a.txt"]);
    expect(Object.keys(entry.files)).toEqual(["a.txt"]);
  });

  it("越界路径不会被写进检查点（也不越界恢复）", () => {
    const { root, store } = setup();
    const outside = path.join(root, "..", "outside.txt");
    fs.writeFileSync(outside, "外部文件");
    const entry = store.save("s1", "越界", ["../outside.txt"]);
    expect(Object.keys(entry.files)).toHaveLength(0);
    fs.writeFileSync(outside, "被改了");
    const result = store.restore("s1", entry.id);
    expect(result.restored).toHaveLength(0);
    expect(fs.readFileSync(outside, "utf8")).toBe("被改了");
  });

  it("每个会话的检查点互不可见", () => {
    const { root, store } = setup();
    fs.writeFileSync(path.join(root, "a.txt"), "a");
    store.save("s1", "s1 的", ["a.txt"]);
    expect(store.list("s1")).toHaveLength(1);
    expect(store.list("s2")).toHaveLength(0);
  });

  it("超出上限时丢弃最旧的（不会无限增长）", async () => {
    const { root, store } = setup();
    fs.writeFileSync(path.join(root, "a.txt"), "a");
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      ids.push(store.save("s1", "第 " + i + " 个", ["a.txt"]).id);
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    const rows = store.list("s1");
    expect(rows.length).toBeLessThanOrEqual(10);
    const last = ids[ids.length - 1] as string;
    expect(rows.some((row) => row.id === last)).toBe(true);
  });
});
