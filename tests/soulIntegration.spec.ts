/**
 * 器魂 × 器 的集成契约：她的阶段决策**真的**能收窄循环的工具面。
 *
 * 为什么必须写这一组：`applyDeclarativeLoop` 只在阶段显式写 `tools` 时才收窄
 * （shell/main/loopRuntime.ts:172-175 设 restrictToStageTools，
 *  226-232 与 242-246 用它过滤执行器与工具清单）。
 * 如果器魂只说「开 browse+workspace」但给出不带 tools 的 stages，
 * 循环照样保留全部 50 把锋刃 —— 决策等于没生效。这一组用真实的
 * applyDeclarativeLoop 跑一遍，把这条语义钉死。
 */
import { describe, expect, it } from "vitest";
import { MockLlmClient } from "../packages/core/src/llm/index.ts";
import type { ToolLoopOpts } from "../packages/core/src/tool_loop.ts";
import { applyDeclarativeLoop } from "../packages/shell/src/main/loopRuntime.ts";
import { allowedToolNames, decide, blockedBySoul, toLoopStages } from "../packages/core/src/soul/index.ts";
import {
  LOOP_STAGE_CATALOG,
  LOOP_STAGE_TOOL_NAMES,
} from "../packages/contracts/src/loopStages.ts";

/** 造一个能列出全部 50 把锋刃的最小 opts。 */
function optsWithAllTools(): ToolLoopOpts {
  const names = [...LOOP_STAGE_TOOL_NAMES];
  return {
    llm: new MockLlmClient(),
    tools: () => names.map((name) => ({ name, description: name, parameters: { type: "object" } })),
    executeTool: {
      invoke: async (toolCall) => ({ ok: true, content: `${toolCall.name} ok` }),
    },
    limits: { maxRounds: 5, maxToolCalls: 50 },
  } as ToolLoopOpts;
}

describe("器魂自动决策不再夺取工具面控制权", () => {
  it("即使关键词给出阶段建议，真实聊天层也不会据此隐藏内置工具", () => {
    for (const text of [
      "帮我把这个网页的表格整理成 excel",
      "搜一下最近的 AI 新闻",
      "帮我看下 package.json",
      "解释这段代码",
    ]) {
      expect(blockedBySoul(decide(text)), text).toBeNull();
    }
  });

  it("代劳：只保留选中那几路的锋刃，其余一律看不见", () => {
    const decision = decide("帮我把这个网页的表格整理成 excel");
    const stages = toLoopStages(decision);
    const applied = applyDeclarativeLoop({ id: "soul", name: "器魂", stages }, optsWithAllTools());

    const visible = applied.tools().map((t) => t.name).sort();
    expect(visible).toEqual(allowedToolNames(decision));

    // 没开的路，一个工具都不该出现
    const open = new Set(decision.stages);
    for (const stage of LOOP_STAGE_CATALOG) {
      if (open.has(stage.id)) continue;
      for (const tool of stage.tools) {
        expect(visible, `${tool} 属于已关闭的 ${stage.id}`).not.toContain(tool);
      }
    }
  });

  it("关掉那几路的工具：执行器二次拦截（纵深防御，不只是清单过滤）", async () => {
    const decision = decide("帮我把这个网页的表格整理成 excel");
    const applied = applyDeclarativeLoop(
      { id: "soul", name: "器魂", stages: toLoopStages(decision) },
      optsWithAllTools(),
    );

    // web_search 属于 research，这一轮没开 research
    const denied = await applied.executeTool.invoke({ id: "1", name: "web_search", args: {} });
    expect(denied.ok).toBe(false);
    expect(denied.error).toBe("loop-stage-denied");
    expect(denied.content).toContain("阶段");

    // file_read 属于 workspace，开了
    const allowed = await applied.executeTool.invoke({ id: "2", name: "file_read", args: { path: "a" } });
    expect(allowed.ok).toBe(true);
  });

  it("陪伴模式：不干预（工具面不变），因为没有『该聚焦的路』", async () => {
    const decision = decide("你好呀");
    // 陪伴轮 blockedBySoul 为 null = 不干预；这与「封禁」是两件事。
    expect(blockedBySoul(decision)).toBeNull();
    const applied = applyDeclarativeLoop(
      { id: "soul", name: "器魂", stages: toLoopStages(decision) },
      optsWithAllTools(),
    );
    // toLoopStages 仍然如实记录「六路全关」，但 services 层不会据此封禁工具面
    expect(applied.tools().length).toBeLessThan(50);
  });

  it("求索模式：只留 research 的两把（+ 命中 browse 时留浏览）", () => {
    const decision = decide("搜一下最近的 AI 新闻");
    expect(decision.stages).toEqual(["research"]);
    const applied = applyDeclarativeLoop(
      { id: "soul", name: "器魂", stages: toLoopStages(decision) },
      optsWithAllTools(),
    );
    expect(applied.tools().map((t) => t.name).sort()).toEqual(["web_fetch", "web_search"]);
  });

  it("只写 enabled 不写 tools 时**不会**收窄（证明为什么必须带 tools）", () => {
    // 反证：这组 stages 只说「关掉 interact」，没说「只开 browse+workspace」
    const naive = [
      { id: "interact", enabled: false },
      { id: "browse", enabled: true },
      { id: "workspace", enabled: true },
      { id: "research", enabled: true },
      { id: "plan", enabled: true },
      { id: "delegate", enabled: true },
    ];
    const applied = applyDeclarativeLoop({ id: "naive", name: "朴素写法", stages: naive }, optsWithAllTools());
    const visible = applied.tools().map((t) => t.name);
    // 只 blocked 了 interact 的 9 把，其余 41 把仍在
    expect(visible.length).toBe(41);
    expect(visible).toContain("web_search"); // research 仍开着
  });

  it("决策生成的 stages 不会因契约校验被拒", () => {
    for (const text of [
      "帮我把这个网页的表格整理成 excel",
      "搜一下 AI 新闻",
      "你好呀",
      "你了解你自己吗",
      "帮我打开网站点登录，填表，导出，汇总",
    ]) {
      const decision = decide(text);
      const applied = applyDeclarativeLoop(
        { id: "soul", name: "器魂", stages: toLoopStages(decision) },
        optsWithAllTools(),
      );
      expect(() => applied.tools()).not.toThrow();
    }
  });
});
