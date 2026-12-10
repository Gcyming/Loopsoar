/**
 * 新内建：curl / wget / node / find / du / date。
 *
 * 真机反馈：终端里 curl 报 CANNOT LINK EXECUTABLE（Android 的 /system/bin/curl 在应用进程里
 * 加载不了），npm 直接 command not found——"啥也做不了"。
 * 现在这些命令全部由 shell 自己实现，零外部二进制。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BUILTIN_MAP, type BuiltinContext } from "../../packages/shell-js/src/builtins.ts";

function ctxFor(root: string): BuiltinContext {
  return {
    cwd: root,
    rootDir: root,
    env: { PATH: "" },
    stdin: "",
    out: () => {},
    err: () => {},
    history: [],
    setCwd: () => {},
    exit: () => {},
  };
}

async function run(name: string, args: string[], root: string) {
  const builtin = BUILTIN_MAP.get(name);
  if (!builtin) throw new Error("没有这个内建: " + name);
  return await builtin.run(ctxFor(root), args);
}

describe("内建命令表", () => {
  it("网络与运行时命令已注册", () => {
    for (const name of ["curl", "wget", "node", "npm", "npx", "find", "du", "date"]) {
      expect(BUILTIN_MAP.has(name), name).toBe(true);
    }
  });
});

describe("find", () => {
  it("按名字过滤并跳过 node_modules", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-find-"));
    fs.writeFileSync(path.join(root, "a.ts"), "x");
    fs.mkdirSync(path.join(root, "sub"));
    fs.writeFileSync(path.join(root, "sub", "b.ts"), "x");
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "node_modules", "c.ts"), "x");
    const result = await run("find", [".", "-name", "*.ts"], root);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain("a.ts");
    expect(result.stdout).toContain(path.join("sub", "b.ts"));
    expect(result.stdout).not.toContain("node_modules");
  });

  it("越界路径被拒绝", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-find2-"));
    const result = await run("find", ["../.."], root);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("越界");
  });
});

describe("du", () => {
  it("统计目录字节数；-h 输出人类可读", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-du-"));
    fs.writeFileSync(path.join(root, "a.bin"), Buffer.alloc(2048));
    const plain = await run("du", ["."], root);
    expect(plain.stdout).toContain("2048");
    const human = await run("du", ["-h", "."], root);
    expect(human.stdout).toMatch(/[0-9.]+K/);
  });
});

describe("date", () => {
  it("输出可解析的本地时间", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-date-"));
    const result = await run("date", [], root);
    expect(result.stdout).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\n$/);
  });
});

describe("curl", () => {
  it("缺 URL 时给出用法而不是静默失败", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-curl-"));
    const result = await run("curl", [], root);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("缺少 URL");
  });

  it("不支持的选项明确报出来（不假装执行）", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-curl2-"));
    const result = await run("curl", ["-Q", "http://example.com"], root);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("不支持");
  });

  it("-o 写入工作区文件；越界路径被拒绝", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-curl3-"));
    const escaped = await run("curl", ["-o", "../escape.txt", "http://127.0.0.1:1/x"], root);
    // 请求本身会失败（端口不通），但绝不能写到工作区外
    expect(fs.existsSync(path.join(root, "..", "escape.txt"))).toBe(false);
    expect(escaped.code).not.toBe(0);
  });
});

describe("bash / sh 内建", () => {
  it("从参数执行脚本（走同一条解释器，不 spawn 进程）", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-bash-"));
    const builtin = BUILTIN_MAP.get("bash");
    expect(builtin).toBeTruthy();
    const calls: string[] = [];
    const result = await builtin!.run(
      { ...ctxFor(root), runScript: (text: string) => { calls.push(text); return "ok"; } },
      ["echo hi"],
    );
    expect(result.code).toBe(0);
    expect(calls).toEqual(["echo hi"]);
  });

  it("没有脚本内容时报错，不假装成功", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-bash2-"));
    const builtin = BUILTIN_MAP.get("bash")!;
    const result = await builtin.run({ ...ctxFor(root), runScript: () => "" }, []);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("没有脚本内容");
  });
});

describe("node", () => {
  it("能跑应用自带的 Node（-e 表达式）", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "ls-node-"));
    const result = await run("node", ["-e", "process.stdout.write(String(1+1))"], root);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("2");
  });
});
