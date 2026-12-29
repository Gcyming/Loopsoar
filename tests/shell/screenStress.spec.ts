import { describe, expect, it } from "vitest";
import { BrowserScreenRuntime } from "../../packages/shell/src/main/screen/wiring.ts";
import { ScreenLeaseRegistry } from "../../packages/shell/src/main/screen/browserGate.ts";
import {
  ScreenApprovalTable,
  type ScreenApprovalBinding,
} from "../../packages/shell/src/main/screen/approval.ts";
import {
  ScreenDisclosureTable,
  type ScreenRoute,
} from "../../packages/shell/src/main/screen/modelRoute.ts";
import { WindowsActivityProbe } from "../../packages/shell/src/main/screen/activityProbe.ts";

function binding(visible = true) {
  return {
    sessionId: "default",
    tabId: "tab-1",
    contentsId: 91,
    snapshot: () => ({
      attached: true,
      visible,
      navigating: false,
      bounds: { x: 0, y: 0, width: 320, height: 200 },
      nav: 1,
      refs: 0,
    }),
    view: {
      webContents: {
        id: 91,
        isDestroyed: () => false,
        capturePage: async () => ({
          getSize: () => ({ width: 400, height: 250 }),
          toBitmap: () => new Uint8Array(400 * 250 * 4),
        }),
      },
    },
  };
}

function approval(overrides: Partial<ScreenApprovalBinding> = {}): ScreenApprovalBinding {
  return {
    runId: "run-1",
    revision: 1,
    epoch: 1,
    scopeId: "scope-1",
    target: "删除账户",
    actionDigest: "click-delete",
    consequence: "删除账户",
    focusToken: "focus-1",
    ...overrides,
  };
}

