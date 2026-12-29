import { describe, expect, it, vi } from "vitest";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { AskBus, type AskUserAnswer } from "../../packages/shell/src/main/askBus.ts";
import {
  buildScreenTargetOptions,
  registerScreenAgentTools,
  SCREEN_OPERATE_TOOL_NAME,
} from "../../packages/shell/src/main/screenAgentTools.ts";
import type { ScreenActionResult, ScreenPickInput } from "../../packages/contracts/src/screen.ts";

function setup(options: {
  answers: AskUserAnswer[];
  active?: boolean;
  desktopEnabled?: boolean;
  browserCandidates?: Array<{ scopeId: string; label: string; detail?: string }>;
  windowsCandidates?: Array<{ scopeId: string; label: string; detail?: string }>;
  startResult?: ScreenActionResult;
}) {
  const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
  const bus = new AskBus({
    push: (event, payload) => {
      const record = payload as Record<string, unknown>;
      events.push({ event, payload: record });
      if (event !== "ask:user") return;
      const answer = options.answers.shift();
      if (!answer) return;
      queueMicrotask(() => bus.resolve(String(record.requestId), answer));
    },
  });
  const pick = vi.fn(async (input: ScreenPickInput): Promise<ScreenActionResult> => ({
    ok: true,
    status: {
      sessionId: input.sessionId,
      phase: "picking",
      candidates: input.kind === "browser"
        ? (options.browserCandidates ?? []).map((item) => ({ ...item, kind: "browser" as const }))
        : (options.windowsCandidates ?? []).map((item) => ({ ...item, kind: "windows" as const })),
    },
  }));
  const start = vi.fn(async (): Promise<ScreenActionResult> => (
    options.startResult ?? {
      ok: true,
      status: { sessionId: "sess-1", phase: "observing", runId: "run-1" },
    }
  ));
  const runtime = {
    pick,
    start,
    isActive: () => options.active === true,
  };
  const registry = new ToolRegistry();
  registerScreenAgentTools(registry, {
    askBus: bus,
    runtime,
    getDesktopEnabled: () => options.desktopEnabled !== false,
  });
  const tool = registry.get(SCREEN_OPERATE_TOOL_NAME)!;
  return { bus, events, pick, start, tool };
}

