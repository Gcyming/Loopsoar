import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  __resetHandlerRegistryForTests,
  getHandlerRegistry,
  handleTrusted,
  type AuditEntry,
  type TrustedEventGuard,
  type TrustedIpcDeps,
} from "../../packages/shell/src/main/trustedIpc.ts";
import { localOwner } from "../../packages/shell/src/main/domains/screen.ts";
import {
  BrowserScreenRuntime,
  createDesktopScreenWiring,
  type ScreenFramePipelinePort,
} from "../../packages/shell/src/main/screen/wiring.ts";
import type {
  GatedSurfaceFrame,
  ScreenViewBinding,
  ScreenViewBindingState,
} from "../../packages/shell/src/main/screen/browserSurface.ts";
import type { ScreenStatusPayload } from "../../packages/contracts/src/screen.ts";
import { guardedRemoteCapture } from "../../packages/shell/src/main/gatewayHost.ts";

function fakeBinding(options: { capture?: () => Promise<unknown> } = {}): {
  binding: ScreenViewBinding;
  state: ScreenViewBindingState;
} {
  const state: ScreenViewBindingState = {
    attached: true,
    visible: true,
    navigating: false,
    bounds: { x: 0, y: 0, width: 8, height: 8 },
    nav: 1,
    refs: 0,
  };
  const binding: ScreenViewBinding = {
    sessionId: "default",
    tabId: "tab-1",
    contentsId: 51,
    snapshot: () => state,
    view: {
      webContents: {
        id: 51,
        isDestroyed: () => false,
        capturePage: async () => ({
          getSize: () => ({ width: 8, height: 8 }),
          toBitmap: () => new Uint8Array(8 * 8 * 4).fill(90),
        }),
      },
    },
  };
  if (options.capture) {
    (binding.view.webContents as { capturePage: () => Promise<unknown> }).capturePage = options.capture;
  }
  return { binding, state };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("waitFor timeout");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function fakeDeps(audits: AuditEntry[]): TrustedIpcDeps {
  return {
    ipc: { handle: () => undefined },
    audit: (entry) => {
      audits.push(entry);
    },
  };
}

describe("屏幕 IPC 本机 owner 约束", () => {
  beforeEach(() => {
    __resetHandlerRegistryForTests();
  });

  it("只接受主窗口当前 WebContents 与主 frame 的对象身份", () => {
    const owner = {};
    const main = { url: "loopsoar://app/index.html" };
    expect(localOwner(owner, main, owner, main)).toBe(true);
    expect(localOwner(owner, {}, owner, main)).toBe(false);
    expect(localOwner({}, main, owner, main)).toBe(false);
  });

  it("screen 通道缺少事件级来源谓词时拒绝注册并只审计代码", () => {
    const audits: AuditEntry[] = [];
    expect(() => handleTrusted(fakeDeps(audits), "screen:pick", () => ({ ok: true }))).toThrow(
      /来源谓词/,
    );
    expect(audits.at(-1)).toEqual({
      channel: "screen:pick",
      sender: "-",
      status: "rejected",
      reason: "SCREEN_GUARD_REQUIRED",
    });
  });

  it("同地址子帧或其他窗口被谓词拒绝，审计不写事件、URL 或 payload 细节", async () => {
    const audits: AuditEntry[] = [];
    const owner = {};
    const main = { url: "loopsoar://app/index.html" };
    const guard: TrustedEventGuard = (event) => {
      const candidate = event as { sender?: unknown; senderFrame?: unknown };
      return localOwner(candidate.sender, candidate.senderFrame, owner, main)
        ? null
        : "NOT_LOCAL_OWNER";
    };
    let calls = 0;
    handleTrusted(
      fakeDeps(audits),
      "screen:pick",
      () => {
        calls += 1;
        return { ok: true };
      },
      guard,
    );
    const handler = getHandlerRegistry().get("screen:pick")!.handler;
    await expect(
      handler(
        {
          sender: owner,
          senderFrame: { url: "loopsoar://app/index.html" },
        },
        { sessionId: "sess-1", kind: "browser" },
      ),
    ).rejects.toThrow(/NOT_LOCAL_OWNER/);
    expect(calls).toBe(0);
    expect(audits.at(-1)).toEqual({
      channel: "screen:pick",
      sender: "-",
      status: "rejected",
      reason: "NOT_LOCAL_OWNER",
    });

    const result = await handler(
      {
        sender: owner,
        senderFrame: main,
      },
      { sessionId: "sess-1", kind: "browser" },
    );
    expect(result).toEqual({ ok: true });
    expect(calls).toBe(1);
  });

  it("严格请求拒绝夹带任意 URL、坐标或图像，错误审计也只有代码", async () => {
    const audits: AuditEntry[] = [];
    handleTrusted(
      fakeDeps(audits),
      "screen:start",
      () => ({ ok: true }),
      () => null,
    );
    const handler = getHandlerRegistry().get("screen:start")!.handler;
    await expect(
      handler(
        { senderFrame: { url: "loopsoar://app/index.html" } },
        {
          sessionId: "sess-1",
          scopeId: "scope-1",
          mode: "observe",
          goal: "查看当前页面",
          url: "https://evil.example/",
        },
      ),
    ).rejects.toThrow(/INVALID_PAYLOAD/);
    expect(audits.at(-1)).toEqual({
      channel: "screen:start",
      sender: "-",
      status: "rejected",
      reason: "INVALID_PAYLOAD",
    });
  });

  it("只读运行时先列范围再观察，状态只含短 ID、帧数、耗时与模型位置", async () => {
    const { binding } = fakeBinding();
    const statuses: ScreenStatusPayload[] = [];
    const runtime = new BrowserScreenRuntime({
      getBrowserHost: () => ({ visibleSessionId: () => "default" }),
      pushStatus: (status) => statuses.push(status),
      getModelInfo: () => ({
        location: "cloud",
        available: true,
        provider: "local-test",
        model: "vision-test",
      }),
      pixelOrder: "rgba",
    });
    runtime.attachView(binding);
    runtime.bindBrowserHost({ visibleSessionId: () => "default" });

    const picked = await runtime.pick({ sessionId: "chat-1", kind: "browser" });
    expect(picked.ok).toBe(true);
    expect(picked.status?.phase).toBe("picking");
    expect(picked.status?.candidates).toHaveLength(1);
    expect(picked.status?.candidates?.[0]).toMatchObject({ kind: "browser" });
    expect(JSON.stringify(picked.status)).not.toContain("http");
    expect(JSON.stringify(picked.status)).not.toContain("data:image");

    const scopeId = picked.status!.candidates![0]!.scopeId;
    const started = await runtime.start({
      sessionId: "chat-1",
      scopeId,
      mode: "observe",
      goal: "只读查看当前页面",
    });
    expect(started.ok).toBe(true);
    const runId = started.status!.runId!;
    await waitFor(() => statuses.some((status) => status.progress?.frame === 1));
    const observed = statuses.find((status) => status.progress?.frame === 1)!;
    expect(observed).toMatchObject({
      sessionId: "chat-1",
      phase: "observing",
      runId,
      progress: { frame: 1, observation: 1, processing: "ready" },
      model: { location: "cloud", available: true, provider: "local-test", model: "vision-test" },
    });
    expect(observed.metrics).toMatchObject({
      waitMs: expect.any(Number),
      captureMs: expect.any(Number),
      maskMs: expect.any(Number),
      resizeMs: expect.any(Number),
      gateMs: expect.any(Number),
      encodeMs: expect.any(Number),
      totalMs: expect.any(Number),
    });
    expect(JSON.stringify(statuses)).not.toContain("只读查看当前页面");
    expect(JSON.stringify(statuses)).not.toContain("http");

    const stopped = await runtime.control({ runId, command: "stop" });
    expect(stopped).toMatchObject({
      ok: true,
      status: { phase: "stopped", blockReason: "USER_STOP" },
    });
    expect(runtime.isActive()).toBe(false);
    const countAtStop = statuses.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(statuses.length).toBe(countAtStop);
  });

  it("停止后晚到的在途帧只释放所有权，不再推状态", async () => {
    const { binding } = fakeBinding();
    let resolveCapture!: (frame: GatedSurfaceFrame | null) => void;
    let disposed = 0;
    let released = 0;
    const pipeline: ScreenFramePipelinePort = {
      capture: () => new Promise((resolve) => {
        resolveCapture = resolve;
      }),
      nextDelay: () => 500,
      dispose: () => {
        disposed += 1;
      },
    };
    const statuses: ScreenStatusPayload[] = [];
    const runtime = new BrowserScreenRuntime({
      getBrowserHost: () => ({ visibleSessionId: () => "default" }),
      pushStatus: (status) => statuses.push(status),
      createPipeline: () => pipeline,
      pixelOrder: "rgba",
    });
    runtime.attachView(binding);
    runtime.bindBrowserHost({ visibleSessionId: () => "default" });
    const picked = await runtime.pick({ sessionId: "chat-1", kind: "browser" });
    const started = await runtime.start({
      sessionId: "chat-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "observe",
      goal: "in-flight",
    });
    const runId = started.status!.runId!;
    await runtime.control({ runId, command: "handBack" });
    const countAtStop = statuses.length;
    resolveCapture({
      capture: {},
      decision: {
        emit: true,
        encode: false,
        reason: "initial",
        metrics: {
          waitMs: 0,
          captureMs: 0,
          maskMs: 0,
          resizeMs: 0,
          gateMs: 0,
          encodeMs: 0,
          totalMs: 0,
        },
        nextDelayMs: 500,
      },
      released: false,
      release: () => {
        released += 1;
      },
    } as unknown as GatedSurfaceFrame);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(disposed).toBe(1);
    expect(released).toBe(1);
    expect(statuses.length).toBe(countAtStop);
  });

  it("无可见目标只列空范围，会话切换撤销运行且本地审批不进入 AskBus", async () => {
    const { binding } = fakeBinding();
    const statuses: ScreenStatusPayload[] = [];
    const runtime = new BrowserScreenRuntime({
      getBrowserHost: () => ({ visibleSessionId: () => "other" }),
      pushStatus: (status) => statuses.push(status),
      pixelOrder: "rgba",
    });
    runtime.attachView(binding);
    runtime.bindBrowserHost({ visibleSessionId: () => "other" });
    const empty = await runtime.pick({ sessionId: "chat-1", kind: "browser" });
    expect(empty).toMatchObject({
      ok: false,
      status: { phase: "idle", candidates: [], blockReason: "NO_TARGET" },
    });

    runtime.bindBrowserHost({ visibleSessionId: () => "default" });
    const picked = await runtime.pick({ sessionId: "chat-1", kind: "browser" });
    const started = await runtime.start({
      sessionId: "chat-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "observe",
      goal: "observe",
    });
    const runId = started.status!.runId!;
    runtime.revokeOtherSessions("chat-2", "SESSION_CHANGED");
    expect(statuses.at(-1)).toMatchObject({
      phase: "stopped",
      blockReason: "SESSION_CHANGED",
    });
    expect(runtime.isActive()).toBe(false);
    expect(await runtime.answer({
      runId,
      requestId: "req-none",
      decision: "allowOnce",
    })).toEqual({ ok: false, error: "RUN_NOT_FOUND" });
  });

  it("屏幕运行期间拒绝远程抓屏，并拦截开始操作后才返回的在途截图", async () => {
    expect(await guardedRemoteCapture(() => false, async () => "ordinary-frame")).toBe(
      "ordinary-frame",
    );
    let active = true;
    let called = 0;
    await expect(
      guardedRemoteCapture(
        () => active,
        async () => {
          called += 1;
          return "secret-frame";
        },
      ),
    ).rejects.toThrow(/屏幕操作进行中/);
    expect(called).toBe(0);

    active = false;
    let resolveShot!: (value: string) => void;
    const inFlight = guardedRemoteCapture(
      () => active,
      () => new Promise<string>((resolve) => {
        called += 1;
        resolveShot = resolve;
      }),
    );
    active = true;
    resolveShot("secret-frame");
    await expect(inFlight).rejects.toMatchObject({ statusCode: 423 });
    expect(called).toBe(1);
  });

  it("桌面装配只向主窗口推送状态；模型离线仍可本地只读且不写文件、不输入、不外发", async () => {
    const frame = { url: "loopsoar://app/index.html" };
    const sent: Array<{ channel: string; payload: unknown }> = [];
    const webContents = {
      mainFrame: frame,
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload });
      },
    };
    const window = { isDestroyed: () => false, webContents };
    const { binding } = fakeBinding();
    const wiring = createDesktopScreenWiring({
      getWindow: () => window,
      getBrowserHost: () => ({ visibleSessionId: () => "default" }),
      getDesktopEnabled: () => false,
      getModel: () => {
        throw new Error("offline");
      },
    });
    expect(wiring.getOwner()).toEqual({ sender: webContents, frame });
    const runtime = wiring.runtime as BrowserScreenRuntime;
    runtime.bindBrowserHost({ visibleSessionId: () => "default" });
    runtime.attachView(binding);
    const picked = await runtime.pick({ sessionId: "chat-1", kind: "browser" });
    expect(picked.status?.model).toEqual({ location: "local", available: false });
    await runtime.start({
      sessionId: "chat-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "observe",
      goal: "local-only",
    });
    await waitFor(() => sent.some((item) =>
      (item.payload as ScreenStatusPayload).progress?.frame === 1
    ));
    expect(sent.every((item) => item.channel === "loopsoar:screen:status")).toBe(true);
    expect((sent.at(-1)?.payload as ScreenStatusPayload).model).toEqual({
      location: "local",
      available: false,
    });
    wiring.runtime.disableDesktop();
    expect(wiring.runtime.isActive()).toBe(true);
    const desktopBlocked = await runtime.pick({ sessionId: "chat-1", kind: "windows" });
    expect(desktopBlocked).toMatchObject({ ok: false, error: "DESKTOP_SCREEN_OPERATION_DISABLED" });
    runtime.dispose();

    const source = readFileSync("packages/shell/src/main/screen/wiring.ts", "utf8");
    expect(source).not.toMatch(/node:fs|writeFile|fetch\(|agentClick\(|agentType\(/);
  });
});
