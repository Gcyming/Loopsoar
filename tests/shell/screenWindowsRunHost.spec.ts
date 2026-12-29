import { describe, expect, it } from "vitest";
import type { ScreenCommand, Stamp } from "../../packages/core/src/screen/index.ts";
import { ScreenApprovalTable } from "../../packages/shell/src/main/screen/approval.ts";
import type {
  WindowsAgentClient,
  WindowsObservedFrame,
  WindowsResolvedTarget,
} from "../../packages/shell/src/main/screen/windowsAgentClient.ts";
import { WindowsRunHost } from "../../packages/shell/src/main/screen/windowsRunHost.ts";

function frame(): WindowsObservedFrame {
  return {
    windowId: "w1",
    epoch: 1,
    image: "AA==",
    width: 200,
    height: 120,
    physicalWidth: 200,
    physicalHeight: 120,
    rect: { x: 50, y: 60, width: 200, height: 120 },
    title: "测试窗口",
    processName: "fixture",
    processId: 7,
    processBirth: "123",
    topology: 9,
    uiaComplete: true,
    masked: false,
    dpiAwareness: "per-monitor-v2",
    controls: [
      { ref: "#w1", role: "button", name: "搜索", x: 20, y: 20, width: 80, height: 30, enabled: true, focused: false },
    ],
  };
}

function resolved(overrides: Partial<WindowsResolvedTarget> = {}): WindowsResolvedTarget {
  return {
    ref: "#w1",
    role: "button",
    name: "搜索",
    x: 123,
    y: 45,
    point: { x: 123, y: 45 },
    box: { left: 100, top: 30, width: 50, height: 30 },
    identity: "rid:1.2.3",
    confidence: "high",
    enabled: true,
    focused: false,
    password: false,
    ...overrides,
  };
}

function setup(options: {
  target?: WindowsResolvedTarget;
  actError?: Error;
  settle?: () => Promise<void>;
} = {}) {
  const calls = {
    act: [] as Array<Record<string, unknown>>,
    pointer: [] as Array<Record<string, unknown>>,
  };
  const client = {
    async observe() {
      return frame();
    },
    async resolve() {
      return options.target ?? resolved();
    },
    async act(input: Record<string, unknown>) {
      calls.act.push(input);
      if (options.actError) throw options.actError;
      return { sent: 2, expected: 2, phase: "delivered_unverified" as const };
    },
    async cancel() {
      return { ok: true };
    },
  } as unknown as WindowsAgentClient;
  const host = new WindowsRunHost({
    runId: "run-1",
    sessionId: "session-1",
    scopeId: "scope-1",
    revision: 1,
    epoch: 1,
    goal: "点击搜索",
    mode: "agent",
    windowId: "w1",
    client,
    approval: new ScreenApprovalTable(),
    pointer: {
      setArea: (rect) => calls.pointer.push({ kind: "area", rect }),
      moveTo: (x, y) => calls.pointer.push({ kind: "move", x, y }),
      highlight: (rect) => calls.pointer.push({ kind: "highlight", rect }),
      click: (x, y) => calls.pointer.push({ kind: "click", x, y }),
      chip: (text) => calls.pointer.push({ kind: "chip", text }),
      hold: (active) => calls.pointer.push({ kind: "hold", active }),
      hide: () => calls.pointer.push({ kind: "hide" }),
      ...(options.settle ? { settle: options.settle } : { settle: async () => undefined }),
    },
    controlState: () => "agent",
    valid: () => true,
    signal: new AbortController().signal,
  });
  return { host, calls };
}

async function observation(host: WindowsRunHost): Promise<Stamp> {
  return (await host.observe(new AbortController().signal)).stamp;
}

const clickSearch = { op: "click", target: { ref: "#w1" } } as ScreenCommand;

describe("WindowsRunHost 目标置信度与视觉一致性", () => {
  it("高亮、指针与最终输入统一采用解析出的安全点，而不是另算框中心", async () => {
    const { host, calls } = setup();
    const stamp = await observation(host);
    const outcome = await host.dispatch(stamp, clickSearch, new AbortController().signal);
    expect(outcome.delivery).toBe("delivered_unverified");
    expect(calls.pointer).toContainEqual({ kind: "move", x: 123, y: 45 });
    expect(calls.pointer).toContainEqual({
      kind: "highlight",
      rect: { x: 100, y: 30, width: 50, height: 30 },
    });
    expect(calls.act[0]).toMatchObject({
      action: { op: "click", x: 123, y: 45 },
      targets: {
        target: {
          ref: "#w1",
          identity: "rid:1.2.3",
          point: { x: 123, y: 45 },
          box: { left: 100, top: 30, width: 50, height: 30 },
          confidence: "high",
        },
      },
    });
  });

  it("低置信度解析结果不显示目标框且零输入", async () => {
    const { host, calls } = setup({
      target: resolved({ confidence: "low", confidenceReason: "hit is only the root window" }),
    });
    const stamp = await observation(host);
    const outcome = await host.dispatch(stamp, clickSearch, new AbortController().signal);
    expect(outcome).toMatchObject({ delivery: "not_sent", code: "TARGET_AMBIGUOUS" });
    expect(calls.act).toEqual([]);
    expect(calls.pointer.some((item) => item.kind === "highlight" && item.rect !== null)).toBe(false);
  });

  it("宽泛容器引用允许只读指引，但不能作为真实输入目标", async () => {
    const { host, calls } = setup({
      target: resolved({ confidence: "medium", confidenceReason: "broad container" }),
    });
    const stamp = await observation(host);
    const blocked = await host.dispatch(stamp, clickSearch, new AbortController().signal);
    expect(blocked).toMatchObject({ delivery: "not_sent", code: "TARGET_AMBIGUOUS" });
    expect(calls.act).toEqual([]);

    const guided = await host.dispatch(
      stamp,
      { op: "inspect", target: { ref: "#w1" } } as ScreenCommand,
      new AbortController().signal,
    );
    expect(guided).toMatchObject({ delivery: "delivered_unverified", code: "TARGET_INSPECTED" });
    expect(calls.pointer).toContainEqual({
      kind: "highlight",
      rect: { x: 100, y: 30, width: 50, height: 30 },
    });
  });

  it("独立指针尚未落定时不抢发输入，落定后才执行动作", async () => {
    let release!: () => void;
    const settled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { host, calls } = setup({ settle: () => settled });
    const stamp = await observation(host);
    const pending = host.dispatch(stamp, clickSearch, new AbortController().signal);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.act).toEqual([]);
    release();
    await expect(pending).resolves.toMatchObject({ delivery: "delivered_unverified" });
    expect(calls.act).toHaveLength(1);
  });

  it("动作前目标已移动时零点击涟漪、撤回高亮并报告 TARGET_MOVED", async () => {
    const { host, calls } = setup({ actError: new Error("TARGET_MOVED") });
    const stamp = await observation(host);
    const outcome = await host.dispatch(stamp, clickSearch, new AbortController().signal);
    expect(outcome).toMatchObject({ delivery: "not_sent", code: "TARGET_MOVED" });
    expect(calls.pointer.some((item) => item.kind === "click")).toBe(false);
    expect(calls.pointer.at(-1)).toEqual({ kind: "highlight", rect: null });
  });
});
