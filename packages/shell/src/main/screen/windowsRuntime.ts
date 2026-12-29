import type { LlmChunk, LlmClient } from "loopsoar-core/llm";
import type {
  ScreenActionResult,
  ScreenBlockReason,
  ScreenControlInput,
  ScreenMode,
  ScreenPhase,
  ScreenStatusPayload,
} from "loopsoar-contracts";
import { ScreenRun, type ScreenRunProgress, type ScreenRunResult } from "loopsoar-services";
import type { ScreenController } from "../domains/screen.js";
import { ScreenApprovalTable, type ScreenPendingApproval } from "./approval.js";
import {
  SCREEN_ROUTE_DATA,
  ScreenDisclosureTable,
  isLocalScreenEndpoint,
  type ScreenRoute,
} from "./modelRoute.js";
import {
  WindowsAgentClient,
  type WindowsAgentEvent,
  type WindowsCandidate,
} from "./windowsAgentClient.js";
import { WindowsRunHost } from "./windowsRunHost.js";
import type { ScreenPointerOverlayPort } from "./browserRunHost.js";
import type { ScreenModelRuntimeInfo } from "./wiring.js";
import { ScreenLeaseRegistry } from "./browserGate.js";

export interface WindowsScreenRuntimeOptions {
  readonly getClient: () => WindowsAgentClient | null;
  /** 设置总开关：返回 false 时拒绝枚举/启动，并在设置变更时由宿主调用 disable()。 */
  readonly getEnabled?: () => boolean;
  readonly getModelInfo?: (sessionId: string) => ScreenModelRuntimeInfo;
  readonly createLlm?: (sessionId: string) => LlmClient | undefined;
  readonly getPointer?: () => ScreenPointerOverlayPort | null;
  readonly toDipRect?: (rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }) => { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly lease?: ScreenLeaseRegistry;
  readonly pushStatus: (status: ScreenStatusPayload) => void;
  readonly now?: () => number;
  readonly id?: (prefix: "scope" | "run" | "req") => string;
  readonly reportError?: (code: string) => void;
}

interface PickedWindow {
  readonly token: string;
  readonly candidate: WindowsCandidate;
}

interface ActiveWindowsRun {
  readonly id: string;
  readonly ownerSessionId: string;
  readonly scopeId: string;
  readonly windowId: string;
  readonly mode: ScreenMode;
  desktopAllowed: boolean;
  goal: string;
  revision: number;
  epoch: number;
  phase: ScreenPhase;
  controller: AbortController;
  control: "idle" | "agent" | "user" | "paused";
  closed: boolean;
  frame: number;
  observation: number;
  processing: NonNullable<ScreenStatusPayload["progress"]>["processing"];
  lastCapturedAt?: number;
  lastDelivery?: ScreenStatusPayload["lastDelivery"];
  pendingApproval?: ScreenStatusPayload["pendingApproval"];
  pendingDisclosure?: ScreenStatusPayload["pendingDisclosure"];
  guidance?: ScreenStatusPayload["guidance"];
  runStatus?: ScreenStatusPayload["runStatus"];
  blockReason?: ScreenBlockReason;
  modelInfo?: ScreenModelRuntimeInfo;
  modelRoute?: ScreenRoute;
  modelStarted: boolean;
  modelToken: number;
  llm?: LlmClient;
  approval: ScreenApprovalTable;
  host?: WindowsRunHost;
  modelTask?: Promise<void>;
}

