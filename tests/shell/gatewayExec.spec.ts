/**
 * 远程执行的宿主侧（gatewayHost.exec）：硬规则、范围、环境、上限、审计。
 *
 * 网关只管"门开没开、人来没来"，真正的防线在这里。所以这些用例断言的不是"能跑命令"，
 * 而是"哪些跑不了、跑的时候环境里有什么、事后能不能查"。
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createShellGatewayHost } from "../../packages/shell/src/main/gatewayHost.ts";

const dirs: string[] = [];

function sandbox(): { root: string; dataDir: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-exec-root-"));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-exec-data-"));
  dirs.push(root, dataDir);
  fs.writeFileSync(path.join(root, "seed.txt"), "hello");
  return { root, dataDir };
}

function hostOf(ctx: { root: string; dataDir: string }) {
  return createShellGatewayHost({
    version: "test",
    dataDir: ctx.dataDir,
    allowedRoots: () => [ctx.root],
    sessions: { list: () => [], get: () => null },
    kernel: { view: () => null },
    chat: { stream: async () => ({ ok: true }) },
  });
}

function auditLines(dataDir: string): Record<string, unknown>[] {
  try {
    return fs
      .readFileSync(path.join(dataDir, "gateway", "exec-audit.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("exec：硬规则先拦", () => {
  it("shutdown 被拒，且审计里留下 blocked 记录", async () => {
    const ctx = sandbox();
    const host = hostOf(ctx);
    await expect(host.exec("shutdown /s", {})).rejects.toMatchObject({ statusCode: 403 });
    const lines = auditLines(ctx.dataDir);
    expect(lines.at(-1)).toMatchObject({ blocked: "hard_rule" });
  });

  it("npm i -g 被拒（全局安装属于危险规则）", async () => {
    const ctx = sandbox();
    await expect(hostOf(ctx).exec("npm i -g something", {})).rejects.toMatchObject({ statusCode: 403 });
  });

  it("空命令与超长命令被拒", async () => {
    const ctx = sandbox();
    const host = hostOf(ctx);
    await expect(host.exec("   ", {})).rejects.toMatchObject({ statusCode: 400 });
    await expect(host.exec("echo " + "x".repeat(4001), {})).rejects.toMatchObject({ statusCode: 413 });
  });
});

describe("exec：范围与环境", () => {
  it("cwd 越权被拒（不能 cd 到授权根之外执行）", async () => {
    const ctx = sandbox();
    await expect(hostOf(ctx).exec("echo hi", { cwd: ".." })).rejects.toMatchObject({ statusCode: 403 });
  });

  it("正常命令能跑，cwd 落在授权根", async () => {
    const ctx = sandbox();
    const out = await hostOf(ctx).exec("echo hello", {});
    expect(out.stdout.trim()).toBe("hello");
    expect(out.code).toBe(0);
    expect(path.resolve(out.cwd)).toBe(path.resolve(ctx.root));
  });

  it("环境变量白名单：进程里的密钥不会被带进远程命令", async () => {
    const ctx = sandbox();
    process.env.LOOPSOAR_TEST_SECRET = "s3cr3t-value";
    try {
      const out = await hostOf(ctx).exec("echo %LOOPSOAR_TEST_SECRET%", {});
      // cmd 对未定义变量原样输出 %NAME%，说明它根本没被注入
      expect(out.stdout).toContain("%LOOPSOAR_TEST_SECRET%");
      expect(out.stdout).not.toContain("s3cr3t-value");
    } finally {
      delete process.env.LOOPSOAR_TEST_SECRET;
    }
  });

  it("注入 LOOPSOAR_REMOTE=1（让脚本知道自己是远程会话）", async () => {
    const ctx = sandbox();
    const out = await hostOf(ctx).exec("echo %LOOPSOAR_REMOTE%", {});
    expect(out.stdout.trim()).toBe("1");
  });
});

describe("exec：上限与审计", () => {
  it("输出超过 200KB 被截断并标记 truncated", async () => {
    const ctx = sandbox();
    const out = await hostOf(ctx).exec("node -e \"process.stdout.write('x'.repeat(400000))\"", {});
    expect(out.truncated).toBe(true);
    expect(Buffer.byteLength(out.stdout)).toBeLessThanOrEqual(200 * 1024 + 1024);
  });

  it("每次执行都写一行审计（命令、cwd、退出码、耗时）", async () => {
    const ctx = sandbox();
    const host = hostOf(ctx);
    await host.exec("echo one", {});
    await host.exec("echo two", {});
    const lines = auditLines(ctx.dataDir);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.at(-1)).toMatchObject({ command: "echo two", code: 0 });
    expect(typeof lines.at(-1)?.ms).toBe("number");
  });
});
