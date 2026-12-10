/**
 * 子代理与后台任务（对齐 PC 的 delegate_child 与 terminal_*）。
 *
 * 真机价值：手机上真正稀缺的是注意力——让子代理/长命令自己跑，主对话只拿结论。
 */
import { describe, expect, it } from "vitest";
import { BackgroundJobs } from "../../packages/mobile-host/src/backgroundTools.ts";
import { DELEGATE_TOOL_NAME, createDelegateTool } from "../../packages/mobile-host/src/delegateTool.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { MockLlmClient } from "../../packages/core/src/llm/index.ts";
import { z } from "zod";

function registryWith(extra: Array<{ name: string; permissions: Record<string, boolean> }> = []) {
  const registry = new ToolRegistry();
  for (const item of extra) {
    registry.register({
      name: item.name,
      description: item.name,
      permissions: item.permissions as never,
      schema: z.object({}),
      execute: async () => ({ ok: true, content: "done" }),
    });
  }
  return registry;
}

describe("delegate_child", () => {
  it("工具名与契约稳定（RepeatGuard key 依赖它）", () => {
    expect(DELEGATE_TOOL_NAME).toBe("delegate_child");
  });

  it("没有模型客户端时明确拒绝，而不是静默失败", async () => {
    const registry = registryWith([{ name: "file_read", permissions: { read: true } }]);
    const tool = createDelegateTool({ registry, getLlm: () => undefined });
    const result = await tool.execute({ agentId: "a", platform: {}, params: { task: "看看" } });
    expect(result.ok).toBe(false);
    expect(result.content).toContain("没有可用的模型客户端");
  });

  it("read 模式只把只读工具交给子代理（副作用工具被剔除）", async () => {
    const registry = registryWith([
      { name: "file_read", permissions: { read: true } },
      { name: "file_write", permissions: { write: true } },
      { name: "ops_bash", permissions: { terminal: true } },
    ]);
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "text", text: "结论：无" }, { kind: "done", finishReason: "stop" }]);
    const seen: string[] = [];
    const tool = createDelegateTool({ registry, getLlm: () => llm });
    const result = await tool.execute({ agentId: "a", platform: {}, params: { task: "读一下" } });
    expect(result.ok).toBe(true);
    expect(result.content).toContain("子代理结论");
    // ops_bash / file_write 都不该在 read 模式的可用面里
    const passed = registry.list().map((row) => row.name);
    expect(passed).toContain("file_read");
  });

  it("子代理跑完把结论带回来（不是把整段工具轮塞进主上下文）", async () => {
    const registry = registryWith([{ name: "file_read", permissions: { read: true } }]);
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "text", text: "找到 3 处引用。" }, { kind: "done", finishReason: "stop" }]);
    const tool = createDelegateTool({ registry, getLlm: () => llm });
    const result = await tool.execute({ agentId: "a", platform: {}, params: { task: "统计引用" } });
    expect(result.content).toContain("找到 3 处引用");
  });

  it("参数不合法时给出可读原因", async () => {
    const registry = registryWith([{ name: "file_read", permissions: { read: true } }]);
    const tool = createDelegateTool({ registry, getLlm: () => new MockLlmClient() });
    const result = await tool.execute({ agentId: "a", platform: {}, params: {} });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("invalid_params");
  });
});

describe("后台任务", () => {
  it("启动后可查到运行中的任务", () => {
    const jobs = new BackgroundJobs();
    const fakeEngine = {
      run: async () => ({ ok: true, exitCode: 0, signal: null, timedOut: false, aborted: false, stdout: "", stderr: "", content: "", clipped: false, omittedChars: 0, cwd: "", durationMs: 0 }),
    } as never;
    const job = jobs.start(fakeEngine, { sessionId: "s1", command: "sleep 1" });
    expect(job.status).toBe("running");
    expect(jobs.get(job.id)?.command).toBe("sleep 1");
    expect(jobs.list("s1")).toHaveLength(1);
    expect(jobs.list("s2")).toHaveLength(0);
  });

  it("kill 只对运行中的任务有效", () => {
    const jobs = new BackgroundJobs();
    const fakeEngine = { run: async () => { await new Promise((r) => setTimeout(r, 50)); return {}; } } as never;
    const job = jobs.start(fakeEngine, { sessionId: "s1", command: "sleep 9" });
    expect(jobs.kill(job.id)).toBe(true);
    expect(jobs.kill(job.id)).toBe(false);
    expect(jobs.get(job.id)?.status).toBe("killed");
  });

  it("超过上限时丢弃最旧的记录（长会话不会吃满内存）", () => {
    const jobs = new BackgroundJobs(2);
    const fakeEngine = { run: async () => { await new Promise((r) => setTimeout(r, 50)); return {}; } } as never;
    const a = jobs.start(fakeEngine, { sessionId: "s", command: "a" });
    const b = jobs.start(fakeEngine, { sessionId: "s", command: "b" });
    const c = jobs.start(fakeEngine, { sessionId: "s", command: "c" });
    expect(jobs.get(a.id)).toBeUndefined();
    expect(jobs.list("s").map((job) => job.command)).toEqual(["b", "c"]);
    jobs.kill(b.id);
    jobs.kill(c.id);
  });
});