describe("screen_operate：由智能体发起、用户选择题授权", () => {
  it("先问授权方式，再问具体目标，只有用户选择后才启动屏幕任务", async () => {
    const { events, pick, start, tool } = setup({
      browserCandidates: [{ scopeId: "scope-browser", label: "内置浏览器标签 1", detail: "当前可见范围" }],
      windowsCandidates: [{ scopeId: "scope-win", label: "Windows 窗口 1 · notepad", detail: "记事本 · 编辑窗口" }],
      answers: [
        { choice: "由 Loopsoar 代操作" },
        { choice: "Windows 窗口 1 · notepad" },
      ],
    });

    const result = await tool.execute({
      agentId: "root",
      sessionId: "sess-1",
      platform: {},
      params: {
        goal: "把记事本标题改成周报并保存",
        reason: "需要操作桌面应用",
        recommendedMode: "agent",
      },
    });

    expect(result.ok).toBe(true);
    expect(result.content).toContain("屏幕任务已经启动");
    const askEvents = events.filter((item) => item.event === "ask:user");
    expect(askEvents).toHaveLength(2);
    const first = askEvents[0]!.payload as {
      header?: string;
      options?: Array<{ label: string; recommended?: boolean }>;
    };
    expect(first.header).toBe("屏幕操作授权");
    expect(first.options).toHaveLength(4);
    expect(first.options?.map((item) => item.label)).toContain("暂不使用屏幕");
    expect(first.options?.find((item) => item.label === "由 Loopsoar 代操作")?.recommended).toBe(true);
    const second = askEvents[1]!.payload as { header?: string; options?: Array<{ label: string }> };
    expect(second.header).toBe("选择屏幕范围");
    expect(second.options?.map((item) => item.label)).toContain("Windows 窗口 1 · notepad");
    expect(pick).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledWith({
      sessionId: "sess-1",
      scopeId: "scope-win",
      mode: "agent",
      goal: "把记事本标题改成周报并保存",
    });
  });

  it("用户选择暂不使用屏幕后不枚举目标、不启动任务", async () => {
    const { pick, start, tool } = setup({
      answers: [{ choice: "暂不使用屏幕" }],
    });
    const result = await tool.execute({
      agentId: "root",
      sessionId: "sess-1",
      platform: {},
      params: { goal: "看一下当前窗口" },
    });
    expect(result.ok).toBe(true);
    expect(result.content).toContain("没有授权屏幕操作");
    expect(pick).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
  });

  it("没有可见目标时明确要求用户先打开应用或网页", async () => {
    const { events, start, tool } = setup({
      answers: [{ choice: "只读观察" }],
    });
    const result = await tool.execute({
      agentId: "root",
      sessionId: "sess-1",
      platform: {},
      params: { goal: "读取当前窗口内容" },
    });
    expect(result.ok).toBe(false);
    expect(result.content).toContain("没有可选择的可见");
    expect(events.filter((item) => item.event === "ask:user")).toHaveLength(1);
    expect(start).not.toHaveBeenCalled();
  });

  it("运行时已有屏幕任务或启动失败时返回明确状态", async () => {
    const active = setup({ answers: [], active: true });
    const activeResult = await active.tool.execute({
      agentId: "root",
      sessionId: "sess-1",
      platform: {},
      params: { goal: "看屏幕" },
    });
    expect(activeResult.ok).toBe(false);
    expect(activeResult.content).toContain("已有屏幕任务");
    expect(active.events).toHaveLength(0);

    const failed = setup({
      browserCandidates: [{ scopeId: "scope-browser", label: "内置浏览器标签 1" }],
      answers: [{ choice: "只读观察" }, { choice: "内置浏览器标签 1" }],
      startResult: { ok: false, error: "MODEL_UNAVAILABLE" },
    });
    const failedResult = await failed.tool.execute({
      agentId: "root",
      sessionId: "sess-1",
      platform: {},
      params: { goal: "看屏幕" },
    });
    expect(failedResult.ok).toBe(false);
    expect(failedResult.content).toContain("MODEL_UNAVAILABLE");
  });

  it("重复的窗口标题在选择题里生成唯一标签，仍映射回各自 scopeId", () => {
    const options = buildScreenTargetOptions([
      { scopeId: "s1", kind: "windows", label: "记事本", detail: "窗口 A" },
      { scopeId: "s2", kind: "windows", label: "记事本", detail: "窗口 B" },
    ]);
    expect(options.map((item) => item.label)).toEqual(["记事本", "记事本 · 2"]);
    expect(options.map((item) => item.candidate.scopeId)).toEqual(["s1", "s2"]);
  });

  it("桌面屏幕总开关关闭时只保留浏览器屏幕范围，不枚举也不启动 Windows 目标", async () => {
    const { events, pick, start, tool } = setup({
      desktopEnabled: false,
      browserCandidates: [{ scopeId: "scope-browser", label: "内置浏览器标签 1", detail: "当前可见范围" }],
      windowsCandidates: [{ scopeId: "scope-win", label: "Windows 窗口 1 · notepad", detail: "记事本" }],
      answers: [{ choice: "只读观察" }, { choice: "内置浏览器标签 1" }],
    });
    const result = await tool.execute({
      agentId: "root",
      sessionId: "sess-1",
      platform: {},
      params: { goal: "查看当前网页" },
    });
    expect(result.ok).toBe(true);
    expect(pick.mock.calls.map(([input]) => input.kind)).toEqual(["browser"]);
    const targetAsk = events.find((item) => item.event === "ask:user" && (item.payload as { header?: string }).header === "选择屏幕范围");
    const labels = (targetAsk?.payload.options as Array<{ label: string }> | undefined)?.map((item) => item.label) ?? [];
    expect(labels).toContain("内置浏览器标签 1");
    expect(labels).not.toContain("Windows 窗口 1 · notepad");
    expect(start).toHaveBeenCalledWith({
      sessionId: "sess-1",
      scopeId: "scope-browser",
      mode: "observe",
      goal: "查看当前网页",
    });
  });

  it("桌面总开关关闭且没有浏览器目标时明确阻止桌面任务并指向权限设置", async () => {
    const { pick, start, tool } = setup({
      desktopEnabled: false,
      windowsCandidates: [{ scopeId: "scope-win", label: "Windows 窗口 1 · notepad", detail: "记事本" }],
      answers: [{ choice: "只读观察" }],
    });
    const result = await tool.execute({
      agentId: "root",
      sessionId: "sess-1",
      platform: {},
      params: { goal: "查看桌面窗口" },
    });
    expect(result.ok).toBe(false);
    expect(result.content).toContain("桌面屏幕操作总开关已关闭");
    expect(result.content).toContain("设置 → 权限");
    expect(pick.mock.calls.map(([input]) => input.kind)).toEqual(["browser"]);
    expect(start).not.toHaveBeenCalled();
  });
});
