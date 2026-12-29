import { describe, expect, it } from "vitest";
import type { LlmChunk, LlmClient } from "../../packages/core/src/llm/index.ts";
import type { ScreenStatusPayload } from "../../packages/contracts/src/screen.ts";
import { ScreenLeaseRegistry } from "../../packages/shell/src/main/screen/browserGate.ts";
import type { WindowsAgentEvent, WindowsAgentClient, WindowsObservedFrame } from "../../packages/shell/src/main/screen/windowsAgentClient.ts";
import { WindowsScreenRuntime } from "../../packages/shell/src/main/screen/windowsRuntime.ts";

class Scripts implements LlmClient {
  private index = 0;
  constructor(private readonly scripts: LlmChunk[][]) {}
  async *invoke(): AsyncIterable<LlmChunk> {
    for (const chunk of this.scripts[this.index++] ?? [{ kind: "done" as const }]) yield chunk;
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("wait timeout");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function allowDesktopPermission(
  runtime: WindowsScreenRuntime,
  statuses: readonly ScreenStatusPayload[],
): Promise<void> {
  await waitFor(() => Boolean(statuses.at(-1)?.pendingApproval?.desktop));
  const pending = statuses.at(-1)!.pendingApproval!;
  const runId = statuses.at(-1)!.runId!;
  expect(pending.desktop).toMatchObject({ process: "notepad", windowTitle: "测试" });
  const answered = await runtime.answer({
    runId,
    requestId: pending.requestId,
    decision: "allowOnce",
  });
  expect(answered.ok).toBe(true);
}

function fakeClient(frame: WindowsObservedFrame) {
  let listener: ((event: WindowsAgentEvent) => void) | null = null;
  const acts: Array<Record<string, unknown>> = [];
  const client = {
    starts: 0,
    picks: 0,
    stops: 0,
    async start() {
      this.starts += 1;
    },
    async pick() {
      this.picks += 1;
      return [{
        id: "w1",
        label: "记事本 · 测试",
        process: "notepad",
        title: "测试",
        width: 200,
        height: 120,
      }];
    },
    async observe() {
      return frame;
    },
    async resolve(_windowId: string, _epoch: number, target: { ref?: string; x?: number; y?: number }) {
      if (
        target.x !== undefined &&
        target.y !== undefined &&
        target.x >= 70 &&
        target.x < 150 &&
        target.y >= 40 &&
        target.y < 70
      ) {
        return {
          role: "edit",
          name: "密码",
          x: 90,
          y: 60,
          point: { x: target.x, y: target.y },
          box: { left: 70, top: 40, width: 80, height: 30 },
          identity: "rid:password",
          confidence: "high" as const,
          enabled: true,
          focused: false,
          password: true,
        };
      }
      const point = target.ref
        ? { x: 60, y: 35 }
        : { x: target.x ?? 40, y: target.y ?? 30 };
      const box = target.ref
        ? { left: 20, top: 20, width: 80, height: 30 }
        : { left: Math.max(0, point.x - 20), top: 20, width: 80, height: 30 };
      return {
        ...(target.ref ? { ref: target.ref } : {}),
        role: target.ref === "#w1" ? "button" : "edit",
        name: target.ref === "#w1" ? "普通按钮" : "备注",
        x: point.x,
        y: point.y,
        point,
        box,
        identity: target.ref ? `rid:${target.ref}` : "rid:coordinate",
        confidence: "high" as const,
        enabled: true,
        focused: false,
        password: false,
      };
    },
    async act(input: Record<string, unknown>) {
      acts.push(input);
      return { sent: 2, expected: 2, phase: "delivered_unverified" as const };
    },
    async cancel() {
      return { ok: true };
    },
    async release() {
      return { ok: true };
    },
    onEvent(next: (event: WindowsAgentEvent) => void) {
      listener = next;
      return () => {
        if (listener === next) listener = null;
      };
    },
    emit(event: WindowsAgentEvent) {
      listener?.(event);
    },
    stop() {
      this.stops += 1;
      listener = null;
    },
  };
  return { client: client as unknown as WindowsAgentClient, actual: client, acts };
}

function observedFrame(): WindowsObservedFrame {
  return {
    windowId: "w1",
    epoch: 1,
    image: "AA==",
    width: 100,
    height: 60,
    physicalWidth: 200,
    physicalHeight: 120,
    rect: { x: 100, y: 80, width: 200, height: 120 },
    title: "测试窗口",
    processName: "notepad",
    processId: 7,
    processBirth: "123",
    topology: 9,
    uiaComplete: true,
    masked: false,
    controls: [
      { ref: "#w1", role: "button", name: "普通按钮", x: 20, y: 20, width: 80, height: 30, enabled: true, focused: false },
      { ref: "#w2", role: "edit", name: "备注", x: 20, y: 70, width: 100, height: 30, enabled: true, focused: false },
    ],
  };
}

describe("Windows 桌面屏幕运行", () => {
  it("选择窗口后以 UIA 引用点击，独立指针按 DIP 对齐并在结束后撤灯", async () => {
    const fake = fakeClient(observedFrame());
    const lease = new ScreenLeaseRegistry();
    const pointerEvents: Array<Record<string, unknown>> = [];
    const statuses: ScreenStatusPayload[] = [];
    const llm = new Scripts([
      [{ kind: "text", text: '{"op":"click","target":{"ref":"#w1"}}\n' }, { kind: "done" }],
      [{ kind: "text", text: '{"op":"done"}\n' }, { kind: "done" }],
      [{ kind: "text", text: '{"matches":true,"proven":true}' }, { kind: "done" }],
    ]);
    const runtime = new WindowsScreenRuntime({
      getClient: () => fake.client,
      createLlm: () => llm,
      lease,
      pushStatus: (status) => statuses.push(status),
      toDipRect: (rect) => ({ ...rect, x: rect.x / 1.25, y: rect.y / 1.25, width: rect.width / 1.25, height: rect.height / 1.25 }),
      getPointer: () => ({
        setArea: (rect) => pointerEvents.push({ kind: "area", rect }),
        moveTo: (x, y) => pointerEvents.push({ kind: "move", x, y }),
        highlight: (rect) => pointerEvents.push({ kind: "highlight", rect }),
        chip: (text) => pointerEvents.push({ kind: "chip", text }),
        click: (x, y) => pointerEvents.push({ kind: "click", x, y }),
        hold: (active) => pointerEvents.push({ kind: "hold", active }),
        hide: () => pointerEvents.push({ kind: "hide" }),
      }),
    });
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "windows" });
    expect(picked.ok).toBe(true);
    const started = await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "agent",
      goal: "点击普通按钮",
    });
    expect(started.ok).toBe(true);
    expect(statuses.at(-1)?.pendingApproval?.desktop).toMatchObject({
      process: "notepad",
      windowTitle: "测试",
    });
    await allowDesktopPermission(runtime, statuses);
    await waitFor(() => !runtime.isActive());
    await waitFor(() => pointerEvents.some((item) => item.kind === "hide"), 1_500);
    expect(statuses.at(-1)).toMatchObject({ runStatus: "done", mode: "agent" });
    expect(fake.acts).toHaveLength(1);
    expect(fake.acts[0]).toMatchObject({
      windowId: "w1",
      action: { op: "click", x: 60, y: 35 },
    });
    expect(pointerEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "area", rect: expect.objectContaining({ width: 160, height: 96 }) }),
      expect.objectContaining({ kind: "hold", active: true }),
      expect.objectContaining({ kind: "move", x: 48, y: 28 }),
      expect.objectContaining({ kind: "click", x: 48, y: 28 }),
      expect.objectContaining({ kind: "hide" }),
    ]));
    expect(lease.current()).toBeUndefined();
  });

  it("物理输入事件使活动桌面租约立即撤销，后续动作不再发送", async () => {
    const fake = fakeClient(observedFrame());
    const lease = new ScreenLeaseRegistry();
    const statuses: ScreenStatusPayload[] = [];
    let releaseInvoke!: () => void;
    const blocking: LlmClient = {
      async *invoke() {
        await new Promise<void>((resolve) => {
          releaseInvoke = resolve;
        });
      },
    };
    const runtime = new WindowsScreenRuntime({
      getClient: () => fake.client,
      createLlm: () => blocking,
      lease,
      pushStatus: (status) => statuses.push(status),
    });
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "windows" });
    const started = await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "agent",
      goal: "等待",
    });
    expect(started.ok).toBe(true);
    await waitFor(() => runtime.isActive());
    fake.actual.emit({ event: "takeover", reason: "mouse", windowId: "w1" });
    expect(runtime.isActive()).toBe(false);
    expect(lease.current()).toBeUndefined();
    expect(statuses.at(-1)).toMatchObject({ blockReason: "USER_TAKEOVER" });
    releaseInvoke?.();
  });

  it("坐标落到密码控件时 PASSWORD_FIELD 阻断且零输入", async () => {
    const fake = fakeClient(observedFrame());
    const statuses: ScreenStatusPayload[] = [];
    const llm = new Scripts([
      [{ kind: "text", text: '{"op":"click","target":{"x":45,"y":30}}\n' }, { kind: "done" }],
    ]);
    const runtime = new WindowsScreenRuntime({
      getClient: () => fake.client,
      createLlm: () => llm,
      pushStatus: (status) => statuses.push(status),
    });
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "windows" });
    await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "agent",
      goal: "点击密码",
    });
    await allowDesktopPermission(runtime, statuses);
    await waitFor(() => !runtime.isActive());
    expect(fake.acts).toEqual([]);
    expect(statuses.at(-1)).toMatchObject({ runStatus: "blocked", blockReason: "STRATEGY_DENIED" });
  });

  it("用户不允许桌面操作时在首个观察和输入前停止并释放租约", async () => {
    const fake = fakeClient(observedFrame());
    const lease = new ScreenLeaseRegistry();
    const statuses: ScreenStatusPayload[] = [];
    const runtime = new WindowsScreenRuntime({
      getClient: () => fake.client,
      createLlm: () => new Scripts([]),
      lease,
      pushStatus: (status) => statuses.push(status),
    });
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "windows" });
    const started = await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "agent",
      goal: "不要操作",
    });
    expect(started.ok).toBe(true);
    await waitFor(() => Boolean(statuses.at(-1)?.pendingApproval?.desktop));
    const pending = statuses.at(-1)!.pendingApproval!;
    await runtime.answer({
      runId: statuses.at(-1)!.runId!,
      requestId: pending.requestId,
      decision: "deny",
    });
    await waitFor(() => !runtime.isActive());
    expect(fake.acts).toEqual([]);
    expect(lease.current()).toBeUndefined();
    expect(statuses.at(-1)).toMatchObject({ blockReason: "DESKTOP_DENIED" });
  });

  it("桌面会话允许后普通坐标动作不再重复弹批准，但仍保留置信度门槛", async () => {
    const fake = fakeClient(observedFrame());
    const statuses: ScreenStatusPayload[] = [];
    const llm = new Scripts([
      [{ kind: "text", text: '{"op":"click","target":{"x":20,"y":20}}\n' }, { kind: "done" }],
      [{ kind: "text", text: '{"op":"done"}\n' }, { kind: "done" }],
      [{ kind: "text", text: '{"matches":true,"proven":true}' }, { kind: "done" }],
    ]);
    const runtime = new WindowsScreenRuntime({
      getClient: () => fake.client,
      createLlm: () => llm,
      pushStatus: (status) => statuses.push(status),
    });
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "windows" });
    await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "agent",
      goal: "点击坐标",
    });
    await allowDesktopPermission(runtime, statuses);
    await waitFor(() => !runtime.isActive());
    expect(fake.acts).toHaveLength(1);
    expect(fake.acts[0]).toMatchObject({ action: { op: "click", x: 41, y: 41 } });
    const approvals = statuses
      .map((status) => status.pendingApproval?.requestId)
      .filter((value): value is string => Boolean(value));
    expect(new Set(approvals).size).toBe(1);
  });

  it("桌面屏幕总开关关闭时拒绝选择与启动，关闭瞬间撤销活动任务并停止原生助手", async () => {
    const fake = fakeClient(observedFrame());
    const lease = new ScreenLeaseRegistry();
    const statuses: ScreenStatusPayload[] = [];
    let enabled = false;
    const runtime = new WindowsScreenRuntime({
      getClient: () => fake.client,
      getEnabled: () => enabled,
      createLlm: () => new Scripts([]),
      lease,
      pushStatus: (status) => statuses.push(status),
    });

    const blocked = await runtime.pick({ sessionId: "sess-1", kind: "windows" });
    expect(blocked).toMatchObject({ ok: false, error: "DESKTOP_SCREEN_OPERATION_DISABLED" });
    expect(fake.actual.starts).toBe(0);
    expect(fake.actual.picks).toBe(0);

    enabled = true;
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "windows" });
    expect(picked.ok).toBe(true);
    const scopeId = picked.status!.candidates![0]!.scopeId;
    enabled = false;
    const blockedStart = await runtime.start({
      sessionId: "sess-1",
      scopeId,
      mode: "observe",
      goal: "不应启动",
    });
    expect(blockedStart).toMatchObject({ ok: false, error: "DESKTOP_SCREEN_OPERATION_DISABLED" });
    expect(runtime.isActive()).toBe(false);

    enabled = true;
    const pickedAgain = await runtime.pick({ sessionId: "sess-1", kind: "windows" });
    const started = await runtime.start({
      sessionId: "sess-1",
      scopeId: pickedAgain.status!.candidates![0]!.scopeId,
      mode: "agent",
      goal: "等待关闭总开关",
    });
    expect(started.ok).toBe(true);
    expect(runtime.isActive()).toBe(true);
    enabled = false;
    runtime.disable();
    expect(runtime.isActive()).toBe(false);
    expect(runtime.hasPick("sess-1", pickedAgain.status!.candidates![0]!.scopeId)).toBe(false);
    expect(statuses.at(-1)).toMatchObject({ phase: "stopped", blockReason: "DESKTOP_DENIED" });
    expect(lease.current()).toBeUndefined();
    expect(fake.actual.stops).toBeGreaterThanOrEqual(1);
  });
});
