import { describe, expect, it } from "vitest";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { registerBrowserTools } from "../../packages/shell/src/main/browserTools.ts";
import {
  ScreenLeaseRegistry,
} from "../../packages/shell/src/main/screen/browserGate.ts";
import type { BrowserBackend } from "../../packages/shell/src/main/browserBackend.ts";
import { BrowserScreenRuntime } from "../../packages/shell/src/main/screen/wiring.ts";
import {
  ScreenApprovalTable,
  type ScreenApprovalBinding,
} from "../../packages/shell/src/main/screen/approval.ts";
import {
  ScreenTransferApprovalBridge,
  transferApprovalBinding,
} from "../../packages/shell/src/main/screen/transferApproval.ts";
import type { ScreenTransferApprovalRequest } from "../../packages/services/src/screenTransfer.ts";
import { resolveScreenTarget } from "../../packages/shell/src/main/screen/grounding.ts";
import { RefRegistry } from "../../packages/shell/src/browserAdapter/refs.ts";
import {
  executePreparedScreenAction,
  prepareScreenAction,
  type ScreenActionContext,
  type ScreenInputPort,
} from "../../packages/shell/src/main/screen/browserGate.ts";
import {
  buildScreenSemanticsScript,
  describeScreenSnapshot,
  parseScreenSemantics,
} from "../../packages/shell/src/main/screen/semantics.ts";

