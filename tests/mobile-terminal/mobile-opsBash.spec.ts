/**
 * ops_bash 工具契约测试（真 bash）：名称/permissions 固定 + schema 与 harness bash 对齐
 * （description 必填、workdir/timeoutMs 同名、shell 选择器）+ 真实执行/错误映射。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createOpsBashTool, ExecEngine } from "loopsoar-mobile-terminal";

let root: string;
let engine: ExecEngine;
let tool: ReturnType<typeof createOpsBashTool>;

function callTool(params: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const ctx = { agentId: "agent-1", params, ...extra } as unknown as Parameters<typeof tool.execute>[0];
  return tool.execute(ctx);
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-opsbash-")));
  fs.mkdirSync(path.join(root, "sub"));
  engine = new ExecEngine({ rootDir: root });
  tool = createOpsBashTool({ engine });
});

afterEach(() => {
  engine.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("ops_bash 工具面", () => {
  it("名称 / 权限 / schema 与 harness bash 约定对齐", () => {
    expect(tool.name).toBe("ops_bash");
    expect(tool.permissions).toMatchObject({ terminal: true });
    // description 必填：harness bash 的 description 是审计与防滥用锚点
    expect(tool.schema.safeParse({ description: "说明意图", command: "echo hi" }).success).toBe(true);
    expect(tool.schema.safeParse({ command: "echo hi" }).success).toBe(false);
    expect(tool.schema.safeParse({ description: "", command: "ls" }).success).toBe(false);
    expect(tool.schema.safeParse({ description: "说明意图", command: "" }).success).toBe(false);
    // timeoutMs 与 harness 同名；snake_case 拒绝
    expect(tool.schema.safeParse({ description: "说明意图", command: "ls", timeout_ms: 500 }).success).toBe(false);
    expect(tool.schema.safeParse({ description: "说明意图", command: "ls", timeoutMs: 500 }).success).toBe(false);
    expect(tool.schema.safeParse({ description: "说明意图", command: "ls", timeoutMs: 1_000 }).success).toBe(true);
    // workdir / shell 选择器
    expect(tool.schema.safeParse({ description: "说明意图", command: "ls", workdir: "/tmp" }).success).toBe(true);
    expect(tool.schema.safeParse({ description: "说明意图", command: "ls", shell: "bash" }).success).toBe(true);
    expect(tool.schema.safeParse({ description: "说明意图", command: "ls", shell: "nope" }).success).toBe(false);
    expect(tool.schema.safeParse({ description: "说明意图", command: "ls", extra: true }).success).toBe(false);
  });

  it("正常执行：ok=true，输出进 content", async () => {
    const result = await callTool({ description: "输出标记", command: "echo ops-bash-ok" });
    expect(result.ok).toBe(true);
    expect(result.content).toContain("ops-bash-ok");
    expect(result.error).toBeUndefined();
  });

  it("非零退出：error=exit_code_N，content 带退出码注记", async () => {
    const result = await callTool({ description: "stderr 并退出 2", command: "echo boom >&2; exit 2" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("exit_code_2");
    expect(result.content).toContain("[退出码 2]");
    expect(result.content).toContain("boom");
  });

  it("危险命令被硬规则拦截（blocked），不执行", async () => {
    const result = await callTool({ description: "危险命令", command: "rm -rf /" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("blocked");
    expect(result.content).toContain("[已拒绝]");
    expect(result.content).toContain("危险");
  });

  it("超时：error=timeout，content 带超时注记", async () => {
    const startedAt = Date.now();
    const result = await callTool({ description: "长睡眠", command: "sleep 30", timeoutMs: 1_000 });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("timeout");
    expect(result.content).toContain("[超时");
    expect(Date.now() - startedAt).toBeLessThan(8_000);
    expect(engine.activeCount()).toBe(0);
  }, 15_000);

  it("参数非法：error=invalid_params", async () => {
    const result = await callTool({ cmd: "ls" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("invalid_params");
    expect(result.content).toContain("参数错误");
  });

  it("workdir 越界：error=cwd_escape", async () => {
    const result = await callTool({ description: "越界目录", command: "pwd", workdir: "../.." });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("cwd_escape");
    expect(result.content).toContain("[已拒绝]");
  });

  it("同一 session 的 workdir 会跨调用持久（与终端语义一致）", async () => {
    const first = await callTool({ description: "进入 sub", command: "pwd", workdir: "sub" }, { sessionId: "sess-1" });
    expect(first.ok).toBe(true);
    expect(first.content).toContain(fs.realpathSync(path.join(root, "sub")));

    const second = await callTool({ description: "继承目录", command: "pwd" }, { sessionId: "sess-1" });
    expect(second.ok).toBe(true);
    expect(second.content).toContain(fs.realpathSync(path.join(root, "sub")));

    // 不同 session 不受影响
    const third = await callTool({ description: "独立目录", command: "pwd" }, { sessionId: "sess-2" });
    expect(third.ok).toBe(true);
    expect(third.content).toContain(root);
  });

  it("shell 选择器：显式选已探测 bash；不可用 profile 拒绝并带建议", async () => {
    const ok = await callTool({ description: "显式 bash", command: "echo via-shell", shell: "bash" });
    expect(ok.ok).toBe(true);
    expect(ok.content).toContain("via-shell");

    const rejected = await callTool({ description: "显式 pwsh", command: "echo x", shell: "pwsh" });
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toBe("profile_unavailable");
    expect(rejected.content).toContain("[已拒绝]");
  });
});
