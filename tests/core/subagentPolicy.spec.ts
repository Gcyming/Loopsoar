/**
 * 子代理内核策略：深度、工具面只减不增、预算按份继承、结果有界。
 *
 * 这些规则以前只存在于壳层常量和三个 allowlist 构造器里，只有跑起真实子会话才验证得到；
 * 抽成纯函数后可以逐条钉边界（尤其是"深度超限是拒绝而不是降级"）。
 */
import { describe, expect, it } from "vitest";
import {
  NEVER_DELEGATE_TOOLS,
  clipSubagentResult,
  decideSubagent,
  deriveSubagentTools,
  parallelConcurrency,
} from "../../packages/core/src/engine/subagent.ts";

const perms: Record<string, { read?: boolean; write?: boolean; terminal?: boolean; network?: boolean; browser?: boolean }> = {
  file_read: { read: true },
  file_write: { read: true, write: true },
  terminal_run: { terminal: true },
  web_fetch: { network: true },
  browser_click: { browser: true },
  ask_user: { read: true },
  screen_operate: { read: true },
  subagent_tasks: { read: true },
};
const permissionsOf = (name: string) => perms[name];
const parentTools = Object.keys(perms);

describe("deriveSubagentTools", () => {
  it("read 模式：只留纯只读工具（去掉 write/terminal/network/browser）", () => {
    expect(deriveSubagentTools(parentTools, permissionsOf, "read")).toEqual(["file_read"]);
  });

  it("write 模式：保留副作用工具，但仍剔除永不委派名单", () => {
    const tools = deriveSubagentTools(parentTools, permissionsOf, "write");
    expect(tools).toContain("file_write");
    expect(tools).toContain("terminal_run");
    expect(tools).not.toContain("ask_user");
    expect(tools).not.toContain("screen_operate");
    expect(tools).not.toContain("subagent_tasks");
  });

  it("未注册（权限未知）的工具一律不委派（fail-closed）", () => {
    expect(deriveSubagentTools(["mystery"], () => undefined, "write")).toEqual([]);
  });

  it("永不委派名单覆盖委派原语与回滚（防递归、防越权撤销）", () => {
    expect(NEVER_DELEGATE_TOOLS).toContain("delegate_child");
    expect(NEVER_DELEGATE_TOOLS).toContain("checkpoint_restore");
    expect(NEVER_DELEGATE_TOOLS).toContain("screen_operate");
  });
});

describe("decideSubagent", () => {
  it("根代理（depth 0）委派 → 子代理 depth 1，允许", () => {
    const d = decideSubagent({ depth: 0 }, parentTools, permissionsOf);
    expect(d.allowed).toBe(true);
    expect(d.depth).toBe(1);
    expect(d.tools).toEqual(["file_read"]);
  });

  it("超过深度上限直接拒绝（不悄悄降级成只读）", () => {
    const d = decideSubagent({ depth: 2 }, parentTools, permissionsOf, { maxDepth: 2 });
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("深度");
    expect(d.tools).toEqual([]);
  });

  it("没有可委派工具时拒绝（委派没有意义）", () => {
    const d = decideSubagent({ depth: 0 }, ["file_write"], permissionsOf, { maxDepth: 2 });
    expect(d.allowed).toBe(false);
    expect(d.reason).toContain("没有可委派");
  });

  it("write 模式超时更长（read 60s / write 180s 的历史值）", () => {
    const read = decideSubagent({ depth: 0, mode: "read" }, parentTools, permissionsOf);
    const write = decideSubagent({ depth: 0, mode: "write" }, parentTools, permissionsOf);
    expect(read.timeoutMs).toBe(60_000);
    expect(write.timeoutMs).toBe(180_000);
  });

  it("预算按份继承：子代理拿父剩余的一半，且不超过父剩余", () => {
    const d = decideSubagent({ depth: 0, parentRemainingTokens: 10_000 }, parentTools, permissionsOf);
    expect(d.tokenBudget).toBe(5_000);
    const tiny = decideSubagent({ depth: 0, parentRemainingTokens: 1 }, parentTools, permissionsOf);
    expect(tiny.tokenBudget).toBe(1);
  });

  it("未提供父预算时不设限（undefined 而非 0）", () => {
    expect(decideSubagent({ depth: 0 }, parentTools, permissionsOf).tokenBudget).toBeUndefined();
  });

  it("delivery 默认回到父上下文", () => {
    expect(decideSubagent({ depth: 0 }, parentTools, permissionsOf).delivery).toBe("parent");
  });
});

describe("clipSubagentResult", () => {
  it("未超限原样返回", () => {
    expect(clipSubagentResult("短结果", 100)).toBe("短结果");
  });

  it("超限时保留头尾并标注总长（子代理输出不能反向撑爆父上下文）", () => {
    const result = clipSubagentResult("会".repeat(1_000), 100);
    expect(result.length).toBeLessThan(200);
    expect(result).toContain("已截断");
    expect(result).toContain("共 1000 字符");
  });
});

describe("parallelConcurrency", () => {
  it("取任务数、条数上限、并发上限三者最小值", () => {
    expect(parallelConcurrency(10, { maxParallelTasks: 4, maxParallelConcurrency: 3 })).toEqual({ tasks: 4, concurrency: 3 });
    expect(parallelConcurrency(2, { maxParallelTasks: 4, maxParallelConcurrency: 3 })).toEqual({ tasks: 2, concurrency: 2 });
  });

  it("0 个任务时并发度仍为 1（避免除以 0 的空池）", () => {
    expect(parallelConcurrency(0).concurrency).toBe(1);
  });
});