describe("屏幕控制与普通浏览器工具互斥", () => {
  it("屏幕 lease 活跃时所有普通浏览器工具返回 BUSY，且不触达页面", async () => {
    let snapshotCalls = 0;
    const host: BrowserBackend = {
      listTabs: () => [],
      activeTabId: () => "tab-1",
      navigate: async () => ({ ok: true, url: "https://example.com/" }),
      newTab: async () => ({ tabId: "tab-1", ok: true }),
      selectTab: () => true,
      closeTab: async () => true,
      goBack: async () => ({ ok: true }),
      goForward: async () => ({ ok: true }),
      reload: async () => ({ ok: true }),
      screenshot: async () => null,
      snapshot: async () => {
        snapshotCalls += 1;
        return null;
      },
      agentClick: async () => true,
      agentType: async () => true,
      agentHover: async () => true,
      getViewportCenter: async () => ({ x: 1, y: 1 }),
      agentDrag: async () => true,
      agentWheel: async () => true,
      agentKey: async () => true,
      executeScript: async () => null,
      getPageZoom: () => 1,
      isSessionVisible: () => true,
      ensureAgentTab: async () => "tab-1",
    };
    const lease = new ScreenLeaseRegistry();
    expect(lease.beginScreen("run-1", "sess-1", "tab-1")).toMatchObject({ ok: true });
    const registry = new ToolRegistry();
    registerBrowserTools(registry, () => host, undefined, { screenLease: lease });
    const result = await registry.get("browser_snapshot")!.execute({
      agentId: "a",
      sessionId: "sess-1",
      platform: {},
      params: {},
    });
    expect(result).toMatchObject({ ok: false, error: "BUSY" });
    expect(snapshotCalls).toBe(0);
    expect(lease.endScreen("run-1")).toBe(true);
  });

  it("普通浏览器工具在途时拒绝建立屏幕 lease，释放后同 run 也不能重入旧租约", () => {
    const lease = new ScreenLeaseRegistry();
    const ordinary = lease.enterOrdinary("sess-1", "browser_click");
    expect(ordinary.ok).toBe(true);
    expect(lease.beginScreen("run-1", "sess-1", "tab-1")).toMatchObject({
      ok: false,
      code: "BROWSER_TOOL_ACTIVE",
    });
    ordinary.release();
    expect(lease.beginScreen("run-1", "sess-1", "tab-1")).toMatchObject({ ok: true });
    expect(lease.beginScreen("run-2", "sess-2", "tab-2")).toMatchObject({
      ok: false,
      code: "RUN_ACTIVE",
    });
    expect(lease.endScreen("wrong-run")).toBe(false);
    expect(lease.current()).toMatchObject({ runId: "run-1", sessionId: "sess-1", tabId: "tab-1" });
    expect(lease.endScreen("run-1")).toBe(true);
    expect(lease.current()).toBeUndefined();
  });

  it("代操作克隆任务标签时同一租约原子改绑，不能继续指向用户原页", () => {
    const lease = new ScreenLeaseRegistry();
    expect(lease.beginScreen("run-1", "sess-1", "user-tab")).toMatchObject({ ok: true });
    expect(lease.rekeyScreen("wrong-run", "agent-tab")).toBe(false);
    expect(lease.rekeyScreen("run-1", "")).toBe(false);
    expect(lease.rekeyScreen("run-1", "agent-tab")).toBe(true);
    expect(lease.current()).toEqual({
      runId: "run-1",
      sessionId: "sess-1",
      tabId: "agent-tab",
    });
    expect(lease.endScreen("run-1")).toBe(true);
  });

  it("只读运行与普通工具共用租约：启动冲突 BUSY，运行中工具被挡，停止后恢复", async () => {
    const lease = new ScreenLeaseRegistry();
    let visible = true;
    const runtime = new BrowserScreenRuntime({
      lease,
      getBrowserHost: () => ({ visibleSessionId: () => "default" }),
      pushStatus: () => undefined,
      createPipeline: () => ({
        capture: () => new Promise(() => undefined),
        nextDelay: () => 500,
        dispose: () => undefined,
      }),
    });
    runtime.attachView({
      sessionId: "default",
      tabId: "tab-1",
      contentsId: 1,
      snapshot: () => visible ? {
        attached: true,
        visible: true,
        navigating: false,
        bounds: { x: 0, y: 0, width: 10, height: 10 },
        nav: 1,
        refs: 0,
      } : null,
      view: {
        webContents: {
          id: 1,
          capturePage: async () => ({
            getSize: () => ({ width: 10, height: 10 }),
            toBitmap: () => new Uint8Array(400),
          }),
        },
      },
    });
    runtime.bindBrowserHost({ visibleSessionId: () => "default" });
    const picked = await runtime.pick({ sessionId: "chat-1", kind: "browser" });
    const scopeId = picked.status!.candidates![0]!.scopeId;

    const ordinary = lease.enterOrdinary("chat-1", "browser_click");
    expect(ordinary.ok).toBe(true);
    expect(await runtime.start({
      sessionId: "chat-1",
      scopeId,
      mode: "observe",
      goal: "busy",
    })).toEqual({ ok: false, error: "BROWSER_TOOL_ACTIVE" });
    ordinary.release();

    const started = await runtime.start({
      sessionId: "chat-1",
      scopeId,
      mode: "observe",
      goal: "run",
    });
    expect(started.ok).toBe(true);
    const during = lease.enterOrdinary("chat-1", "browser_snapshot");
    expect(during).toMatchObject({ ok: false, code: "SCREEN_LEASE_ACTIVE" });
    during.release();
    await runtime.control({ runId: started.status!.runId!, command: "stop" });
    expect(lease.current()).toBeUndefined();
    const after = lease.enterOrdinary("chat-1", "browser_snapshot");
    expect(after.ok).toBe(true);
    after.release();
    visible = false;
    runtime.dispose();
  });
});

function binding(overrides: Partial<ScreenApprovalBinding> = {}): ScreenApprovalBinding {
  return {
    runId: "run-1",
    revision: 3,
    epoch: 7,
    scopeId: "scope-1",
    target: "确认支付按钮",
    actionDigest: "click|confirm-pay|amount=12.00",
    consequence: "向商户 A 支付 12.00",
    focusToken: "focus-9",
    ...overrides,
  };
}

