/**
 * 文件读写的效率契约（借鉴 dsh-ops）。
 *
 * 守住两件事：
 *   1. 批量读一次返回多个文件的区间（省往返，往返=重算提示词）；
 *   2. 版本校验写：revision 对不上就一个字都不改（省掉「读了旧内容→覆盖新改动→重读重改」）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { registerFileOpsTools, revisionOf } from "../../packages/shell/src/main/fileOpsTools.ts";

let dir = "";
let registry: ToolRegistry;
const run = async (name: string, params: unknown) => {
  const tool = registry.get(name);
  if (!tool) throw new Error("工具未注册：" + name);
  return tool.execute({ agentId: "test", params } as never);
};

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "fileops-"));
  registry = new ToolRegistry();
  registerFileOpsTools(registry, () => dir);
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe("file_read_many", () => {
  it("一次读多个文件并给出各自的 revision", async () => {
    fs.writeFileSync(path.join(dir, "a.txt"), "1\n2\n");
    fs.writeFileSync(path.join(dir, "b.txt"), "x\n");
    const r = await run("file_read_many", { files: [{ path: "a.txt" }, { path: "b.txt" }] });
    expect(r.ok).toBe(true);
    expect(r.content).toContain("## a.txt");
    expect(r.content).toContain("## b.txt");
    expect(r.content).toContain(revisionOf(fs.readFileSync(path.join(dir, "a.txt"))));
  });

  it("越界路径被拒绝", async () => {
    const r = await run("file_read_many", { files: [{ path: "../escape.txt" }] });
    expect(r.content).toContain("路径越界");
  });
});

describe("file_edit", () => {
  it("版本匹配时成功替换并返回新 revision", async () => {
    const file = path.join(dir, "c.txt");
    fs.writeFileSync(file, "hello world");
    const rev = revisionOf(fs.readFileSync(file));
    const r = await run("file_edit", { path: "c.txt", expectedRevision: rev, edits: [{ oldText: "world", newText: "lsh" }] });
    expect(r.ok).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe("hello lsh");
  });

  it("版本不匹配时拒绝且不写入", async () => {
    const file = path.join(dir, "d.txt");
    fs.writeFileSync(file, "v1");
    const stale = revisionOf(Buffer.from("v0"));
    const r = await run("file_edit", { path: "d.txt", expectedRevision: stale, edits: [{ oldText: "v1", newText: "v2" }] });
    expect(r.ok).toBe(false);
    expect(r.content).toContain("REVISION_CONFLICT");
    expect(fs.readFileSync(file, "utf8")).toBe("v1");
  });

  it("oldText 不唯一时整批失败、不留半成品", async () => {
    const file = path.join(dir, "e.txt");
    fs.writeFileSync(file, "dup dup");
    const rev = revisionOf(fs.readFileSync(file));
    const r = await run("file_edit", { path: "e.txt", expectedRevision: rev, edits: [{ oldText: "dup", newText: "x" }] });
    expect(r.ok).toBe(false);
    expect(fs.readFileSync(file, "utf8")).toBe("dup dup");
  });
});