describe("屏幕操纵极端压力与资源收敛", () => {
  it("连续 50 次启动/停止只保留单租约并释放管线", async () => {
    const lease = new ScreenLeaseRegistry();
    let disposed = 0;
    let hidden = 0;
    const runtime = new BrowserScreenRuntime({
      lease,
      getBrowserHost: () => ({ visibleSessionId: () => "default" }),
      pushStatus: () => undefined,
      createPipeline: () => ({
        capture: () => new Promise(() => undefined),
        nextDelay: () => 500,
        dispose: () => {
          disposed += 1;
        },
      }),
      getPointer: () => ({
        highlight: () => undefined,
        chip: () => undefined,
        click: () => undefined,
        hide: () => {
          hidden += 1;
        },
      }),
    });
    runtime.attachView(binding());
    runtime.bindBrowserHost({ visibleSessionId: () => "default" });

    for (let index = 0; index < 50; index += 1) {
      const picked = await runtime.pick({ sessionId: "sess-1", kind: "browser" });
      expect(picked.ok).toBe(true);
      const started = await runtime.start({
        sessionId: "sess-1",
        scopeId: picked.status!.candidates![0]!.scopeId,
        mode: "observe",
        goal: `pressure-${index}`,
      });
      expect(started.ok).toBe(true);
      expect(lease.current()?.runId).toBe(started.status!.runId);
      expect((await runtime.control({
        runId: started.status!.runId!,
        command: "stop",
      })).ok).toBe(true);
      expect(lease.current()).toBeUndefined();
      expect(runtime.isActive()).toBe(false);
    }
    expect(disposed).toBe(50);
    expect(hidden).toBeGreaterThanOrEqual(50);
  });

  it("并发启动 20 次只允许一个运行，并发停止风暴不重复释放", async () => {
    const lease = new ScreenLeaseRegistry();
    let disposed = 0;
    const runtime = new BrowserScreenRuntime({
      lease,
      getBrowserHost: () => ({ visibleSessionId: () => "default" }),
      pushStatus: () => undefined,
      createPipeline: () => ({
        capture: () => new Promise(() => undefined),
        nextDelay: () => 500,
        dispose: () => {
          disposed += 1;
        },
      }),
    });
    runtime.attachView(binding());
    runtime.bindBrowserHost({ visibleSessionId: () => "default" });
    const picked = await runtime.pick({ sessionId: "sess-1", kind: "browser" });
    const scopeId = picked.status!.candidates![0]!.scopeId;
    const starts = await Promise.all(
      Array.from({ length: 20 }, () => runtime.start({
        sessionId: "sess-1",
        scopeId,
        mode: "observe",
        goal: "并发启动",
      })),
    );
    expect(starts.filter((item) => item.ok)).toHaveLength(1);
    const runId = starts.find((item) => item.ok)!.status!.runId!;
    const stops = await Promise.all(
      Array.from({ length: 20 }, (_, index) => runtime.control({
        runId,
        command: index % 2 === 0 ? "stop" : "handBack",
      })),
    );
    expect(stops.filter((item) => item.ok)).toHaveLength(1);
    expect(stops.filter((item) => !item.ok)).toHaveLength(19);
    expect(disposed).toBe(1);
    expect(lease.current()).toBeUndefined();
  });

  it("100 个同运行确认请求互斥，旧卡全部拒绝且只留下最后一个可消费批准", async () => {
    const table = new ScreenApprovalTable({
      timeoutMs: 60_000,
      id: (() => {
        let serial = 0;
        return () => `req-${++serial}`;
      })(),
    });
    const requests = Array.from({ length: 100 }, (_, index) =>
      table.request(approval({
        target: `目标-${index}`,
        actionDigest: `digest-${index}`,
        focusToken: `focus-${index}`,
      })),
    );
    const decisions = await Promise.all(requests.slice(0, -1).map((item) => item.decision));
    expect(decisions.every((decision) => decision === "deny")).toBe(true);
    expect(table.pending()).toHaveLength(1);
    expect(table.pending()[0]!.target).toBe("目标-99");
    expect(table.answer("run-1", "req-100", "allowOnce")).toBe(true);
    expect(table.pending()).toHaveLength(0);
    expect(table.consume("req-100", approval({
      target: "目标-99",
      actionDigest: "digest-99",
      focusToken: "focus-99",
    }))).toBe(true);
    expect(table.consume("req-100", approval({
      target: "目标-99",
      actionDigest: "digest-99",
      focusToken: "focus-99",
    }))).toBe(false);
  });

  it("50 个云端披露许可互不串号，撤销与换端点后全部失效", () => {
    let now = 1_000;
    let serial = 0;
    const table = new ScreenDisclosureTable({
      now: () => now,
      id: () => `d-${++serial}`,
    });
    const routes: ScreenRoute[] = [];
    for (let index = 0; index < 50; index += 1) {
      const route: ScreenRoute = [
        `run-${index}`,
        "provider",
        "https://api.example/v1/chat/completions",
        "vision",
        `scope-${index}`,
        "masked-image+summary+goal",
      ];
      routes.push(route);
      const request = table.request({
        runId: route[0],
        route,
        preview: { mime: "image/jpeg", base64: "AA==" },
        summary: "脱敏预览",
      });
      expect(table.answer(route[0], request.requestId, "allowOnce", now)).toBe(true);
    }
    expect(routes.every((route) => table.permits(route[0], route, now + 1))).toBe(true);
    expect(table.permits("run-0", routes[1]!, now + 1)).toBe(false);
    expect(table.permits("run-0", [
      "run-0",
      "provider",
      "https://proxy.example/v1/chat/completions",
      "vision",
      "scope-0",
      "masked-image+summary+goal",
    ], now + 1)).toBe(false);
    for (let index = 0; index < 25; index += 1) table.invalidateRun(`run-${index}`);
    expect(routes.slice(0, 25).every((route) => !table.permits(route[0], route, now + 1))).toBe(true);
    expect(routes.slice(25).every((route) => table.permits(route[0], route, now + 1))).toBe(true);
    table.clear();
    expect(table.pending()).toEqual([]);
  });

  it.skipIf(process.platform !== "win32")("Windows 物理输入探针反复启停不遗留活动子进程", () => {
    for (let index = 0; index < 5; index += 1) {
      const probe = new WindowsActivityProbe();
      expect(probe.start(() => undefined)).toBe(true);
      probe.stop();
    }
  });
});
