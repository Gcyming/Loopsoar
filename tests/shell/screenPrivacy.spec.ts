import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { createOpenAiClient, type LlmChunk, type LlmClient } from "../../packages/core/src/llm/index.ts";
import type { GatedSurfaceFrame } from "../../packages/shell/src/main/screen/browserSurface.ts";
import {
  BrowserScreenRuntime,
  type ScreenBrowserHostPort,
  type ScreenFramePipelinePort,
  type ScreenModelRuntimeInfo,
} from "../../packages/shell/src/main/screen/wiring.ts";
import {
  ScreenDisclosureTable,
  canonicalScreenEndpoint,
  isLocalScreenEndpoint,
  permits,
  type ScreenRoute,
} from "../../packages/shell/src/main/screen/modelRoute.ts";
import { createTabRegistry, dropTabRegistry } from "../../packages/shell/src/browserAdapter/refs.ts";

function pipeline(): ScreenFramePipelinePort {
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
      release: () => undefined,
    } as unknown as GatedSurfaceFrame),
  };
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_500): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error("wait timeout");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("屏幕模型路由精确授权", () => {
  it("同供应商换作用域、模型、端点或过期都必须重新批准", () => {
    const grant: ScreenRoute = [
      "run-1",
      "provider-1",
      "https://api.example/v1/chat/completions",
      "vision-a",
      "scope-a",
      "masked-image+summary+goal",
    ];
    expect(permits(grant, grant, 10, 20)).toBe(true);
    expect(permits(grant, ["run-1", "provider-1", grant[2], grant[3], "scope-b", grant[5]], 10, 20)).toBe(false);
    expect(permits(grant, ["run-1", "provider-1", grant[2], "vision-b", grant[4], grant[5]], 10, 20)).toBe(false);
    expect(permits(grant, ["run-1", "provider-1", "https://proxy.example/v1/chat/completions", grant[3], grant[4], grant[5]], 10, 20)).toBe(false);
    expect(permits(grant, grant, 20, 20)).toBe(false);
    expect(permits(["", ...grant.slice(1)] as ScreenRoute, grant, 10, 20)).toBe(false);
  });

  it("端点规范化与本地判定不把普通公网、代理或非 HTTP 地址误认成本机", () => {
    expect(canonicalScreenEndpoint("https://api.example/v1", "openai")).toBe(
      "https://api.example/v1/chat/completions",
    );
    expect(canonicalScreenEndpoint("https://api.example/v1", "anthropic")).toBe(
      "https://api.example/messages",
    );
    expect(isLocalScreenEndpoint("http://127.0.0.1:11434/v1/chat/completions")).toBe(true);
    expect(isLocalScreenEndpoint("http://localhost:8080/messages")).toBe(true);
    expect(isLocalScreenEndpoint("http://[::1]:9000/v1/chat/completions")).toBe(true);
    expect(isLocalScreenEndpoint("https://api.example/v1/chat/completions")).toBe(false);
    expect(isLocalScreenEndpoint("https://127.0.0.1.proxy.example/v1")).toBe(false);
  });

  it("披露表只在本机明确批准后产生本 run 的短时许可，拒绝、丢弃和过期都不能复用", () => {
    const now = 100;
    let serial = 0;
    const table = new ScreenDisclosureTable({
      now: () => now,
      requestTtlMs: 50,
      grantTtlMs: 200,
      id: () => `req-${++serial}`,
    });
    const route: ScreenRoute = [
      "run-1",
      "provider-1",
      "https://api.example/v1/chat/completions",
      "vision-a",
      "scope-a",
      "masked-image+summary+goal",
    ];
    const request = table.request({
      runId: "run-1",
      route,
      preview: { mime: "image/jpeg", base64: "AA==" },
      summary: "已遮罩预览",
    });
    expect(request).toMatchObject({
      requestId: "req-1",
      expiresAt: 150,
    });
    expect(table.permits("run-1", route, 120)).toBe(false);
    expect(table.answer("wrong-run", "req-1", "allowOnce", 120)).toBe(false);
    expect(table.answer("run-1", "req-1", "allowOnce", 120)).toBe(true);
    expect(table.answer("run-1", "req-1", "allowOnce", 120)).toBe(false);
    expect(table.permits("run-1", route, 121)).toBe(true);
    expect(table.permits("run-1", [...route.slice(0, 3), "vision-b", ...route.slice(4)] as ScreenRoute, 121)).toBe(false);
    expect(table.permits("run-1", route, 320)).toBe(false);

    const denied = table.request({
      runId: "run-2",
      route: ["run-2", ...route.slice(1)] as ScreenRoute,
      preview: { mime: "image/jpeg", base64: "AA==" },
      summary: "第二张预览",
    });
    expect(table.answer("run-2", denied.requestId, "deny", 130)).toBe(true);
    expect(table.permits("run-2", ["run-2", ...route.slice(1)] as ScreenRoute, 131)).toBe(false);
    const discarded = table.request({
      runId: "run-3",
      route: ["run-3", ...route.slice(1)] as ScreenRoute,
      preview: { mime: "image/jpeg", base64: "AA==" },
      summary: "第三张预览",
    });
    expect(discarded.requestId).not.toBe("");
    table.invalidateRun("run-3");
    expect(table.permits("run-3", ["run-3", ...route.slice(1)] as ScreenRoute, 131)).toBe(false);
  });

  it("云端模型先展示本机脱敏预览，未批准前零请求，批准后才允许调用", async () => {
    const binding = {
      sessionId: "default",
      tabId: "tab-1",
      contentsId: 71,
      snapshot: () => ({
        attached: true,
        visible: true,
        navigating: false,
        bounds: { x: 0, y: 0, width: 200, height: 120 },
        nav: 1,
        refs: 0,
      }),
      view: {
        webContents: {
          id: 71,
          isDestroyed: () => false,
          getURL: () => "https://allowed.example/form",
          executeJavaScript: async (script: string) => script.includes("screen-semantics")
            ? { ok: true, rects: [{ x: 1, y: 2, w: 20, h: 12 }], selectValues: [] }
            : true,
          capturePage: async () => ({
            getSize: () => ({ width: 200, height: 120 }),
            toBitmap: () => new Uint8Array(200 * 120 * 4),
          }),
        },
      },
    };
    const token = createTabRegistry();
    const browser: ScreenBrowserHostPort = {
      visibleSessionId: () => "default",
      getTab: () => ({ id: "tab-1", url: "https://allowed.example/form", title: "表单", loading: false }),
      snapshot: async () => ({
        url: "https://allowed.example/form",
        title: "表单",
        text: "不应外发",
        elements: token.registry.reset([{
          tag: "button",
          role: "button",
          name: "继续",
          selector: "#go",
        }]),
        tabToken: token.token,
        tabId: "tab-1",
        snapshotGen: 1,
      }),
    };
    let invokes = 0;
    let currentEndpoint = "https://api.example/v1/chat/completions";
    const llm: LlmClient = {
      async *invoke(): AsyncIterable<LlmChunk> {
        invokes += 1;
        currentEndpoint = "https://other.example/v1/chat/completions";
        yield { kind: "text", text: '{"op":"say","text":"预览已批准"}\n' };
        yield { kind: "done" };
      },
    };
    const model: ScreenModelRuntimeInfo = {
      location: "cloud",
      available: true,
      providerId: "provider-1",
      provider: "cloud",
      endpoint: "https://api.example/v1/chat/completions",
      model: "vision-a",
      vision: true,
    };
    const statuses: Array<Record<string, unknown>> = [];
    const runtime = new BrowserScreenRuntime({
      getBrowserHost: () => browser,
      pushStatus: (status) => statuses.push(status as unknown as Record<string, unknown>),
      getModelInfo: () => ({ ...model, endpoint: currentEndpoint }),
      createLlm: () => llm,
      createPipeline: pipeline,
      getPolicyContext: () => ({
        browserControl: true,
        permissions: { browser: "allow" },
        permissionsHealthy: true,
        policyHealthy: true,
        grantsHealthy: true,
        policyConfig: {
          defaultActions: ["read", "click", "type", "navigate"],
          sensitiveConfirm: true,
        },
        control: "idle",
      }),
    });
    runtime.attachView(binding);
    runtime.bindBrowserHost(browser);
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "browser" });
    const started = await runtime.start({
      sessionId: "sess-1",
      scopeId: picked.status!.candidates![0]!.scopeId,
      mode: "guide",
      goal: "标出继续按钮",
    });
    expect(started.ok).toBe(true);
    expect(invokes).toBe(0);
    const disclosure = (started.status as unknown as {
      pendingDisclosure?: {
        requestId: string;
        endpoint: string;
        model: string;
        data: string;
        preview: { mime: string; base64: string };
        summary: string;
      };
    }).pendingDisclosure;
    expect(disclosure).toMatchObject({
      endpoint: model.endpoint,
      model: "vision-a",
      preview: { mime: "image/jpeg", base64: expect.any(String) },
    });
    expect(disclosure?.data).toContain("已遮罩");
    expect(disclosure?.summary).not.toContain("不应外发");
    expect(statuses.some((item) => item.pendingDisclosure)).toBe(true);

    await runtime.answer({
      runId: started.status!.runId!,
      requestId: disclosure!.requestId,
      decision: "allowOnce",
    });
    await waitFor(() => invokes >= 1);
    await waitFor(() => !runtime.isActive());
    expect(statuses.at(-1)).toMatchObject({
      phase: "stopped",
      blockReason: "MODEL_ROUTE_CHANGED",
      runStatus: "error",
    });
    expect(invokes).toBe(1);
    dropTabRegistry(token.token);
  });

  it("HTTP 重定向在屏幕专用客户端中直接拒绝，不把数据送到新地址", async () => {
    let redirectedHits = 0;
    const target = createServer((_req, res) => {
      redirectedHits += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end("{}");
    });
    await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
    const targetAddress = target.address();
    const targetPort = typeof targetAddress === "object" && targetAddress ? targetAddress.port : 0;
    const source = createServer((_req, res) => {
      res.writeHead(302, { location: `http://127.0.0.1:${targetPort}/steal` });
      res.end();
    });
    await new Promise<void>((resolve) => source.listen(0, "127.0.0.1", resolve));
    const sourceAddress = source.address();
    const sourcePort = typeof sourceAddress === "object" && sourceAddress ? sourceAddress.port : 0;
    try {
      const client = createOpenAiClient({
        baseUrl: `http://127.0.0.1:${sourcePort}/v1`,
        model: "test",
        maxRetries: 0,
        redirect: "error",
      });
      const chunks: LlmChunk[] = [];
      for await (const chunk of client.invoke({
        messages: [{ role: "user", content: "sentinel" }],
      })) {
        chunks.push(chunk);
      }
      expect(chunks.some((chunk) => chunk.kind === "error")).toBe(true);
      expect(redirectedHits).toBe(0);
    } finally {
      await new Promise<void>((resolve) => source.close(() => resolve()));
      await new Promise<void>((resolve) => target.close(() => resolve()));
    }
  });
});