function defaultId(prefix: "scope" | "run" | "req"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function sameRoute(left: ScreenRoute | undefined, right: ScreenRoute | undefined): boolean {
  return Boolean(left && right && left.length === right.length && left.every((v, i) => v === right[i]));
}

export class WindowsScreenRuntime implements ScreenController {
  private readonly picks = new Map<string, PickedWindow>();
  private active: ActiveWindowsRun | null = null;
  private readonly now: () => number;
  private readonly makeId: (prefix: "scope" | "run" | "req") => string;
  private readonly disclosures: ScreenDisclosureTable;
  private attachedClient: WindowsAgentClient | null = null;
  private detachClient: (() => void) | undefined;
  private pointerEpoch = 0;

  constructor(private readonly options: WindowsScreenRuntimeOptions) {
    this.now = options.now ?? (() => Date.now());
    this.makeId = options.id ?? defaultId;
    this.disclosures = new ScreenDisclosureTable({
      now: this.now,
      id: () => `${this.makeId("req")}-d`,
      onExpired: (runId) => this.disclosureExpired(runId),
    });
  }

  isActive(): boolean {
    return Boolean(this.active && !this.active.closed);
  }

  isScreenAgent(sessionId: string): boolean {
    return Boolean(
      this.active &&
      !this.active.closed &&
      this.active.mode === "agent" &&
      this.active.ownerSessionId === sessionId
    );
  }

  hasPick(sessionId: string, scopeId: string): boolean {
    return this.desktopEnabled() && this.picks.has(`${sessionId}::${scopeId}`);
  }

  async pick(input: { sessionId: string; kind: "windows" }): Promise<ScreenActionResult> {
    if (!this.desktopEnabled()) {
      return { ok: false, error: "DESKTOP_SCREEN_OPERATION_DISABLED" };
    }
    if (this.active) return { ok: true, status: this.runStatus(this.active) };
    const client = this.options.getClient?.();
    if (!client) return { ok: false, error: "WINDOWS_UNAVAILABLE" };
    try {
      await client.start();
      this.attachClient(client);
      const windows = await client.pick();
      this.picks.clear();
      const candidates = windows.map((candidate, index) => {
        const scopeId = this.makeId("scope");
        this.picks.set(`${input.sessionId}::${scopeId}`, { token: candidate.id, candidate });
        return {
          scopeId,
          kind: "windows" as const,
          label: `Windows 窗口 ${index + 1} · ${candidate.process}`,
          detail: `${candidate.title || "（无标题）"} · ${candidate.width}×${candidate.height}`,
        };
      });
      const status: ScreenStatusPayload = candidates.length > 0
        ? {
            sessionId: input.sessionId,
            phase: "picking",
            candidates,
            model: this.modelFor(input.sessionId),
          }
        : {
            sessionId: input.sessionId,
            phase: "idle",
            candidates: [],
            blockReason: "NO_TARGET",
            model: this.modelFor(input.sessionId),
          };
      return { ok: candidates.length > 0, status };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error && error.message.startsWith("WINDOWS_")
          ? error.message
          : "WINDOWS_UNAVAILABLE",
      };
    }
  }

  async start(input: {
    sessionId: string;
    scopeId: string;
    mode: ScreenMode;
    goal: string;
  }): Promise<ScreenActionResult> {
    if (!this.desktopEnabled()) {
      return { ok: false, error: "DESKTOP_SCREEN_OPERATION_DISABLED" };
    }
    if (this.active) return { ok: false, error: "RUN_ACTIVE", status: this.runStatus(this.active) };
    const picked = this.picks.get(`${input.sessionId}::${input.scopeId}`);
    if (!picked) return { ok: false, error: "NO_TARGET" };
    const client = this.options.getClient?.();
    if (!client) return { ok: false, error: "WINDOWS_UNAVAILABLE" };
    try {
      await client.start();
      this.attachClient(client);
    } catch {
      return { ok: false, error: "WINDOWS_UNAVAILABLE" };
    }
    let modelInfo: ScreenModelRuntimeInfo | undefined;
    let llm: LlmClient | undefined;
    if (input.mode !== "observe") {
      if (!this.options.createLlm || typeof client.act !== "function") {
        return { ok: false, error: "MODEL_UNAVAILABLE" };
      }
      llm = this.options.createLlm(input.sessionId);
      modelInfo = this.modelInfoFor(input.sessionId);
      if (
        !llm ||
        !modelInfo.available ||
        modelInfo.vision === false ||
        !modelInfo.providerId ||
        !modelInfo.endpoint ||
        !modelInfo.model
      ) {
        return { ok: false, error: "MODEL_UNAVAILABLE" };
      }
    }
    const runId = this.makeId("run");
    const lease = this.options.lease?.beginScreen(runId, input.sessionId, picked.token);
    if (lease && !lease.ok) return { ok: false, error: lease.code ?? "BUSY" };
    const controller = new AbortController();
    let run!: ActiveWindowsRun;
    const approval = new ScreenApprovalTable({
      timeoutMs: 180_000,
      onPending: (pending) => this.updateApproval(run, pending),
    });
    run = {
      id: runId,
      ownerSessionId: input.sessionId,
      scopeId: input.scopeId,
      windowId: picked.token,
      mode: input.mode,
      desktopAllowed: input.mode !== "agent",
      goal: input.goal,
      revision: 1,
      epoch: 1,
      phase: "observing",
      controller,
      control: input.mode === "agent" ? "agent" : "idle",
      closed: false,
      frame: 0,
      observation: 0,
      processing: "capturing",
      modelStarted: false,
      modelToken: 0,
      approval,
      ...(llm ? { llm } : {}),
      ...(modelInfo ? { modelInfo } : {}),
      ...(modelInfo
        ? {
            modelRoute: [
              runId,
              modelInfo.providerId!,
              modelInfo.endpoint!,
              modelInfo.model!,
              input.scopeId,
              SCREEN_ROUTE_DATA,
            ] as ScreenRoute,
          }
        : {}),
    };
    this.active = run;
    this.picks.clear();
    run.host = this.buildHost(run, client);
    if (input.mode === "observe") {
      run.modelTask = this.observeLoop(run, run.host).then(
        () => undefined,
        () => undefined,
      );
      this.publish(run);
      return { ok: true, status: this.runStatus(run) };
    }
    if (!llm || !modelInfo) {
      this.finish(run, "MODEL_UNAVAILABLE", true);
      this.active = null;
      return { ok: false, error: "MODEL_UNAVAILABLE" };
    }
    if (input.mode === "agent") {
      const windowLabel = picked.candidate.title || picked.candidate.process || "当前窗口";
      const permission = run.approval.request({
        runId: run.id,
        revision: run.revision,
        epoch: run.epoch,
        scopeId: run.scopeId,
        target: windowLabel,
        actionDigest: `desktop-session:${picked.token}`,
        consequence: "允许本次运行操作此窗口；停止、切换会话或用户接管后立即失效。高风险步骤仍会再次询问。",
        focusToken: `desktop:${picked.token}:${picked.candidate.process}:${picked.candidate.title}`,
        desktop: {
          process: picked.candidate.process,
          windowTitle: picked.candidate.title,
        },
      });
      run.modelTask = permission.decision.then(
        async (decision) => {
          if (
            run.closed ||
            this.active !== run ||
            run.phase === "paused" ||
            run.controller.signal.aborted
          ) return;
          if (decision !== "allowOnce") {
            this.finish(run, "DESKTOP_DENIED", true);
            if (this.active === run) this.active = null;
            return;
          }
          run.desktopAllowed = true;
          this.setPointerActive(run, true);
          await this.beginModelRun(run, run.host!, llm, modelInfo);
        },
        () => {
          if (!run.closed && this.active === run) {
            this.finish(run, "MODEL_FAILED", true);
            this.active = null;
          }
        },
      );
      this.publish(run);
      return { ok: true, status: this.runStatus(run) };
    }
    this.setPointerActive(run, true);
    if (modelInfo.location === "cloud") {
      const preview = await this.beginCloudDisclosure(run, run.host);
      if (!preview.ok) {
        const status = this.finish(run, preview.code, true);
        this.active = null;
        return { ok: false, error: preview.code, status };
      }
    } else {
      this.startCoordinator(run, run.host, llm);
    }
    this.publish(run);
    return { ok: true, status: this.runStatus(run) };
  }

  private async beginModelRun(
    run: ActiveWindowsRun,
    host: WindowsRunHost,
    llm: LlmClient,
    modelInfo: ScreenModelRuntimeInfo,
  ): Promise<void> {
    if (run.closed || this.active !== run || run.controller.signal.aborted) return;
    if (modelInfo.location === "cloud") {
      const preview = await this.beginCloudDisclosure(run, host);
      if (run.closed || this.active !== run || run.controller.signal.aborted) return;
      if (!preview.ok) {
        this.finish(run, preview.code, true);
        if (this.active === run) this.active = null;
        return;
      }
      this.publish(run);
      return;
    }
    this.startCoordinator(run, host, llm);
    this.publish(run);
  }

  async control(input: ScreenControlInput): Promise<ScreenActionResult> {
    const run = this.active;
    if (!run || run.id !== input.runId) return { ok: false, error: "RUN_NOT_FOUND" };
    if (input.command === "pause") {
      run.controller.abort();
      run.approval.invalidateRun(run.id);
      this.disclosures.invalidateRun(run.id);
      run.pendingApproval = undefined;
      run.pendingDisclosure = undefined;
      this.setPointerActive(run, false);
      void run.host?.abortInput();
      run.phase = "paused";
      run.processing = "idle";
      run.control = "paused";
      run.blockReason = "PAUSE_REQUESTED";
      this.publish(run);
      return { ok: true, status: this.runStatus(run) };
    }
    const reason: ScreenBlockReason = input.command === "stop" ? "USER_STOP" : "HAND_BACK";
    const status = this.finish(run, reason, true);
    this.active = null;
    return { ok: true, status };
  }

  async revise(input: { runId: string; goal: string }): Promise<ScreenActionResult> {
    const run = this.active;
    if (!run || run.id !== input.runId) return { ok: false, error: "RUN_NOT_FOUND" };
    run.goal = input.goal;
    if (run.mode === "observe") {
      this.publish(run);
      return { ok: true, status: this.runStatus(run) };
    }
    const client = this.options.getClient?.();
    if (!client) return { ok: false, error: "WINDOWS_UNAVAILABLE" };
    run.controller.abort();
    run.modelToken += 1;
    run.controller = new AbortController();
    run.epoch += 1;
    run.revision += 1;
    run.approval.invalidateRun(run.id);
    this.disclosures.invalidateRun(run.id);
    void run.host?.abortInput();
    run.pendingApproval = undefined;
    run.pendingDisclosure = undefined;
    run.guidance = undefined;
    run.modelStarted = false;
    run.blockReason = undefined;
    run.runStatus = undefined;
    run.host = this.buildHost(run, client);
    const llm = this.options.createLlm?.(run.ownerSessionId);
    if (!llm) {
      const status = this.finish(run, "MODEL_UNAVAILABLE", true);
      this.active = null;
      return { ok: false, error: "MODEL_UNAVAILABLE", status };
    }
    if (run.modelInfo?.location === "cloud") {
      const preview = await this.beginCloudDisclosure(run, run.host);
      if (!preview.ok) {
        const status = this.finish(run, preview.code, true);
        this.active = null;
        return { ok: false, error: preview.code, status };
      }
    } else {
      this.startCoordinator(run, run.host, llm);
    }
    this.publish(run);
    return { ok: true, status: this.runStatus(run) };
  }

  async answer(input: {
    runId: string;
    requestId: string;
    decision: "allowOnce" | "deny";
  }): Promise<ScreenActionResult> {
    const run = this.active;
    if (!run || run.id !== input.runId) return { ok: false, error: "RUN_NOT_FOUND" };
    if (run.approval.answer(run.id, input.requestId, input.decision)) {
      return { ok: true, status: this.runStatus(run) };
    }
    if (!run.pendingDisclosure || run.pendingDisclosure.requestId !== input.requestId) {
      return { ok: false, error: "NO_PENDING", status: this.runStatus(run) };
    }
    if (!this.disclosures.answer(run.id, input.requestId, input.decision, this.now())) {
      return { ok: false, error: "NO_PENDING", status: this.runStatus(run) };
    }
    run.pendingDisclosure = undefined;
    if (input.decision === "deny") {
      const status = this.finish(run, "CLOUD_DENIED", true);
      this.active = null;
      return { ok: true, status };
    }
    const route = this.currentModelRoute(run);
    if (!route || !sameRoute(route, run.modelRoute)) {
      const status = this.finish(run, "MODEL_ROUTE_CHANGED", true);
      this.active = null;
      return { ok: false, error: "MODEL_ROUTE_CHANGED", status };
    }
    const llm = this.options.createLlm?.(run.ownerSessionId);
    if (!llm) {
      const status = this.finish(run, "MODEL_UNAVAILABLE", true);
      this.active = null;
      return { ok: false, error: "MODEL_UNAVAILABLE", status };
    }
    this.startCoordinator(run, run.host!, llm);
    this.publish(run);
    return { ok: true, status: this.runStatus(run) };
  }

  revokeOtherSessions(nextSessionId: string, reason: "SESSION_CHANGED"): void {
    if (!this.active || this.active.ownerSessionId === nextSessionId) return;
    this.finish(this.active, reason, true);
    this.active = null;
  }

  revokeSession(sessionId: string, reason: "SESSION_DELETED" | "SESSION_CHANGED"): void {
    for (const [key] of this.picks) {
      if (key.startsWith(`${sessionId}::`)) this.picks.delete(key);
    }
    if (this.active?.ownerSessionId === sessionId) {
      this.finish(this.active, reason, true);
      this.active = null;
    }
  }

  dispose(): void {
    if (this.active) this.finish(this.active, "USER_STOP", false);
    this.active = null;
    this.picks.clear();
    this.disclosures.clear();
    this.detachClient?.();
    this.detachClient = undefined;
    this.attachedClient = null;
    const client = this.options.getClient?.();
    client?.stop();
  }

  /** 总开关关闭：清空所有选择与授权、立即中止活动运行，并停止原生桌面助手进程。 */
  disable(): void {
    this.picks.clear();
    if (this.active) {
      this.finish(this.active, "DESKTOP_DENIED", true);
      this.active = null;
    }
    this.disclosures.clear();
    this.detachClient?.();
    this.detachClient = undefined;
    this.attachedClient = null;
    const client = this.options.getClient?.();
    client?.stop();
  }

  private desktopEnabled(): boolean {
    return this.options.getEnabled?.() !== false;
  }

  private attachClient(client: WindowsAgentClient): void {
    if (this.attachedClient === client) return;
    this.detachClient?.();
    this.attachedClient = client;
    this.detachClient = client.onEvent((event) => this.onClientEvent(event));
  }

  private onClientEvent(event: WindowsAgentEvent): void {
    const run = this.active;
    if (!run) return;
    if (event.windowId && event.windowId !== run.windowId) return;
    if (event.event === "takeover") {
      const kind = (event.reason ?? "activity").replace(/[^A-Za-z0-9]+/g, "_").slice(0, 24).toUpperCase();
      this.options.reportError?.(`TAKEOVER_${kind}`);
      this.finish(run, "USER_TAKEOVER", true);
      this.active = null;
    } else if (event.event === "fatal") {
      this.finish(run, "PROBE_UNAVAILABLE", true);
      this.active = null;
    }
  }

  private buildHost(run: ActiveWindowsRun, client: WindowsAgentClient): WindowsRunHost {
    return new WindowsRunHost({
      runId: run.id,
      sessionId: run.ownerSessionId,
      scopeId: run.scopeId,
      revision: run.revision,
      epoch: run.epoch,
      goal: run.goal,
      mode: run.mode === "agent" ? "agent" : "guide",
      windowId: run.windowId,
      client,
      approval: run.approval,
      ...(run.llm ? { llm: run.llm } : {}),
      pointer: this.options.getPointer?.() ?? null,
      ...(this.options.toDipRect ? { toDipRect: this.options.toDipRect } : {}),
      controlState: () => run.control,
      sessionAllowed: () => run.desktopAllowed,
      valid: () =>
        !run.closed &&
        this.active === run &&
        !run.controller.signal.aborted &&
        (!this.options.lease || this.options.lease.current()?.runId === run.id),
      signal: run.controller.signal,
      onGuidance: (guidance) => {
        if (run.closed || this.active !== run) return;
        run.guidance = guidance;
        this.publish(run);
      },
      now: this.now,
    });
  }

  private async observeLoop(run: ActiveWindowsRun, host: WindowsRunHost): Promise<void> {
    while (!run.closed && !run.controller.signal.aborted) {
      try {
        run.processing = "capturing";
        await host.observe(run.controller.signal);
        run.frame += 1;
        run.observation += 1;
        run.lastCapturedAt = this.now();
        run.processing = "ready";
        this.publish(run);
      } catch {
        if (run.controller.signal.aborted) return;
        this.finish(run, "CAPTURE_REJECTED", true);
        this.active = null;
        return;
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 420);
        run.controller.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        }, { once: true });
      });
    }
  }

  private startCoordinator(run: ActiveWindowsRun, host: WindowsRunHost, llm: LlmClient): void {
    const guarded = this.guardedLlm(run, llm);
    run.llm = llm;
    host.setGoal(run.goal);
    host.setLlm(guarded);
    const token = ++run.modelToken;
    run.modelStarted = true;
    run.phase = "observing";
    run.processing = "capturing";
    const coordinator = new ScreenRun({
      runId: run.id,
      sessionId: run.ownerSessionId,
      llm: guarded,
      host,
      onProgress: (progress) => this.modelProgress(run, token, progress),
    });
    run.modelTask = coordinator.run(run.goal, run.controller.signal).then(
      (result) => this.completeModel(run, token, result),
      () => this.completeModel(run, token, {
        status: "error",
        reason: "MODEL_FAILED",
        actions: 0,
        decisions: 0,
        usage: { totalTokens: 0, inputTokens: 0, outputTokens: 0 },
      }),
    );
  }

  private async beginCloudDisclosure(
    run: ActiveWindowsRun,
    host: WindowsRunHost,
  ): Promise<{ ok: true } | { ok: false; code: ScreenBlockReason }> {
    if (!run.modelRoute || !run.modelInfo) return { ok: false, code: "MODEL_UNAVAILABLE" };
    let observation;
    try {
      observation = await host.observe(run.controller.signal);
    } catch {
      return { ok: false, code: "CAPTURE_REJECTED" };
    }
    if (!observation.image?.base64) return { ok: false, code: "CLOUD_PREVIEW_UNAVAILABLE" };
    try {
      const pending = this.disclosures.request({
        runId: run.id,
        route: run.modelRoute,
        preview: { mime: "image/jpeg", base64: observation.image.base64 },
        summary: `任务目标：${run.goal}\n当前观察：${observation.summary}`,
      });
      run.pendingDisclosure = {
        requestId: pending.requestId,
        ...(run.modelInfo.provider ? { provider: run.modelInfo.provider } : {}),
        endpoint: run.modelInfo.endpoint!,
        model: run.modelInfo.model!,
        data: "已遮罩窗口画面 + 脱敏 UIA 语义 + 当前任务目标",
        summary: pending.summary,
        preview: pending.preview,
        expiresAt: pending.expiresAt,
      };
      run.processing = "approving";
      return { ok: true };
    } catch {
      return { ok: false, code: "CLOUD_PREVIEW_UNAVAILABLE" };
    }
  }

  private guardedLlm(run: ActiveWindowsRun, inner: LlmClient): LlmClient {
    const runtime = this;
    return {
      invoke(request) {
        return (async function* (): AsyncGenerator<LlmChunk> {
          const state = runtime.modelGateState(run);
          if (state !== "ok") {
            yield { kind: "error", message: state };
            return;
          }
          yield* inner.invoke(request);
        })();
      },
    };
  }

  private modelGateState(run: ActiveWindowsRun): "ok" | "SCREEN_ROUTE_CHANGED" | "SCREEN_GRANT_EXPIRED" | "SCREEN_RUN_INVALID" {
    if (run.closed || this.active !== run || run.controller.signal.aborted) return "SCREEN_RUN_INVALID";
    const active = this.currentModelRoute(run);
    if (!active || !sameRoute(active, run.modelRoute)) return "SCREEN_ROUTE_CHANGED";
    if (
      run.modelInfo?.location === "cloud" &&
      !this.disclosures.permits(run.id, active, this.now())
    ) return "SCREEN_GRANT_EXPIRED";
    return "ok";
  }

  private currentModelRoute(run: ActiveWindowsRun): ScreenRoute | null {
    const info = this.modelInfoFor(run.ownerSessionId);
    if (!info.providerId || !info.endpoint || !info.model) return null;
    return [run.id, info.providerId, info.endpoint, info.model, run.scopeId, SCREEN_ROUTE_DATA];
  }

  private modelInfoFor(sessionId: string): ScreenModelRuntimeInfo {
    let raw: ScreenModelRuntimeInfo | undefined;
    try {
      raw = this.options.getModelInfo?.(sessionId);
    } catch {
      return { location: "local", available: false };
    }
    if (raw) {
      const providerId = raw.providerId ?? raw.provider;
      if (raw.endpoint && raw.model && providerId) {
        return {
          ...raw,
          location: isLocalScreenEndpoint(raw.endpoint) ? "local" : "cloud",
          providerId,
          endpoint: raw.endpoint,
          available: raw.available && raw.vision !== false,
        };
      }
      return { ...raw, ...(providerId ? { providerId } : {}), available: raw.available && raw.vision !== false };
    }
    if (!this.options.getModelInfo && this.options.createLlm) {
      return {
        location: "local",
        available: true,
        providerId: "embedded-local",
        provider: "local",
        endpoint: "http://127.0.0.1/windows-screen",
        model: "embedded-vision",
        vision: true,
      };
    }
    return { location: "local", available: false };
  }

  private modelFor(sessionId: string): ScreenStatusPayload["model"] {
    const info = this.modelInfoFor(sessionId);
    return {
      location: info.location,
      available: info.available,
      ...(info.provider ? { provider: info.provider } : {}),
      ...(info.model ? { model: info.model } : {}),
      ...(info.vision !== undefined ? { vision: info.vision } : {}),
    };
  }

  private updateApproval(run: ActiveWindowsRun, pending: readonly ScreenPendingApproval[]): void {
    if (run.closed || this.active !== run) return;
    const entry = pending.find((item) => item.runId === run.id);
    run.pendingApproval = entry;
    if (entry) run.processing = "approving";
    else if (run.processing === "approving") run.processing = "dispatching";
    this.publish(run);
  }

  private modelProgress(run: ActiveWindowsRun, token: number, event: ScreenRunProgress): void {
    if (run.closed || this.active !== run || token !== run.modelToken || run.phase === "paused") return;
    if (event.phase === "observing") {
      run.frame += 1;
      run.observation += 1;
      run.processing = "capturing";
      run.phase = "observing";
    } else if (event.phase === "planning") {
      run.processing = "planning";
    } else if (event.phase === "dispatching") {
      run.processing = "dispatching";
    } else if (event.phase === "verifying") {
      run.processing = "verifying";
      if (event.delivery) run.lastDelivery = event.delivery;
    } else if (event.phase === "blocked") {
      run.processing = "idle";
    }
    this.publish(run);
  }

  private completeModel(run: ActiveWindowsRun, token: number, result: ScreenRunResult): void {
    if (run.closed || this.active !== run || token !== run.modelToken || run.phase === "paused") return;
    run.runStatus = result.status;
    if (result.status === "error" || result.status === "blocked") {
      this.options.reportError?.(/^[A-Z_]{3,40}$/.test(result.reason) ? result.reason : "MODEL_FAILED");
    }
    run.phase = "stopped";
    run.processing = "idle";
    run.control = "idle";
    run.pendingApproval = undefined;
    run.pendingDisclosure = undefined;
    if (result.status !== "done" && !run.blockReason) {
      run.blockReason =
        result.status === "unverified" ? "VERIFICATION_UNPROVEN" :
        result.status === "budget" ? "BUDGET_EXCEEDED" :
        result.status === "blocked" ? "STRATEGY_DENIED" :
        result.status === "error" ? (
          result.reason === "SCREEN_ROUTE_CHANGED" ? "MODEL_ROUTE_CHANGED" :
          result.reason === "SCREEN_GRANT_EXPIRED" ? "CLOUD_GRANT_EXPIRED" :
          "MODEL_FAILED"
        ) : "USER_STOP";
    }
    run.closed = true;
    run.controller.abort();
    run.approval.invalidateRun(run.id);
    this.disclosures.invalidateRun(run.id);
    if (result.status === "done") this.lingerPointer();
    else this.setPointerActive(run, false);
    void run.host?.abortInput();
    this.options.lease?.endScreen(run.id);
    this.publish(run);
    this.active = null;
  }

  private finish(run: ActiveWindowsRun, reason: ScreenBlockReason, publish: boolean): ScreenStatusPayload {
    if (!run.closed) {
      run.closed = true;
      run.phase = "stopped";
      run.processing = "idle";
      run.control = "idle";
      run.blockReason = reason;
      run.pendingApproval = undefined;
      run.pendingDisclosure = undefined;
      run.controller.abort();
      run.approval.invalidateRun(run.id);
      this.disclosures.invalidateRun(run.id);
      this.setPointerActive(run, false);
      void run.host?.abortInput();
      this.options.lease?.endScreen(run.id);
    }
    const status = this.runStatus(run);
    if (publish) this.send(status);
    return status;
  }

  private setPointerActive(run: ActiveWindowsRun, active: boolean): void {
    this.pointerEpoch += 1;
    const pointer = this.options.getPointer?.();
    if (!pointer) return;
    try {
      if (active) {
        pointer.hold?.(true);
      } else {
        pointer.highlight(null);
        pointer.hold?.(false);
        if (!active) {
          pointer.setArea?.(null);
          pointer.hide?.();
        }
      }
    } catch {
      // 视觉旁路失败不影响运行收束。
    }
  }

  private lingerPointer(): void {
    const pointer = this.options.getPointer?.();
    if (!pointer) return;
    const token = ++this.pointerEpoch;
    const timer = setTimeout(() => {
      if (this.pointerEpoch !== token || this.active) return;
      try {
        pointer.highlight(null);
        pointer.hold?.(false);
        pointer.setArea?.(null);
        pointer.hide?.();
      } catch {
        // 完成后的视觉淡出失败不影响已经释放的运行。
      }
    }, 900);
    timer.unref?.();
  }

  private disclosureExpired(runId: string): void {
    const run = this.active;
    if (!run || run.id !== runId || run.modelStarted) return;
    this.finish(run, "CLOUD_GRANT_EXPIRED", true);
    this.active = null;
  }

  private runStatus(run: ActiveWindowsRun): ScreenStatusPayload {
    return {
      sessionId: run.ownerSessionId,
      phase: run.phase,
      runId: run.id,
      mode: run.mode,
      scopeId: run.scopeId,
      progress: {
        frame: run.frame,
        observation: run.observation,
        processing: run.processing,
        ...(run.lastCapturedAt !== undefined ? { lastCapturedAt: run.lastCapturedAt } : {}),
      },
      ...(run.lastDelivery ? { lastDelivery: run.lastDelivery } : {}),
      ...(run.pendingDisclosure ? { pendingDisclosure: run.pendingDisclosure } : {}),
      ...(run.pendingApproval ? { pendingApproval: run.pendingApproval } : {}),
      ...(run.guidance ? { guidance: run.guidance } : {}),
      ...(run.runStatus ? { runStatus: run.runStatus } : {}),
      ...(run.blockReason ? { blockReason: run.blockReason } : {}),
      model: this.modelFor(run.ownerSessionId),
    };
  }

  private publish(run: ActiveWindowsRun): void {
    this.send(this.runStatus(run));
  }

  private send(status: ScreenStatusPayload): void {
    try {
      this.options.pushStatus(status);
    } catch {
      // Owner lost; stop path remains authoritative.
    }
  }
}
