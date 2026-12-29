import { describe, expect, it } from "vitest";
import type { LlmChunk, LlmClient } from "../../packages/core/src/llm/index.ts";
import type { GatedSurfaceFrame } from "../../packages/shell/src/main/screen/browserSurface.ts";
import {
  BrowserScreenRuntime,
  type ScreenBrowserHostPort,
  type ScreenFramePipelinePort,
} from "../../packages/shell/src/main/screen/wiring.ts";
import type { ScreenActionPolicyContext } from "../../packages/shell/src/main/screen/browserGate.ts";
import { createTabRegistry, dropTabRegistry } from "../../packages/shell/src/browserAdapter/refs.ts";
import type { ScreenStatusPayload } from "../../packages/contracts/src/screen.ts";

class Scripts implements LlmClient {
  private index = 0;
  constructor(private readonly scripts: LlmChunk[][]) {}
  async *invoke(): AsyncIterable<LlmChunk> {
    for (const chunk of this.scripts[this.index++] ?? [{ kind: "done" as const }]) {
      yield chunk;
    }
  }
}

function pipeline(released: { count: number }): ScreenFramePipelinePort {
  return {
    trigger: () => undefined,
    nextDelay: () => 500,
    dispose: () => undefined,
    capture: async () => ({
      capture: {},
      decision: {
        emit: true,
        encode: true,
        reason: "forced",
        jpeg: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
        metrics: {
          waitMs: 0,
          captureMs: 1,
          maskMs: 1,
          resizeMs: 1,
          gateMs: 1,
          encodeMs: 1,
          totalMs: 6,
        },
        nextDelayMs: 500,
      },
      released: false,
      release: () => {
        released.count += 1;
      },
    } as unknown as GatedSurfaceFrame),
  };
}

function jpegWithSize(width: number, height: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}

