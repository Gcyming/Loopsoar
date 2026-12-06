/**
 * ExecEngine 本机真实集成测试（bash / node / python3 全真跑）。
 * 覆盖：流式事件、退出码、stderr、cwd 会话持久与越界、超时杀树、危险命令闸、
 * env 敏感过滤、20k 截断 + spill 落盘、abort、run_code 临时文件与清理、注册表扩展。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ExecEngine,
  ExecEngineError,
  type ExecEvent,
  type SpillRequest,
} from "loopsoar-mobile-terminal";

let root: string;
let sub: string;
let engine: ExecEngine;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-exec-")));
  sub = path.join(root, "sub");
  fs.mkdirSync(sub);
  engine = new ExecEngine({ rootDir: root });
});

afterEach(() => {
  engine.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("shell 执行（真 bash）", () => {
  it("echo 成功：退出码 0 + 流式事件 start/stdout/exit", async () => {
    const events: ExecEvent[] = [];
    engine.onEvent((e) => events.push(e));
    const result = await engine.run({ sessionId: "s1", command: "echo hello" });
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.content.trim()).toBe("hello");
    expect(events[0]).toMatchObject({ type: "start", mode: "shell", sessionId: "s1" });
    expect(events.some((e) => e.type === "stdout" && e.data.includes("hello"))).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "exit", code: 0 });
  });

  it("非零退出码原样返回", async () => {
    const result = await engine.run({ sessionId: "s1", command: "exit 3" });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(3);
  });

  it("stdout 与 stderr 分列；同一流内顺序保留（跨流为到达顺序，不做时序断言）", async () => {
    const result = await engine.run({ sessionId: "s1", command: "echo a; echo b; echo err >&2" });
    expect(result.stdout).toContain("a");
    expect(result.stdout).toContain("b");
    expect(result.stderr).toContain("err");
    expect(result.content).toContain("a");
    expect(result.content).toContain("b");
    expect(result.content).toContain("err");
    expect(result.content.indexOf("a")).toBeLessThan(result.content.indexOf("b"));
  });

  it("cwd 在会话内持久：显式 cwd 生效且后续命令继承", async () => {
    const first = await engine.run({ sessionId: "s1", command: "pwd", cwd: "sub" });
    expect(first.content.trim()).toBe(fs.realpathSync(sub));
    expect(engine.getSessionCwd("s1")).toBe(fs.realpathSync(sub));

    const second = await engine.run({ sessionId: "s1", command: "pwd" });
    expect(second.content.trim()).toBe(fs.realpathSync(sub));
    expect(second.cwd).toBe(fs.realpathSync(sub));
  });

  it("cwd 越界 / 不存在分别报 cwd_escape / cwd_missing", async () => {
    await expect(engine.run({ sessionId: "s1", command: "pwd", cwd: "../.." })).rejects.toMatchObject({
      code: "cwd_escape",
    });
    await expect(engine.run({ sessionId: "s1", command: "pwd", cwd: "no-such-dir" })).rejects.toMatchObject({
      code: "cwd_missing",
    });
  });

  it("超时杀进程树并标记 timedOut", async () => {
    const startedAt = Date.now();
    const result = await engine.run({ sessionId: "s1", command: "sleep 30", timeoutMs: 1_000 });
    const elapsed = Date.now() - startedAt;
    expect(result.timedOut).toBe(true);
    expect(result.ok).toBe(false);
    expect(elapsed).toBeLessThan(8_000);
    expect(engine.activeCount()).toBe(0);
  });

  it("危险命令在引擎层再兜底拦截", async () => {
    await expect(engine.run({ sessionId: "s1", command: "rm -rf /" })).rejects.toMatchObject({
      code: "blocked",
    });
  });

  it("env 白名单 + 敏感名过滤（SECRET 不传给子进程）", async () => {
    const result = await engine.run({
      sessionId: "s1",
      command: 'printf "%s|%s" "$FOO" "${MY_SECRET:-unset}"',
      env: { FOO: "bar", MY_SECRET: "leak-me" },
    });
    expect(result.content).toBe("bar|unset");
  });

  it("AbortSignal 可取消长命令", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);
    const startedAt = Date.now();
    const result = await engine.run({
      sessionId: "s1",
      command: "sleep 30",
      signal: controller.signal,
      timeoutMs: 20_000,
    });
    expect(result.aborted).toBe(true);
    expect(result.ok).toBe(false);
    expect(Date.now() - startedAt).toBeLessThan(8_000);
  });

  it("会话参数非法 / 释放后调用报明确错误", async () => {
    await expect(engine.run({ sessionId: "", command: "echo x" })).rejects.toMatchObject({
      code: "invalid_session",
    });
    engine.dispose();
    await expect(engine.run({ sessionId: "s1", command: "echo x" })).rejects.toMatchObject({ code: "disposed" });
  });
});

describe("20k 截断 + spill 落盘", () => {
  it("超出 maxOutputChars 时保留首尾并落盘全文", async () => {
    const requests: SpillRequest[] = [];
    const engine2 = new ExecEngine({
      rootDir: root,
      maxOutputChars: 1_000,
      spill: async (req) => {
        requests.push(req);
        return { path: "/tmp/loopsoar-spill-test.txt" };
      },
    });
    try {
      const result = await engine2.run({ sessionId: "s1", command: "seq 1 2000" });
      expect(result.ok).toBe(true);
      expect(result.clipped).toBe(true);
      expect(result.omittedChars).toBeGreaterThan(0);
      expect(result.spillPath).toBe("/tmp/loopsoar-spill-test.txt");
      expect(result.content).toContain("此处省略");
      expect(result.content).toContain("完整内容已落盘");
      expect(result.content.startsWith("1\n2\n")).toBe(true);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({ sessionId: "s1", toolName: "ops_bash", command: "seq 1 2000" });
      expect(requests[0].text.length).toBeGreaterThan(1_000);
      expect(result.stdout.length).toBeLessThanOrEqual(1_200);
    } finally {
      engine2.dispose();
    }
  });
});

describe("run_code（真 node / python3）", () => {
  it("node 执行 stdout+stderr 并按到达顺序合并", async () => {
    const result = await engine.runCode({
      sessionId: "s1",
      runtime: "node",
      code: 'console.log("code-ok"); console.error("code-err");',
    });
    expect(result.ok).toBe(true);
    expect(result.runtime).toBe("node");
    expect(result.content).toContain("code-ok");
    expect(result.content).toContain("code-err");
  });

  it("python3 执行", async () => {
    const result = await engine.runCode({ sessionId: "s1", runtime: "python3", code: 'print("py-ok")' });
    expect(result.ok).toBe(true);
    expect(result.runtime).toBe("python3");
    expect(result.content.trim()).toBe("py-ok");
  });

  it("代码退出码非零", async () => {
    const result = await engine.runCode({ sessionId: "s1", runtime: "node", code: "process.exit(4)" });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(4);
  });

  it("临时文件正常清理；keepTemp 时保留并回传路径", async () => {
    const normal = await engine.runCode({ sessionId: "s1", runtime: "node", code: 'console.log("tmp")' });
    expect(normal.codeFile).toBeUndefined();

    const code = 'console.log("kept")';
    const kept = await engine.runCode({ sessionId: "s1", runtime: "node", code, keepTemp: true });
    expect(kept.codeFile).toBeTruthy();
    expect(fs.readFileSync(kept.codeFile as string, "utf8")).toBe(code);
    fs.rmSync(path.dirname(kept.codeFile as string), { recursive: true, force: true });
  });

  it("注册表可扩展新运行时，引擎零改动", async () => {
    engine.languageRegistry.register({
      key: "node-ext",
      label: "Node ext",
      command: process.execPath,
      probeArgs: ["--version"],
      execArgs: (file) => [file],
      fileExtension: ".mjs",
      encoding: "utf-8",
      priority: 5,
    });
    const result = await engine.runCode({ sessionId: "s1", runtime: "node-ext", code: 'console.log("ext-ok")' });
    expect(result.ok).toBe(true);
    expect(result.content).toContain("ext-ok");
    expect(result.runtime).toBe("node-ext");
  });

  it("未注册 / 不可用运行时给建议；空代码与超长代码拒绝", async () => {
    await expect(
      engine.runCode({ sessionId: "s1", runtime: "ruby", code: "puts 1" }),
    ).rejects.toMatchObject({ code: "runtime_unavailable" });

    const error = await engine
      .runCode({ sessionId: "s1", runtime: "ruby", code: "puts 1" })
      .catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ExecEngineError);
    expect((error as ExecEngineError).suggestion).toContain("node");

    await expect(engine.runCode({ sessionId: "s1", runtime: "node", code: "   " })).rejects.toMatchObject({
      code: "invalid_code",
    });
    await expect(
      engine.runCode({ sessionId: "s1", runtime: "node", code: "x".repeat(200_001) }),
    ).rejects.toMatchObject({ code: "invalid_code" });
  });
});