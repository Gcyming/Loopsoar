/**
 * ops_run_code 工具契约测试（本机真实 node / python3）：注册表探测、执行、错误映射、
 * workdir/timeoutMs 透传。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createOpsRunCodeTool, ExecEngine } from "loopsoar-mobile-terminal";

let root: string;
let engine: ExecEngine;
let tool: ReturnType<typeof createOpsRunCodeTool>;

function callTool(params: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const ctx = { agentId: "agent-1", params, ...extra } as unknown as Parameters<typeof tool.execute>[0];
  return tool.execute(ctx);
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-opscode-")));
  engine = new ExecEngine({ rootDir: root });
  tool = createOpsRunCodeTool({ engine });
});

afterEach(() => {
  engine.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("ops_run_code 工具面", () => {
  it("名称 / 权限 / schema（runtime 正则 + code 上限 + strict）", () => {
    expect(tool.name).toBe("ops_run_code");
    expect(tool.permissions).toMatchObject({ terminal: true });
    expect(tool.schema.safeParse({ runtime: "node", code: "console.log(1)" }).success).toBe(true);
    expect(tool.schema.safeParse({ runtime: "python3", code: "print(1)" }).success).toBe(true);
    expect(tool.schema.safeParse({ runtime: "Node", code: "x" }).success).toBe(false);
    expect(tool.schema.safeParse({ runtime: "", code: "x" }).success).toBe(false);
    expect(tool.schema.safeParse({ runtime: "node", code: "" }).success).toBe(false);
    expect(tool.schema.safeParse({ runtime: "node", code: "x", timeout_ms: 1 }).success).toBe(false);
    // workdir / timeoutMs 与 harness bash 同名同义
    expect(tool.schema.safeParse({ runtime: "node", code: "x", workdir: "/tmp" }).success).toBe(true);
    expect(tool.schema.safeParse({ runtime: "node", code: "x", timeoutMs: 1_000 }).success).toBe(true);
    expect(tool.schema.safeParse({ runtime: "node", code: "x", timeoutMs: 500 }).success).toBe(false);
  });

  it("node：真实解释器执行并回传输出", async () => {
    const result = await callTool({ runtime: "node", code: "console.log('run-code-node')" });
    expect(result.ok).toBe(true);
    expect(result.content).toContain("run-code-node");
  });

  it("python3：真实解释器执行，中文 UTF-8 正常", async () => {
    const result = await callTool({ runtime: "python3", code: "print('run-code-python 中文输出')" });
    expect(result.ok).toBe(true);
    expect(result.content).toContain("run-code-python 中文输出");
  });

  it("workdir 透传：代码在指定目录内执行", async () => {
    fs.mkdirSync(path.join(root, "sub"));
    const result = await callTool({
      runtime: "node",
      code: "console.log(process.cwd())",
      workdir: "sub",
    });
    expect(result.ok).toBe(true);
    expect(result.content).toContain(fs.realpathSync(path.join(root, "sub")));
  });

  it("timeoutMs 透传：超时报 timeout 并杀进程树", async () => {
    const result = await callTool({ runtime: "node", code: "while (true) {}", timeoutMs: 1_000 });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("timeout");
    expect(engine.activeCount()).toBe(0);
  }, 15_000);

  it("非零退出：error=exit_code_4", async () => {
    const result = await callTool({ runtime: "node", code: "process.exit(4)" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("exit_code_4");
    expect(result.content).toContain("[退出码 4]");
  });

  it("未注册 runtime：error=runtime_unavailable 并给出可用清单", async () => {
    const result = await callTool({ runtime: "ruby", code: "puts 1" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("runtime_unavailable");
    expect(result.content).toContain("[已拒绝]");
    expect(result.content).toContain("node");
    expect(result.content).toContain("python3");
  });

  it("参数非法：error=invalid_params", async () => {
    const result = await callTool({ runtime: "node", code: "" });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("invalid_params");
    expect(result.content).toContain("参数错误");
  });
});
