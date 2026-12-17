/**
 * 子代理与后台任务（对齐 PC 的 delegate_* 与 terminal_*）。
 *
 * 真机价值：手机上真正稀缺的是注意力——让子代理/长命令自己跑，主对话只拿结论。
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BackgroundJobs } from "../../packages/mobile-host/src/backgroundTools.ts";
import { SubagentRuns, createSubagentTools } from "../../packages/mobile-host/src/subagentTools.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { MockLlmClient } from "../../packages/core/src/llm/index.ts";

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

function tools(registry: ToolRegistry, llm: MockLlmClient | undefined, runs = new SubagentRuns()) {
  return new Map(createSubagentTools({ registry, getLlm: () => llm as never, runs }).map((tool) => [tool.name, tool]));
}

describe("子代理工具面", () => {
  it("注册了 PC 同名的五种委派 + 两个回查", () => {
    const registry = registryWith([{ name: "file_read", permissions: { read: true } }]);
    const names = [...tools(registry, undefined).keys()];
    expect(names.sort()).toEqual(["delegate_child", "delegate_parallel", "delegate_research", "delegate_work", "subagent_read", "subagent_tasks"]);
  });

  it("没有模型客户端时明确拒绝，而不是静默失败", async () => {
    const registry = registryWith([{ name: "file_read", permissions: { read: true } }]);
    const result = await tools(registry, undefined).get("delegate_child")!.execute({ agentId: "a", platform: {}, params: { goal: "看看这个目录里有什么" } });
    expect(result.ok).toBe(false);
    expect(result.content).toContain("没有可用的模型客户端");
  });

  it("子代理跑完把结论带回来，并登记进运行表", async () => {
    const registry = registryWith([{ name: "file_read", permissions: { read: true } }]);
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "text", text: "找到 3 处引用。" }, { kind: "done", finishReason: "stop" }]);
    const runs = new SubagentRuns();
    const tool = tools(registry, llm, runs).get("delegate_child")!;
    const result = await tool.execute({ agentId: "a", sessionId: "s1", platform: {}, params: { goal: "统计引用" } });
    expect(result.content).toContain("找到 3 处引用");
    expect(runs.list("s1")).toHaveLength(1);
    expect(runs.list("s1")[0]?.status).toBe("ok");
  });

  it("参数不合法时给出可读原因", async () => {
    const registry = registryWith([{ name: "file_read", permissions: { read: true } }]);
    const result = await tools(registry, new MockLlmClient()).get("delegate_child")!.execute({ agentId: "a", platform: {}, params: {} });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("invalid_params");
  });

  it("并行委派至少两个任务，结果按顺序合并", async () => {
    const registry = registryWith([{ name: "file_read", permissions: { read: true } }]);
    const llm = new MockLlmClient();
    llm.addScript([{ kind: "text", text: "A 结论" }, { kind: "done", finishReason: "stop" }]);
    llm.addScript([{ kind: "text", text: "B 结论" }, { kind: "done", finishReason: "stop" }]);
    const tool = tools(registry, llm).get("delegate_parallel")!;
    const result = await tool.execute({ agentId: "a", sessionId: "s1", platform: {}, params: { tasks: [{ goal: "统计引用数量" }, { goal: "列出相关文件" }] } });
    expect(result.content).toContain("任务 1");
    expect(result.content).toContain("任务 2");
  });

  it("并行委派少于两个任务直接拒绝", async () => {
    const registry = registryWith([{ name: "file_read", permissions: { read: true } }]);
    const result = await tools(registry, new MockLlmClient()).get("delegate_parallel")!.execute({ agentId: "a", platform: {}, params: { tasks: [{ goal: "只有一个任务" }] } });
    expect(result.ok).toBe(false);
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
    expect(jobs.list("s1")).toHaveLength(1);
    expect(jobs.list("s2")).toHaveLength(0);
  });

  it("kill 只对运行中的任务有效", () => {
    const jobs = new BackgroundJobs();
    const fakeEngine = { run: async () => { await new Promise((r) => setTimeout(r, 50)); return {}; } } as never;
    const job = jobs.start(fakeEngine, { sessionId: "s1", command: "sleep 9" });
    expect(jobs.kill(job.id)).toBe(true);
    expect(jobs.kill(job.id)).toBe(false);
    jobs.kill(job.id);
  });

  it("超过上限时丢弃最旧的记录", () => {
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