function basePolicy(browserControl = true): ScreenActionPolicyContext {
  return {
    browserControl,
    permissions: { browser: "allow" },
    permissionsHealthy: true,
    policyHealthy: true,
    grantsHealthy: true,
    policyConfig: {
      defaultActions: ["read", "click", "type", "navigate", "upload", "download", "clipboard", "payment"],
      sensitiveConfirm: true,
    },
    control: "idle",
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("wait timeout");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function screenBinding(options: {
  sessionId: string;
  tabId: string;
  contentsId: number;
  url: string;
  title: string;
  visible?: boolean;
}) {
  const visible = options.visible !== false;
  return {
    sessionId: options.sessionId,
    tabId: options.tabId,
    contentsId: options.contentsId,
    snapshot: () => ({
      attached: true,
      visible,
      navigating: false,
      bounds: { x: 0, y: 0, width: 200, height: 120 },
      nav: 1,
      refs: 0,
    }),
    view: {
      webContents: {
        id: options.contentsId,
        isDestroyed: () => false,
        getURL: () => options.url,
        executeJavaScript: async (script: string) => {
          if (script.includes("screen-semantics")) {
            return { ok: true, rects: [], selectValues: [] };
          }
          return true;
        },
        capturePage: async () => ({
          getSize: () => ({ width: 200, height: 120 }),
          toBitmap: () => new Uint8Array(200 * 120 * 4),
        }),
      },
    },
  };
}

describe("屏幕模型闭环 · 真实浏览器宿主集成", () => {
  it("guide 模式用脱敏语义+遮罩图生成标注，done 需新观察验收", async () => {
    const released = { count: 0 };
    const spotlight: Array<Record<string, unknown>> = [];
    let semanticsCalls = 0;
    let tokens: string[] = [];
    const binding = {
      sessionId: "default",
      tabId: "tab-1",
      contentsId: 21,
      snapshot: () => ({
        attached: true,
        visible: true,
        navigating: false,
        bounds: { x: 0, y: 0, width: 200, height: 120 },
        nav: 1,
        refs: 1,
      }),
      view: {
        webContents: {
          id: 21,
          isDestroyed: () => false,
          getURL: () => "https://allowed.example/form",
          executeJavaScript: async (script: string) => {
            if (script.includes("screen-semantics")) {
              semanticsCalls += 1;
              return {
                ok: true,
                rects: [{ x: 2, y: 3, w: 20, h: 10 }],
                selectValues: [],
              };
            }
            if (script.includes("loopsoar:target-point")) {
              return {
                ok: true,
                x: 10,
                y: 12,
                width: 60,
                height: 24,
                tag: "button",
                role: "button",
                text: "确认支付",
                editable: false,
                multiline: false,
                readonly: false,
                disabled: false,
                focused: false,
              };
            }
            return { ok: true };
          },
          capturePage: async () => ({
            getSize: () => ({ width: 200, height: 120 }),
            toBitmap: () => new Uint8Array(200 * 120 * 4),
          }),
        },
      },
    };
    const browser: ScreenBrowserHostPort = {
      visibleSessionId: () => "default",
      getTab: () => ({ id: "tab-1", url: "https://allowed.example/form", title: "表单", loading: false }),
      snapshot: async () => {
        const tab = createTabRegistry();
        tokens.push(tab.token);
        const elements = tab.registry.reset([{
          tag: "button",
          role: "button",
          name: "确认支付",
          selector: "#pay",
        }]);
        return {
          url: "https://allowed.example/form",
          title: "表单",
          text: "不应进入模型摘要的正文",
          elements,
          tabToken: tab.token,
          tabId: "tab-1",
          snapshotGen: 1,
        };
      },
    };
    const statuses: ScreenStatusPayload[] = [];
    const llm = new Scripts([
      [
        { kind: "text", text: '{"op":"label","target":{"ref":"#e1"},"text":"点这里"}\n' },
        { kind: "done" },
      ],
      [
        { kind: "text", text: '{"op":"done"}\n' },
        { kind: "done" },
      ],
      [{ kind: "text", text: '{"matches":true,"proven":true}' }, { kind: "done" }],
    ]);
    const runtime = new BrowserScreenRuntime({
      getBrowserHost: () => browser,
      pushStatus: (status) => statuses.push(status),
      createLlm: () => llm,
      createPipeline: () => pipeline(released),
      getPolicyContext: () => basePolicy(),
      getPointer: () => ({
        moveTo: (x, y) => spotlight.push({ kind: "moveTo", x, y }),
        highlight: (rect) => spotlight.push({ kind: "highlight", rect }),
        chip: (text) => spotlight.push({ kind: "chip", text }),
        click: () => undefined,
      }),
    });
    runtime.attachView(binding);
    runtime.bindBrowserHost(browser);
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "browser" });
    const started = await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "guide",
      goal: "标出确认按钮",
    });
    expect(started.ok).toBe(true);
    await waitFor(() => !runtime.isActive());
    expect(statuses.at(-1)).toMatchObject({ runStatus: "done", mode: "guide" });
    expect(semanticsCalls).toBeGreaterThanOrEqual(1);
    expect(released.count).toBeGreaterThanOrEqual(2);
    expect(spotlight).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "moveTo", x: 10, y: 12 }),
      expect.objectContaining({ kind: "highlight" }),
      expect.objectContaining({ kind: "chip", text: "点这里" }),
    ]));
    for (const token of tokens) dropTabRegistry(token);
  });

  it("agent 模式在确认卡批准后才真实发送输入，接管/停止后释放租约", async () => {
    const released = { count: 0 };
    const events: Array<Record<string, unknown>> = [];
    const pointerEvents: Array<Record<string, unknown>> = [];
    const statuses: ScreenStatusPayload[] = [];
    const tokens: string[] = [];
    let probeStops = 0;
    const userBinding = screenBinding({
      sessionId: "default",
      tabId: "user-tab-1",
      contentsId: 30,
      url: "https://allowed.example/form",
      title: "用户表单",
    });
    const binding = screenBinding({
      sessionId: "sess-1",
      tabId: "agent-tab-1",
      contentsId: 31,
      url: "https://allowed.example/form",
      title: "表单",
    });
    Object.assign(binding.view.webContents, {
      getZoomFactor: () => 1.25,
      sendInputEvent: (event: Record<string, unknown>) => events.push(event),
      insertText: () => undefined,
      executeJavaScript: async (script: string) => {
        if (script.includes("screen-semantics")) {
          return { ok: true, rects: [], selectValues: [] };
        }
        if (script.includes("loopsoar:target-point")) {
          return {
            ok: true,
            x: 10,
            y: 12,
            width: 60,
            height: 24,
            tag: "button",
            role: "button",
            text: "确认支付",
            editable: false,
            multiline: false,
            readonly: false,
            disabled: false,
            focused: false,
          };
        }
        return true;
      },
    });
    let runtime!: BrowserScreenRuntime;
    const browser: ScreenBrowserHostPort = {
      visibleSessionId: () => "default",
      ensureAgentTab: async () => {
        runtime.attachView(binding);
        return "agent-tab-1";
      },
      getTab: (_sessionId, tabId) => tabId === "agent-tab-1"
        ? { id: tabId, url: "https://allowed.example/form", title: "表单", loading: false }
        : tabId === "user-tab-1"
          ? { id: tabId, url: "https://allowed.example/form", title: "用户表单", loading: false }
          : null,
      snapshot: async () => {
        const tab = createTabRegistry();
        tokens.push(tab.token);
        return {
          url: "https://allowed.example/form",
          title: "表单",
          text: "",
          elements: tab.registry.reset([{
            tag: "button",
            role: "button",
            name: "确认支付",
            selector: "#pay",
          }]),
          tabToken: tab.token,
          tabId: "agent-tab-1",
          snapshotGen: 1,
        };
      },
    };
    const llm = new Scripts([
      [
        { kind: "text", text: '{"op":"click","target":{"ref":"#e1"}}\n' },
        { kind: "done" },
      ],
      [
        { kind: "text", text: '{"op":"done"}\n' },
        { kind: "done" },
      ],
      [{ kind: "text", text: '{"matches":true,"proven":true}' }, { kind: "done" }],
    ]);
    runtime = new BrowserScreenRuntime({
      getBrowserHost: () => browser,
      pushStatus: (status) => statuses.push(status),
      createLlm: () => llm,
      createPipeline: () => pipeline(released),
      getPolicyContext: () => basePolicy(),
      getPointer: () => ({
        moveTo: (x, y) => pointerEvents.push({ kind: "moveTo", x, y }),
        highlight: (rect) => pointerEvents.push({ kind: "highlight", rect }),
        chip: (text) => pointerEvents.push({ kind: "chip", text }),
        click: (x, y) => pointerEvents.push({ kind: "click", x, y }),
        hold: (active) => pointerEvents.push({ kind: "hold", active }),
        hide: () => pointerEvents.push({ kind: "hide" }),
      }),
      activityProbe: {
        start: () => true,
        stop: () => {
          probeStops += 1;
        },
      },
    });
    runtime.attachView(userBinding);
    runtime.bindBrowserHost(browser);
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "browser" });
    const started = await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "agent",
      goal: "点击确认",
    });
    expect(started.ok).toBe(true);
    const runId = started.status!.runId!;
    await waitFor(() => statuses.some((status) => status.pendingApproval));
    expect(events).toEqual([]);
    const pending = statuses.find((status) => status.pendingApproval)!.pendingApproval!;
    expect(pending.target).toContain("确认支付");
    expect(await runtime.answer({ runId, requestId: pending.requestId, decision: "allowOnce" })).toMatchObject({
      ok: true,
    });
    await waitFor(() => !runtime.isActive());
    expect(statuses.at(-1)).toMatchObject({ runStatus: "done", mode: "agent" });
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "mouseDown", x: 13, y: 15, button: "left" }),
      expect.objectContaining({ type: "mouseUp", x: 13, y: 15, button: "left" }),
    ]));
    expect(pointerEvents).toEqual(expect.arrayContaining([
      { kind: "hold", active: true },
      { kind: "moveTo", x: 10, y: 12 },
      { kind: "click", x: 10, y: 12 },
      { kind: "hide" },
    ]));
    expect(probeStops).toBeGreaterThanOrEqual(1);
    for (const token of tokens) dropTabRegistry(token);
  });

  it("agent 启动先克隆任务标签并校验 origin；错源或不可见任务页不启动模型且释放租约", async () => {
    let runtime!: BrowserScreenRuntime;
    let llmCalls = 0;
    let attempts = 0;
    const userView = screenBinding({
      sessionId: "user-tabs",
      tabId: "user-tab",
      contentsId: 41,
      url: "https://allowed.example/form",
      title: "用户页面",
    });
    const mismatchedAgentView = screenBinding({
      sessionId: "sess-1",
      tabId: "agent-bad",
      contentsId: 42,
      url: "https://other.example/form",
      title: "错源任务页",
    });
    const hiddenAgentView = screenBinding({
      sessionId: "sess-1",
      tabId: "agent-hidden",
      contentsId: 43,
      url: "https://allowed.example/form",
      title: "隐藏任务页",
      visible: false,
    });
    const browser: ScreenBrowserHostPort = {
      visibleSessionId: () => "user-tabs",
      ensureAgentTab: async (sessionId) => {
        expect(sessionId).toBe("sess-1");
        attempts += 1;
        if (attempts === 1) {
          runtime.attachView(mismatchedAgentView);
          return "agent-bad";
        }
        runtime.attachView(hiddenAgentView);
        return "agent-hidden";
      },
      getTab: (_sessionId, tabId) => {
        if (tabId === "user-tab") {
          return { id: tabId, url: "https://allowed.example/form", title: "用户页面", loading: false };
        }
        if (tabId === "agent-bad") {
          return { id: tabId, url: "https://other.example/form", title: "错源任务页", loading: false };
        }
        if (tabId === "agent-hidden") {
          return { id: tabId, url: "https://allowed.example/form", title: "隐藏任务页", loading: false };
        }
        return null;
      },
      snapshot: async () => {
        throw new Error("应在 origin/可见性校验之后才读取快照");
      },
    };
    const release = { count: 0 };
    runtime = new BrowserScreenRuntime({
      getBrowserHost: () => browser,
      pushStatus: () => undefined,
      createLlm: () => {
        llmCalls += 1;
        return new Scripts([]);
      },
      createPipeline: () => pipeline(release),
      getPolicyContext: () => basePolicy(),
      activityProbe: { start: () => true, stop: () => undefined },
    });
    runtime.attachView(userView);
    runtime.bindBrowserHost(browser);

    for (const expected of ["ORIGIN_MISMATCH", "AGENT_TAB_UNAVAILABLE"]) {
      const picked = await runtime.pick({ sessionId: "sess-1", kind: "browser" });
      expect(picked.ok).toBe(true);
      expect(await runtime.start({
        sessionId: "sess-1",
        scopeId: picked.status!.candidates![0]!.scopeId,
        mode: "agent",
        goal: "操作任务页",
      })).toMatchObject({ ok: false, error: expected });
      expect(runtime.isActive()).toBe(false);
    }
    expect(llmCalls).toBe(0);
    expect(release.count).toBe(0);
  });

  it("agent 启动成功时观察来自新建任务标签，而不是用户选中的原标签", async () => {
    let runtime!: BrowserScreenRuntime;
    const observedTabs: string[] = [];
    const userView = screenBinding({
      sessionId: "user-tabs",
      tabId: "user-tab",
      contentsId: 51,
      url: "https://allowed.example/form",
      title: "用户页面",
    });
    const agentView = screenBinding({
      sessionId: "sess-1",
      tabId: "agent-tab",
      contentsId: 52,
      url: "https://allowed.example/form",
      title: "任务页面",
    });
    const token = createTabRegistry();
    const browser: ScreenBrowserHostPort = {
      visibleSessionId: () => "user-tabs",
      ensureAgentTab: async () => {
        runtime.attachView(agentView);
        return "agent-tab";
      },
      getTab: (_sessionId, tabId) => tabId === "agent-tab"
        ? { id: tabId, url: "https://allowed.example/form", title: "任务页面", loading: false }
        : tabId === "user-tab"
          ? { id: tabId, url: "https://allowed.example/form", title: "用户页面", loading: false }
          : null,
      snapshot: async (_sessionId, tabId) => {
        observedTabs.push(tabId ?? "");
        return {
          url: "https://allowed.example/form",
          title: tabId === "agent-tab" ? "任务页面" : "用户页面",
          text: "",
          elements: token.registry.reset([{
            tag: "button",
            role: "button",
            name: "继续",
            selector: "#go",
          }]),
          tabToken: token.token,
          tabId,
          snapshotGen: 1,
        };
      },
    };
    const llm = new Scripts([
      [{ kind: "text", text: '{"op":"say","text":"已接管任务页"}\n' }, { kind: "done" }],
      [{ kind: "text", text: '{"op":"done"}\n' }, { kind: "done" }],
      [{ kind: "text", text: '{"matches":false,"proven":false}' }, { kind: "done" }],
      [{ kind: "text", text: '{"op":"done"}\n' }, { kind: "done" }],
      [{ kind: "text", text: '{"matches":false,"proven":false}' }, { kind: "done" }],
    ]);
    runtime = new BrowserScreenRuntime({
      getBrowserHost: () => browser,
      pushStatus: () => undefined,
      createLlm: () => llm,
      createPipeline: () => pipeline({ count: 0 }),
      getPolicyContext: () => basePolicy(),
      activityProbe: { start: () => true, stop: () => undefined },
    });
    runtime.attachView(userView);
    runtime.bindBrowserHost(browser);
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "browser" });
    expect(picked.ok).toBe(true);
    const started = await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "agent",
      goal: "确认任务页",
    });
    expect(started.ok).toBe(true);
    await waitFor(() => !runtime.isActive());
    expect(observedTabs.length).toBeGreaterThanOrEqual(1);
    expect(observedTabs.every((tab) => tab === "agent-tab")).toBe(true);
    dropTabRegistry(token.token);
  });

  it("模型图像坐标按 100x60→CSS 200x120 投影，再按页面 zoom 只量化一次", async () => {
    const events: Array<Record<string, unknown>> = [];
    const tokens: string[] = [];
    const binding = screenBinding({
      sessionId: "sess-1",
      tabId: "agent-tab",
      contentsId: 61,
      url: "https://allowed.example/canvas",
      title: "画布",
    });
    Object.assign(binding.view.webContents, {
      getZoomFactor: () => 1.25,
      sendInputEvent: (event: Record<string, unknown>) => events.push(event),
      executeJavaScript: async (script: string) => {
        if (script.includes("screen-semantics")) {
          return { ok: true, rects: [], selectValues: [] };
        }
        if (script.includes("loopsoar:point-probe")) {
          return {
            ok: true,
            x: 101,
            y: 61,
            width: 80,
            height: 40,
            tag: "canvas",
            role: "button",
            text: "画布确认",
            editable: false,
            multiline: false,
            readonly: false,
            disabled: false,
            focused: false,
          };
        }
        return { ok: true };
      },
    });
    const browser: ScreenBrowserHostPort = {
      visibleSessionId: () => "sess-1",
      ensureAgentTab: async () => "agent-tab",
      getTab: () => ({ id: "agent-tab", url: "https://allowed.example/canvas", title: "画布", loading: false }),
      snapshot: async () => {
        const tab = createTabRegistry();
        tokens.push(tab.token);
        return {
          url: "https://allowed.example/canvas",
          title: "画布",
          text: "",
          elements: tab.registry.reset([{
            tag: "canvas",
            role: "button",
            name: "画布确认",
            selector: "#canvas",
          }]),
          tabToken: tab.token,
          tabId: "agent-tab",
          snapshotGen: 1,
        };
      },
    };
    const projectedPipeline: ScreenFramePipelinePort = {
      trigger: () => undefined,
      nextDelay: () => 500,
      dispose: () => undefined,
      capture: async () => ({
        capture: {
          projection: {
            content: { x: 0, y: 0, w: 400, h: 240 },
            source: { x: 0, y: 0, w: 200, h: 120 },
            unit: "css",
          },
        },
        decision: {
          emit: true,
          encode: true,
          reason: "forced",
          jpeg: jpegWithSize(100, 60),
          metrics: {
            waitMs: 0,
            captureMs: 1,
            maskMs: 1,
            resizeMs: 1,
            gateMs: 1,
            encodeMs: 1,
            totalMs: 6,
          },
          nextDelayMs: 500,
        },
        released: false,
        release: () => undefined,
      } as unknown as GatedSurfaceFrame),
    };
    const llm = new Scripts([
      [{ kind: "text", text: '{"op":"click","target":{"x":50,"y":30}}\n' }, { kind: "done" }],
      [{ kind: "text", text: '{"op":"done"}\n' }, { kind: "done" }],
      [{ kind: "text", text: '{"matches":true,"proven":true}' }, { kind: "done" }],
    ]);
    const runtime = new BrowserScreenRuntime({
      getBrowserHost: () => browser,
      pushStatus: () => undefined,
      createLlm: () => llm,
      createPipeline: () => projectedPipeline,
      getPolicyContext: () => basePolicy(),
      activityProbe: { start: () => true, stop: () => undefined },
    });
    runtime.attachView(binding);
    runtime.bindBrowserHost(browser);
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "browser" });
    const started = await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "agent",
      goal: "点击画布",
    });
    expect(started.ok).toBe(true);
    await waitFor(() => !runtime.isActive());
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "mouseDown", x: 126, y: 76, button: "left" }),
      expect.objectContaining({ type: "mouseUp", x: 126, y: 76, button: "left" }),
    ]));
    for (const token of tokens) dropTabRegistry(token);
  });

  it("crop 返回已遮罩的高清局部图与对应 CSS 投影，不把全帧重新送给模型", async () => {
    const prompts: string[] = [];
    const encoderCalls: Array<{ width: number; height: number }> = [];
    const tokens: string[] = [];
    const binding = screenBinding({
      sessionId: "sess-1",
      tabId: "agent-tab",
      contentsId: 71,
      url: "https://allowed.example/small",
      title: "小目标",
    });
    Object.assign(binding.view.webContents, {
      executeJavaScript: async (script: string) => {
        if (script.includes("screen-semantics")) {
          return { ok: true, rects: [], selectValues: [] };
        }
        if (script.includes("loopsoar:target-point")) {
          return {
            ok: true,
            x: 50,
            y: 42,
            width: 60,
            height: 24,
            box: { left: 20, top: 30, width: 60, height: 24 },
            tag: "button",
            role: "button",
            text: "精细目标",
            editable: false,
            multiline: false,
            readonly: false,
            disabled: false,
            focused: false,
          };
        }
        return true;
      },
    });
    const browser: ScreenBrowserHostPort = {
      visibleSessionId: () => "sess-1",
      ensureAgentTab: async () => "agent-tab",
      getTab: () => ({ id: "agent-tab", url: "https://allowed.example/small", title: "小目标", loading: false }),
      snapshot: async () => {
        const tab = createTabRegistry();
        tokens.push(tab.token);
        return {
          url: "https://allowed.example/small",
          title: "小目标",
          text: "",
          elements: tab.registry.reset([{
            tag: "button",
            role: "button",
            name: "精细目标",
            selector: "#small",
          }]),
          tabToken: tab.token,
          tabId: "agent-tab",
          snapshotGen: 1,
        };
      },
    };
    const croppedPipeline: ScreenFramePipelinePort = {
      trigger: () => undefined,
      nextDelay: () => 500,
      dispose: () => undefined,
      capture: async () => ({
        capture: {
          image: {
            width: 200,
            height: 120,
            data: new Uint8Array(200 * 120 * 4),
            released: false,
          },
          projection: {
            content: { x: 0, y: 0, w: 200, h: 120 },
            source: { x: 0, y: 0, w: 200, h: 120 },
            unit: "css",
          },
        },
        decision: {
          emit: true,
          encode: true,
          reason: "forced",
          jpeg: jpegWithSize(100, 60),
          metrics: {
            waitMs: 0,
            captureMs: 1,
            maskMs: 1,
            resizeMs: 1,
            gateMs: 1,
            encodeMs: 1,
            totalMs: 6,
          },
          nextDelayMs: 500,
        },
        released: false,
        release: () => undefined,
      } as unknown as GatedSurfaceFrame),
    };
    const llm: LlmClient = {
      async *invoke(req): AsyncIterable<LlmChunk> {
        prompts.push(JSON.stringify(req.messages));
        if (prompts.length === 1) {
          yield { kind: "text", text: '{"op":"crop","target":{"ref":"#e1"}}\n' };
          yield { kind: "done" };
        } else if (prompts.length === 2) {
          yield { kind: "text", text: '{"op":"done"}\n' };
          yield { kind: "done" };
        } else {
          yield { kind: "text", text: '{"matches":true,"proven":true}' };
          yield { kind: "done" };
        }
      },
    };
    const statuses: ScreenStatusPayload[] = [];
    const runtime = new BrowserScreenRuntime({
      getBrowserHost: () => browser,
      pushStatus: (status) => statuses.push(status),
      createLlm: () => llm,
      createPipeline: () => croppedPipeline,
      encodeJpegNative: (_bytes, width, height) => {
        encoderCalls.push({ width, height });
        return jpegWithSize(width, height);
      },
      getPolicyContext: () => basePolicy(),
    });
    runtime.attachView(binding);
    runtime.bindBrowserHost(browser);
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "browser" });
    expect(await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "guide",
      goal: "放大精细目标",
    })).toMatchObject({ ok: true });
    await waitFor(() => !runtime.isActive());
    expect(statuses.at(-1)).toMatchObject({ runStatus: "done" });
    expect(prompts).toHaveLength(3);
    expect(prompts[1]).toContain("局部高清裁剪");
    expect(prompts[1]).toContain("坐标图：112x86 → CSS 112x86");
    expect(encoderCalls).toEqual([{ width: 112, height: 86 }]);
    for (const token of tokens) dropTabRegistry(token);
  });
});
