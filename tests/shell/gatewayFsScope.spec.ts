/**
 * 远程只读面的**范围判定**（shell 侧）——安全真正落在这一层。
 *
 * 网关只负责转发路径；"哪些根可读、哪个文件一律不给、多大算大"全在这里决定。
 * 所以这些用例比 HTTP 用例更重要：它们是"远程看不到你的 .env"这件事的唯一凭证。
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createShellGatewayHost, isSensitiveRelative, resolveRemotePath } from "../../packages/shell/src/main/gatewayHost.ts";

const dirs: string[] = [];

function sandbox(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-scope-"));
  dirs.push(root);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "src", "README.md"), "# hello");
  fs.writeFileSync(path.join(root, ".env"), "OPENAI_KEY=sk-secret");
  fs.writeFileSync(path.join(root, "server.pem"), "-----BEGIN PRIVATE KEY-----");
  fs.writeFileSync(path.join(root, "big.txt"), "x".repeat(300 * 1024));
  fs.writeFileSync(path.join(root, "bin.dat"), Buffer.from([0x00, 0x01, 0x02, 0x00]));
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.writeFileSync(path.join(root, "config", "auth_token.json"), "{}");
  return root;
}

function host(root: string, roots?: string[]) {
  return createShellGatewayHost({
    version: "test",
    allowedRoots: () => roots ?? [root],
    sessions: { list: () => [], get: () => null },
    kernel: { view: () => null },
    chat: { stream: async () => ({ ok: true }) },
  });
}

function statusOf(fn: () => unknown): number {
  try {
    fn();
  } catch (err) {
    return (err as { statusCode?: number }).statusCode ?? 0;
  }
  return 0;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("resolveRemotePath：范围与敏感文件", () => {
  it("没有授权根 = 一律拒绝（不是「默认给整个磁盘」）", () => {
    expect(statusOf(() => resolveRemotePath([], ""))).toBe(403);
  });

  it("根内路径可解析，相对路径挂在第一个根下", () => {
    const root = sandbox();
    const ok = resolveRemotePath([root], "src/README.md");
    expect(ok.abs).toBe(path.join(root, "src", "README.md"));
    expect(ok.rel.split(path.sep).join("/")).toBe("src/README.md");
  });

  it(".. 穿越被拦（解析后仍在根外）", () => {
    const root = sandbox();
    expect(statusOf(() => resolveRemotePath([root], "../outside.txt"))).toBe(403);
    expect(statusOf(() => resolveRemotePath([root], "src/../../etc/passwd"))).toBe(403);
  });

  it("绝对路径越界被拦", () => {
    const root = sandbox();
    const outside = process.platform === "win32" ? "C:/Windows/win.ini" : "/etc/passwd";
    expect(statusOf(() => resolveRemotePath([root], outside))).toBe(403);
  });

  it("敏感文件即使在工作区里也拒（.env / *.pem / config/auth_token*）", () => {
    const root = sandbox();
    for (const p of [".env", "server.pem", "config/auth_token.json"]) {
      expect(statusOf(() => resolveRemotePath([root], p)), p + " 应被拒").toBe(403);
    }
  });

  it("NUL 字节路径直接判非法", () => {
    const root = sandbox();
    expect(statusOf(() => resolveRemotePath([root], "src/README.md\u0000.txt"))).toBe(400);
  });

  it("多个根都能命中", () => {
    const a = sandbox();
    const b = sandbox();
    expect(statusOf(() => resolveRemotePath([a, b], b + path.sep + "src")).valueOf()).toBe(0);
  });

  it("敏感模式匹配：整名 / 后缀 / 前缀 / 子路径", () => {
    expect(isSensitiveRelative(".env")).toBe(true);
    expect(isSensitiveRelative("deep/dir/.env")).toBe(true);
    expect(isSensitiveRelative("key.pem")).toBe(true);
    expect(isSensitiveRelative("AGENTS.md")).toBe(true);
    expect(isSensitiveRelative("config/providers.enc.json")).toBe(true);
    expect(isSensitiveRelative("src/README.md")).toBe(false);
    expect(isSensitiveRelative("notes.md")).toBe(false);
  });
});

describe("listDir / readFile：真实文件系统上的行为", () => {
  it("列目录不出现敏感文件名", async () => {
    const root = sandbox();
    const listing = await host(root).listDir("");
    const names = listing.entries.map((entry) => entry.name);
    expect(names).toContain("src");
    expect(names).toContain("big.txt");
    expect(names).not.toContain(".env");
    expect(names).not.toContain("server.pem");
    // 目录排在前
    expect(listing.entries[0]?.kind).toBe("directory");
  });

  it("读文本正常返回", async () => {
    const root = sandbox();
    const read = await host(root).readFile("src/README.md");
    expect(read.text).toBe("# hello");
    expect(read.truncated).toBe(false);
  });

  it("超过 256KB 拒绝（不截断后假装成功）", async () => {
    const root = sandbox();
    await expect(host(root).readFile("big.txt")).rejects.toMatchObject({ statusCode: 413 });
  });

  it("二进制文件 415（绝不把乱码当文本发出去）", async () => {
    const root = sandbox();
    await expect(host(root).readFile("bin.dat")).rejects.toMatchObject({ statusCode: 415 });
  });

  it("敏感文件在读这一层也被拦（不只靠 listDir 过滤）", async () => {
    const root = sandbox();
    await expect(host(root).readFile(".env")).rejects.toMatchObject({ statusCode: 403 });
  });

  it("不存在的路径 404", async () => {
    const root = sandbox();
    await expect(host(root).readFile("nope.txt")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("未注入抓屏实现时 501（不假装有屏幕）", async () => {
    const root = sandbox();
    await expect(host(root).captureScreen({})).rejects.toMatchObject({ statusCode: 501 });
  });
});