describe("屏幕一次性本机批准", () => {
  it("allowOnce 只能按完整绑定消费一次；换金额、换目标、换焦点或伪造请求号均失败", async () => {
    let serial = 0;
    const table = new ScreenApprovalTable({ timeoutMs: 2_000, id: () => `req-${++serial}` });
    const asked = table.request(binding());
    expect(table.pending()).toEqual([
      expect.objectContaining({
        requestId: "req-1",
        runId: "run-1",
        target: "确认支付按钮",
        consequence: "向商户 A 支付 12.00",
      }),
    ]);
    expect(table.answer("wrong-run", "req-1", "allowOnce")).toBe(false);
    expect(table.answer("run-1", "req-1", "allowOnce")).toBe(true);
    expect(table.answer("run-1", "req-1", "allowOnce")).toBe(false);
    expect(await asked.decision).toBe("allowOnce");
    expect(table.consume("req-forged", binding())).toBe(false);
    expect(table.consume("req-1", binding({ actionDigest: "click|confirm-pay|amount=99.00" }))).toBe(false);
    expect(table.consume("req-1", binding())).toBe(false);

    const second = table.request(binding({ revision: 4 }));
    table.answer("run-1", "req-2", "allowOnce");
    expect(await second.decision).toBe("allowOnce");
    expect(table.consume("req-2", binding({ revision: 4 }))).toBe(true);
    expect(table.consume("req-2", binding({ revision: 4 }))).toBe(false);
  });

  it("跨应用移交批准绑定字段值与具体接收窗口，审批卡携带本机预览", async () => {
    let serial = 0;
    const table = new ScreenApprovalTable({ timeoutMs: 2_000, id: () => `req-${++serial}` });
    const transfer = {
      sourceId: "tab-1",
      sourceLabel: "订单表",
      fieldName: "total",
      valuePreview: "128.50",
      destinationId: "win-1",
      destinationLabel: "记事本 · 测试",
      destinationField: "备注",
    } as const;
    const asked = table.request(binding({ transfer }));
    expect(table.pending()[0]).toMatchObject({ transfer });
    table.answer("run-1", "req-1", "allowOnce");
    expect(table.consume("req-1", binding({
      transfer: { ...transfer, destinationId: "win-2" },
    }))).toBe(false);

    const second = table.request(binding({ revision: 4, transfer }));
    table.answer("run-1", "req-2", "allowOnce");
    expect(table.consume("req-2", binding({ revision: 4, transfer }))).toBe(true);
    expect(await second.decision).toBe("allowOnce");
  });

  it("跨应用移交接入同一本机批准表，可由现有 screen:answer 流程批准和撤销", async () => {
    let serial = 0;
    const table = new ScreenApprovalTable({ timeoutMs: 2_000, id: () => `req-${++serial}` });
    const bridge = new ScreenTransferApprovalBridge(table);
    const request: ScreenTransferApprovalRequest = {
      transferId: "transfer-1",
      runId: "run-1",
      revision: 1,
      epoch: 1,
      source: {
        id: "tab-1",
        instance: "tab-instance-1",
        version: "src-v1",
        fieldName: "total",
        label: "订单表",
        value: "128.50",
      },
      destination: {
        id: "win-1",
        instance: "win-instance-1",
        label: "记事本 · 测试",
        fieldName: "备注",
      },
      payloadDigest: "digest-1",
      consequence: "追加 total，不自动发送",
    };
    const asked = bridge.requestApproval(request, new AbortController().signal);
    const pending = table.pending()[0]!;
    expect(pending.transfer).toMatchObject({
      sourceLabel: "订单表",
      fieldName: "total",
      valuePreview: "128.50",
      destinationLabel: "记事本 · 测试",
      destinationField: "备注",
    });
    expect(table.answer("run-1", pending.requestId, "allowOnce")).toBe(true);
    await expect(asked).resolves.toMatchObject({
      decision: "allowOnce",
      token: pending.requestId,
      grant: ["tab-1", "win-1", "total"],
    });
    await expect(bridge.consumeApproval({
      token: pending.requestId,
      request,
    })).resolves.toBe(true);
    await expect(bridge.consumeApproval({
      token: pending.requestId,
      request,
    })).resolves.toBe(false);
    expect(transferApprovalBinding(request).transfer?.valuePreview).toBe("128.50");

    const controller = new AbortController();
    const cancelled = bridge.requestApproval(
      { ...request, revision: 2, transferId: "transfer-2" },
      controller.signal,
    );
    expect(table.pending()).toHaveLength(1);
    controller.abort();
    await expect(cancelled).rejects.toThrow();
    expect(table.pending()).toEqual([]);
  });

  it("桌面会话许可绑定具体窗口，不能把 A 窗口的同意用于 B 窗口", async () => {
    let serial = 0;
    const table = new ScreenApprovalTable({ timeoutMs: 2_000, id: () => `req-${++serial}` });
    const desktop = { process: "notepad", windowTitle: "测试窗口 A" };
    const asked = table.request(binding({ desktop }));
    expect(table.pending()[0]).toMatchObject({ desktop });
    table.answer("run-1", "req-1", "allowOnce");
    expect(table.consume("req-1", binding({
      desktop: { process: "notepad", windowTitle: "测试窗口 B" },
    }))).toBe(false);
    const second = table.request(binding({ revision: 4, desktop }));
    table.answer("run-1", "req-2", "allowOnce");
    expect(table.consume("req-2", binding({ revision: 4, desktop }))).toBe(true);
    expect(await second.decision).toBe("allowOnce");
    expect(await asked.decision).toBe("allowOnce");
  });

  it("拒绝、超时、焦点变化与运行失效都拒绝且不留下批准", async () => {
    let serial = 0;
    const table = new ScreenApprovalTable({ timeoutMs: 5_000, id: () => `req-${++serial}` });
    const denied = table.request(binding());
    table.answer("run-1", "req-1", "deny");
    expect(await denied.decision).toBe("deny");
    expect(table.consume("req-1", binding())).toBe(false);

    const invalid = table.request(binding({ revision: 5 }));
    table.invalidateRun("run-1");
    expect(await invalid.decision).toBe("deny");
    expect(table.pending()).toEqual([]);
    expect(table.consume("req-2", binding({ revision: 5 }))).toBe(false);

    const short = new ScreenApprovalTable({ timeoutMs: 5, id: () => "req-timeout" });
    const expired = short.request(binding({ revision: 6 }));
    expect(await expired.decision).toBe("deny");
    expect(short.consume("req-timeout", binding({ revision: 6 }))).toBe(false);
  });

  it("最长有效期不超过 180 秒", () => {
    const now = 1_000;
    const table = new ScreenApprovalTable({
      timeoutMs: 999_999,
      now: () => now,
      id: () => "req-long",
    });
    const asked = table.request(binding());
    expect(table.pending()[0]!.expiresAt - now).toBe(180_000);
    table.invalidateRun("run-1");
    void asked.decision;
  });
});

