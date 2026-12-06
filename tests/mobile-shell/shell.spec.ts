/**
 * 内置 shell 的回归测试。
 *
 * 这些用例保护的是一组「用户一定会踩」的语义：引号、变量、管道、重定向、
 * 越界保护、退出码。它们同时也是「不再依赖系统 bash」的证据——
 * 全部用纯 JS 实现跑通，不需要目标机器上装任何东西。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ShellSession } from "../../packages/shell-js/src/session.js";

const DIRS: string[] = [];

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-shell-"));
  DIRS.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of DIRS.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上偶尔被占用：交给系统清理
    }
  }
});

function makeSession(): { session: ShellSession; output: () => string; root: string } {
  const root = tempRoot();
  let buffer = "";
  const session = new ShellSession({
    rootDir: root,
    onOutput: (text) => {
      buffer += text;
    },
  });
  return { session, output: () => buffer, root };
}

describe("内置 shell：词法与展开", () => {
  it("单引号内变量不展开，双引号内展开", async () => {
    const { session, output } = makeSession();
    await session.feed("export WHO=world");
    await session.feed("echo 'hi $WHO'");
    await session.feed('echo "hi $WHO"');
    const text = output();
    expect(text).toContain("hi $WHO");
    expect(text).toContain("hi world");
  });

  it("命令替换与算术展开", async () => {
    const { session, output } = makeSession();
    await session.feed("echo $(echo nested)");
    await session.feed("echo $((2+3*4))");
    const text = output();
    expect(text).toContain("nested");
    expect(text).toContain("14");
  });

  it("未闭合引号返回 incomplete 而不是报错", async () => {
    const { session } = makeSession();
    const result = await session.feed("echo 'unterminated");
    expect(result.done).toBe(false);
    expect(result.code).toBeNull();
  });
});

describe("内置 shell：执行", () => {
  it("管道把前一段的输出交给后一段", async () => {
    const { session, output, root } = makeSession();
    fs.writeFileSync(path.join(root, "a.txt"), "alpha\nbeta\ngamma\n", "utf8");
    await session.feed("cat a.txt | grep beta");
    expect(output()).toContain("beta");
    expect(output()).not.toContain("alpha");
  });

  it("重定向写文件、追加、再读回", async () => {
    const { session, root } = makeSession();
    await session.feed("echo first > out.txt");
    await session.feed("echo second >> out.txt");
    const text = fs.readFileSync(path.join(root, "out.txt"), "utf8");
    expect(text).toContain("first");
    expect(text).toContain("second");
  });

  it("&& 与 || 按退出码短路", async () => {
    const { session, output } = makeSession();
    await session.feed("true && echo yes");
    await session.feed("false || echo fallback");
    const text = output();
    expect(text).toContain("yes");
    expect(text).toContain("fallback");
  });

  it("未知命令返回 127（不假装执行）", async () => {
    const { session } = makeSession();
    const result = await session.feed("definitely-not-a-real-command-xyz");
    expect(result.code).toBe(127);
  });
});

describe("内置 shell：安全边界", () => {
  it("cd 越出工作区被拒绝", async () => {
    const { session, output } = makeSession();
    const result = await session.feed("cd ..");
    expect(output()).toContain("路径越界");
    expect(result.code).not.toBe(0);
  });

  it("读工作区外的文件被拒绝", async () => {
    const { session, output } = makeSession();
    const outside = path.join(os.tmpdir(), "loopsoar-outside-" + Date.now() + ".txt");
    await session.feed("cat " + outside);
    expect(output()).toContain("路径越界");
  });

  it("exit 让会话标记退出", async () => {
    const { session } = makeSession();
    const result = await session.feed("exit 0");
    expect(result.exit).toBe(true);
  });
});

describe("内置 shell：文件内建", () => {
  it("mkdir -p / ls / rm -r 闭环", async () => {
    const { session, output, root } = makeSession();
    await session.feed("mkdir -p deep/nested");
    expect(fs.existsSync(path.join(root, "deep", "nested"))).toBe(true);
    await session.feed("ls deep");
    expect(output()).toContain("nested");
    await session.feed("rm -r deep");
    expect(fs.existsSync(path.join(root, "deep"))).toBe(false);
  });

  it("grep -c 统计匹配行数", async () => {
    const { session, output, root } = makeSession();
    fs.writeFileSync(path.join(root, "n.txt"), "a\nb\na\n", "utf8");
    await session.feed("grep -c a n.txt");
    expect(output()).toContain("2");
  });
});