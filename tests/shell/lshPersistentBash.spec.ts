/**
 * lsh 常驻 bash：会话内状态保留（变量 / 函数 / alias 同行生效 / cd）、退出码、显式 cwd、
 * 超时后自动重建。只在探测到真 bash 的环境跑（Windows 上即 Git Bash）。
 */
import { afterAll, afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { registerTerminalTools } from "../../packages/shell/src/main/terminalTools.ts";
import { resolveLshRuntime } from "../../packages/shell/src/main/terminalProfiles.ts";
import {
  persistentLiveShellCount,
  persistentShellCount,
  runPersistentBash,
  shutdownPersistentShells,
} from "../../packages/shell/src/main/lsh/persistentBash.ts";

function makeTool(cwd: string) {
  const registry = new ToolRegistry();
  registerTerminalTools(registry, () => cwd);
  return registry.get("terminal_run")!;
}

const bash = resolveLshRuntime().kind === "bash";

describe.skipIf(!bash)("lsh 常驻 bash", () => {
  afterEach(() => {
    shutdownPersistentShells();
  });
  afterAll(() => {
    shutdownPersistentShells();
  });

  it("变量 / 函数 / cd 跨调用保留，alias 同一行定义后立刻可用", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-persist-"));
    fs.mkdirSync(path.join(cwd, "sub"));
    const tool = makeTool(cwd);
    const ctx = (command: string, extra: Record<string, unknown> = {}) => ({
      agentId: "a",
      sessionId: "persist-1",
      params: { command, ...extra },
      platform: {},
    });

    let r = await tool.execute(ctx("export ZZZ123=abc; f() { echo fn-$1; }; cd sub") as never);
    expect(r.ok).toBe(true);

    r = await tool.execute(ctx("echo \"[$ZZZ123] $(f ok) $(pwd | sed 's#.*/##')\"") as never);
    expect(r.ok).toBe(true);
    expect(r.content).toContain("[abc] fn-ok sub");

    r = await tool.execute(ctx("alias hi='echo hi-alias'; hi") as never);
    expect(r.ok).toBe(true);
    expect(r.content).toContain("hi-alias");

    // 显式 cwd 会切回指定目录，未显式传时沿用上一状态的 cwd
    r = await tool.execute(ctx("pwd | sed 's#.*/##'", { cwd: "." }) as never);
    expect(r.ok).toBe(true);
    expect(r.content).toContain(path.basename(cwd));
    shutdownPersistentShells();
    try { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch { /* Windows 句柄释放 */ }
  }, 30000);

  it("非零退出码如实返回，执行 exit 后下次调用自动重建", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-persist-"));
    const tool = makeTool(cwd);
    const ctx = (command: string) => ({ agentId: "a", sessionId: "persist-2", params: { command }, platform: {} });

    let r = await tool.execute(ctx("false") as never);
    expect(r.ok).toBe(false);
    expect(r.content).toContain("[退出码 1]");
    expect(r.content).toContain("shell: bash");

    r = await tool.execute(ctx("echo alive; exit 7") as never);
    expect(r.ok).toBe(false);
    expect(r.content).toContain("[退出码 7]");

    r = await tool.execute(ctx("echo after-restart") as never);
    expect(r.ok).toBe(true);
    expect(r.content).toContain("after-restart");
    shutdownPersistentShells();
    try { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch { /* Windows 句柄释放 */ }
  }, 30000);

  it("超时杀掉 shell，下一条调用在新 shell 里正常执行", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-persist-"));
    const tool = makeTool(cwd);
    const ctx = (command: string, extra: Record<string, unknown> = {}) => ({
      agentId: "a",
      sessionId: "persist-3",
      params: { command, ...extra },
      platform: {},
    });

    let r = await tool.execute(ctx("export TIMEOUT_MARK=1; sleep 10", { timeoutMs: 1200 }) as never);
    expect(r.ok).toBe(false);
    expect(r.content).toContain("超时");

    r = await tool.execute(ctx("echo \"[$TIMEOUT_MARK]\"") as never);
    expect(r.ok).toBe(true);
    expect(r.content).toContain("[]");
    shutdownPersistentShells();
    try { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch { /* Windows 句柄释放 */ }
  }, 30000);

  it("stderr 末尾没有换行也不会吞掉控制行（不挂到超时）", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-persist-"));
    const tool = makeTool(cwd);
    const ctx = (command: string, extra: Record<string, unknown> = {}) => ({
      agentId: "a",
      sessionId: "persist-stderr",
      params: { command, ...extra },
      platform: {},
    });

    const r = await tool.execute(
      ctx("printf 'warn-no-newline' >&2; printf 'out-no-newline'; echo done", { timeoutMs: 8000 }) as never,
    );
    expect(r.ok).toBe(true);
    expect(r.content).toContain("warn-no-newline");
    expect(r.content).toContain("out-no-newlinedone");
    shutdownPersistentShells();
    try { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }); } catch { /* Windows 句柄释放 */ }
  }, 20000);

  it("并发建池不会淘汰已有排队任务的 shell，完成后回收到容量上限", async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-persist-"));
    const tasks: Promise<{ ok: boolean; content: string }>[] = [];
    for (let s = 0; s < 8; s++) {
      for (let i = 1; i <= 4; i++) {
        tasks.push(runPersistentBash({
          sessionId: `pool-${s}`,
          root: cwd,
          cwd,
          explicitCwd: false,
          command: `n=\${n:-0}; n=$((n+1)); printf 's${s}:%s' "$n"`,
          timeoutMs: 15_000,
        }));
      }
    }
    const results = await Promise.all(tasks);
    for (let i = 0; i < results.length; i++) {
      expect(results[i]!.ok, results[i]!.content).toBe(true);
      expect(results[i]!.content).toContain(`s${Math.floor(i / 4)}:${(i % 4) + 1}`);
    }
    expect(persistentShellCount()).toBeLessThanOrEqual(4);
    shutdownPersistentShells();
    expect(persistentShellCount()).toBe(0);
    expect(persistentLiveShellCount()).toBe(0);
    try { fs.rmSync(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* Windows 句柄释放 */ }
  }, 30000);
});