describe("屏幕定位无副作用探针", () => {
  it("引用只执行一次不滚动的定位脚本并生成可复核焦点令牌", async () => {
    const registry = new RefRegistry();
    registry.reset([
      { tag: "button", role: "button", name: "提交订单", selector: "#submit" },
    ]);
    let scripts = 0;
    const result = await resolveScreenTarget(
      { ref: "#e1" },
      {
        registry,
        viewport: { width: 1280, height: 720 },
        run: async (script) => {
          scripts += 1;
          expect(script).toContain("loopsoar:target-point");
          expect(script).not.toContain("scrollIntoView(");
          return {
            ok: true,
            x: 120,
            y: 80,
            width: 90,
            height: 28,
            tag: "button",
            role: "button",
            text: "提交订单",
            editable: false,
            multiline: false,
          };
        },
      },
    );
    expect(scripts).toBe(1);
    expect(result).toMatchObject({
      ok: true,
      point: { x: 120, y: 80 },
      box: { x: 75, y: 66, w: 90, h: 28 },
      label: "提交订单",
      tag: "button",
      role: "button",
    });
    expect(result.focusToken).toMatch(/^[a-f0-9]{8,}$/);
  });

  it("坐标探针使用 DOM 外框画高亮，点击点仍保持真实命中位置", async () => {
    const grounded = await resolveScreenTarget(
      { x: 8, y: 7 },
      {
        registry: null,
        viewport: { width: 100, height: 80 },
        run: async () => ({
          ok: true,
          x: 50,
          y: 45,
          width: 80,
          height: 30,
          box: { left: 10, top: 20, width: 80, height: 30 },
          tag: "button",
          role: "button",
          text: "按钮",
          editable: false,
          multiline: false,
        }),
      },
    );
    expect(grounded).toMatchObject({
      ok: true,
      point: { x: 50, y: 45 },
      box: { x: 10, y: 20, w: 80, h: 30 },
    });
  });

  it("坐标半开边界越界直接拒绝且不运行探针；探针失败不钳到页面边缘", async () => {
    let calls = 0;
    const context = {
      registry: null,
      viewport: { width: 10, height: 10 },
      run: async () => {
        calls += 1;
        return { ok: true, x: 9, y: 9, width: 1, height: 1, tag: "button", role: "button" };
      },
    };
    await expect(resolveScreenTarget({ x: 10, y: 9 }, context)).resolves.toMatchObject({
      ok: false,
      code: "OUTSIDE",
    });
    await expect(resolveScreenTarget({ x: 9, y: 10 }, context)).resolves.toMatchObject({
      ok: false,
      code: "OUTSIDE",
    });
    expect(calls).toBe(0);

    const failed = await resolveScreenTarget(
      { x: 8, y: 8 },
      {
        ...context,
        run: async () => ({ ok: false, code: "NO_TARGET", message: "空白" }),
      },
    );
    expect(failed).toMatchObject({ ok: false, code: "NO_TARGET" });
  });

  it("输入框原始 value 永不进入定位结果，无法证明元素身份时保守拒绝", async () => {
    const secret = "SENTINEL-SECRET-VALUE";
    const grounded = await resolveScreenTarget(
      { x: 4, y: 4 },
      {
        registry: null,
        viewport: { width: 10, height: 10 },
        run: async () => ({
          ok: true,
          x: 4,
          y: 4,
          width: 30,
          height: 20,
          tag: "input",
          role: "textbox",
          type: "text",
          text: secret,
          value: secret,
          editable: true,
          multiline: false,
          readonly: false,
          disabled: false,
          focused: true,
        }),
      },
    );
    expect(grounded.ok).toBe(true);
    expect(JSON.stringify(grounded)).not.toContain(secret);

    const ambiguous = await resolveScreenTarget(
      { x: 4, y: 4 },
      {
        registry: null,
        viewport: { width: 10, height: 10 },
        run: async () => ({ ok: true, x: 4, y: 4, width: 3, height: 3 }),
      },
    );
    expect(ambiguous).toMatchObject({ ok: false, code: "AMBIGUOUS" });
  });
});

function fakeScreenInput(): ScreenInputPort & { calls: Array<Record<string, unknown>> } {
  const calls: Array<Record<string, unknown>> = [];
  return {
    calls,
    move: async (point) => {
      calls.push({ kind: "move", point });
      return true;
    },
    click: async (point, button, count) => {
      calls.push({ kind: "click", point, button, count });
      return true;
    },
    drag: async (from, to) => {
      calls.push({ kind: "drag", from, to });
      return true;
    },
    scroll: async (point, dx, dy) => {
      calls.push({ kind: "scroll", point, dx, dy });
      return true;
    },
    type: async (text, mode) => {
      calls.push({ kind: "type", text, mode });
      return true;
    },
    press: async (keys) => {
      calls.push({ kind: "press", keys });
      return true;
    },
    select: async (point, value) => {
      calls.push({ kind: "select", point, value });
      return true;
    },
  };
}

function actionContext(
  overrides: Partial<ScreenActionContext> = {},
): ScreenActionContext & { approval: ScreenApprovalTable; setValid(value: boolean): void } {
  const approval = new ScreenApprovalTable({ timeoutMs: 2_000, id: () => "req-1" });
  let valid = true;
  return {
    runId: "run-1",
    revision: 2,
    epoch: 3,
    scopeId: "scope-1",
    sessionId: "sess-1",
    tabId: "tab-1",
    url: "https://allowed.example/form",
    registry: null,
    viewport: { width: 200, height: 120 },
    approval,
    stillValid: () => valid,
    setValid: (value) => {
      valid = value;
    },
    run: async (script) => {
      if (script.includes("loopsoar:focus-probe")) {
        return { ok: true, tag: "button", type: "", role: "button", name: "确认支付" };
      }
      return {
        ok: true,
        x: 30,
        y: 40,
        width: 80,
        height: 24,
        tag: "button",
        role: "button",
        text: "确认支付",
        editable: false,
        multiline: false,
        readonly: false,
        disabled: false,
        focused: true,
      };
    },
    policy: {
      browserControl: true,
      permissions: { browser: "allow" },
      permissionsHealthy: true,
      policyHealthy: true,
      grantsHealthy: true,
      policyConfig: {
        defaultActions: ["read", "click", "type", "navigate", "payment", "upload", "clipboard", "download"],
        sensitiveConfirm: true,
      },
      sandbox: "allow",
      control: "agent",
    },
    ...overrides,
  } as ScreenActionContext & { approval: ScreenApprovalTable; setValid(value: boolean): void };
}

async function waitForApproval(approval: ScreenApprovalTable): Promise<string> {
  for (let i = 0; i < 100; i += 1) {
    const pending = approval.pending();
    if (pending[0]) return pending[0].requestId;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error("approval did not appear");
}

describe("屏幕动作策略、确认与假执行", () => {
  it("策略拒绝时不发批准、不调用任何输入", async () => {
    const ctx = actionContext({
      policy: {
        ...actionContext().policy,
        permissions: { browser: "deny" },
      },
    });
    const input = fakeScreenInput();
    const prepared = await prepareScreenAction(
      { op: "click", target: { x: 30, y: 40 } },
      ctx,
    );
    expect(prepared).toMatchObject({ ok: false, code: "PERMISSION_DENIED" });
    expect(ctx.approval.pending()).toEqual([]);
    expect(input.calls).toEqual([]);
  });

  it("敏感点击必须本机 allowOnce；拒绝零输入，批准只能消费一次", async () => {
    const deniedCtx = actionContext();
    const deniedPromise = prepareScreenAction(
      { op: "right", target: { x: 30, y: 40 } },
      deniedCtx,
    );
    const deniedId = await waitForApproval(deniedCtx.approval);
    expect(deniedCtx.approval.answer("run-1", deniedId, "deny")).toBe(true);
    expect(await deniedPromise).toMatchObject({ ok: false, code: "APPROVAL_DENIED" });

    const ctx = actionContext();
    const input = fakeScreenInput();
    const pending = prepareScreenAction(
      { op: "click", target: { x: 30, y: 40 } },
      ctx,
    );
    const requestId = await waitForApproval(ctx.approval);
    expect(ctx.approval.answer("run-1", requestId, "allowOnce")).toBe(true);
    const prepared = await pending;
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const first = await executePreparedScreenAction(prepared.action, input);
    expect(first.delivery).toBe("delivered_unverified");
    expect(input.calls).toEqual([
      { kind: "click", point: { x: 30, y: 40 }, button: "left", count: 1 },
    ]);
    const second = await executePreparedScreenAction(prepared.action, input);
    expect(second.delivery).toBe("not_sent");
    expect(input.calls).toHaveLength(1);
  });

  it("批准后重新定位发现目标移动、焦点变化或运行失效时零输入", async () => {
    let probes = 0;
    const movedCtx = actionContext({
      run: async () => {
        probes += 1;
        return {
          ok: true,
          x: probes === 1 ? 30 : 31,
          y: 40,
          width: 80,
          height: 24,
          tag: "button",
          role: "button",
          text: "确认支付",
          focused: true,
        };
      },
    });
    const moved = prepareScreenAction(
      { op: "click", target: { x: 30, y: 40 } },
      movedCtx,
    );
    const requestId = await waitForApproval(movedCtx.approval);
    movedCtx.approval.answer("run-1", requestId, "allowOnce");
    expect(await moved).toMatchObject({ ok: false, code: "TARGET_MOVED" });

    const staleCtx = actionContext();
    const stale = prepareScreenAction(
      { op: "click", target: { x: 30, y: 40 } },
      staleCtx,
    );
    const staleId = await waitForApproval(staleCtx.approval);
    staleCtx.setValid(false);
    staleCtx.approval.answer("run-1", staleId, "allowOnce");
    expect(await stale).toMatchObject({ ok: false, code: "STALE_RUN" });
  });

  it("不可证明焦点的 Enter 拒绝；焦点明确的 Ctrl+V 走剪贴板敏感确认", async () => {
    const unknown = actionContext({
      run: async () => ({ ok: false }),
    });
    expect(await prepareScreenAction(
      { op: "press", keys: ["Enter"] },
      unknown,
    )).toMatchObject({ ok: false, code: "FOCUS_UNKNOWN" });
    expect(unknown.approval.pending()).toEqual([]);

    const paste = actionContext({
      run: async (script) => {
        expect(script).toContain("loopsoar:focus-probe");
        return { ok: true, tag: "input", type: "text", role: "textbox", name: "备注" };
      },
    });
    const pending = prepareScreenAction(
      { op: "press", keys: ["Ctrl", "v"] },
      paste,
    );
    const id = await waitForApproval(paste.approval);
    expect(paste.approval.pending()[0]).toMatchObject({
      target: "input[text] 备注",
    });
    paste.approval.answer("run-1", id, "deny");
    expect(await pending).toMatchObject({ ok: false, code: "APPROVAL_DENIED" });
  });
});

describe("屏幕语义脱敏与整帧 fail-closed", () => {
  it("语义脚本覆盖密码、验证码、支付卡与显式敏感区域", () => {
    const script = buildScreenSemanticsScript();
    expect(script).toContain("type === 'password'");
    expect(script).toContain("one-time-code");
    expect(script).toContain("cc-");
    expect(script).toContain("data-loopsoar-sensitive");
    expect(script).not.toContain("console.");
  });

  it("任一遮罩矩形错位就升级为整帧遮罩；有效结果只保留白名单字段", () => {
    const invalid = parseScreenSemantics({
      ok: true,
      rects: [{ x: 0, y: 0, w: 20, h: 20 }, { x: 95, y: 0, w: 10, h: 5 }],
      selectValues: [],
    }, { width: 100, height: 80 });
    expect(invalid.complete).toBe(false);
    expect(invalid.rects).toEqual([{ x: 0, y: 0, w: 100, h: 80 }]);

    const valid = parseScreenSemantics({
      ok: true,
      rects: [{ x: 10, y: 12, w: 30, h: 14 }],
      selectValues: ["CN", "US"],
      focus: {
        tag: "INPUT",
        type: "password",
        role: "textbox",
        label: "密码",
        editable: true,
        value: "SENTINEL",
      },
    }, { width: 100, height: 80 });
    expect(valid.complete).toBe(true);
    expect(valid.rects).toEqual([{ x: 10, y: 12, w: 30, h: 14 }]);
    expect(JSON.stringify(valid)).not.toContain("SENTINEL");
  });

  it("给模型的摘要不含整页正文、输入值或链接查询串", () => {
    const snapshot = {
      url: "https://allowed.example/path?token=SENTINEL-QUERY#frag",
      title: "账户",
      text: "SENTINEL-PAGE-BODY",
      elements: [{
        ref: "e1",
        tag: "input",
        role: "textbox",
        name: "用户名",
        selector: "#user",
        type: "password",
        value: "SENTINEL-VALUE",
      }],
    };
    const summary = describeScreenSnapshot(snapshot, {
      rects: [{ x: 1, y: 2, w: 10, h: 12 }],
      selectValues: [],
      complete: true,
    });
    expect(summary.refs).toEqual(["#e1"]);
    expect(summary.summary).toContain("密码字段（已遮罩）");
    expect(summary.summary).not.toContain("SENTINEL");
    expect(summary.summary).not.toContain("token=");

    const rows = describeScreenSnapshot({
      url: "https://allowed.example/orders",
      title: "订单",
      text: "SENTINEL-PAGE-BODY",
      elements: [
        { ref: "e1", tag: "row", role: "row", name: "订单 B", selector: "[data-row=b]" },
        { ref: "e2", tag: "button", role: "button", name: "处理", selector: "#b", parent: "#e1" },
      ],
    }, {
      rects: [],
      selectValues: [],
      complete: true,
    });
    expect(rows.summary).toContain('#e2 button "处理"（上级 row "订单 B"）');
  });
});
