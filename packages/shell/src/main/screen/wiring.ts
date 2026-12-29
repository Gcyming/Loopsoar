import type { LlmChunk, LlmClient } from "loopsoar-core/llm";
import type {
  ScreenActionResult,
  ScreenBlockReason,
  ScreenControlInput,
  ScreenDelivery,
  ScreenFrameMetrics,
  ScreenLastReason,
  ScreenMode,
  ScreenModelLocation,
  ScreenPendingDisclosure,
  ScreenPhase,
  ScreenProgress,
  ScreenScopeCandidate,
  ScreenStatusPayload,
} from "loopsoar-contracts";
import {
  ScreenRun,
  type ScreenRunProgress,
  type ScreenRunResult,
} from "loopsoar-services";
import type {
  ScreenOwnerIdentity,
  ScreenController,
} from "../domains/screen.js";
import {
  BrowserSurface,
  WorkerScreenFramePipeline,
  createScreenFrameHub,
  nativePixelOrder,
  type GatedSurfaceFrame,
  type ScreenViewBinding,
  type ScreenViewBindingState,
} from "./browserSurface.js";
import type { FrameHub } from "./frameHub.js";
import type { PixelOrder } from "./mask.js";
import { fullFrameMask } from "./semantics.js";
import {
  ScreenLeaseRegistry,
  type ScreenActionPolicyContext,
} from "./browserGate.js";
import {
  ScreenApprovalTable,
  type ScreenPendingApproval,
} from "./approval.js";
import {
  BrowserRunHost,
  type ScreenBrowserControl,
  type ScreenMaskState,
  type ScreenPointerOverlayPort,
} from "./browserRunHost.js";
import type { ActivityProbe } from "./takeover.js";
import { ScreenTakeoverController } from "./takeover.js";
import { createWindowsActivityProbe } from "./activityProbe.js";
import { WindowsAgentClient } from "./windowsAgentClient.js";
import { WindowsScreenRuntime } from "./windowsRuntime.js";
import { DesktopScreenRuntime } from "./desktopRuntime.js";
import {
  SCREEN_ROUTE_DATA,
  ScreenDisclosureTable,
  canonicalScreenEndpoint,
  isLocalScreenEndpoint,
  type ScreenRoute,
} from "./modelRoute.js";
export { ScreenTransferApprovalBridge, transferApprovalBinding } from "./transferApproval.js";

export interface ScreenBrowserHostPort {
  visibleSessionId(): string;
  snapshot?(sessionId?: string, tabId?: string): Promise<import("../../browserAdapter/types.js").BrowserSnapshot | null>;
  getTab?(sessionId?: string, tabId?: string): import("../browserHost.js").TabState | null;
  ensureAgentTab?(sessionId?: string, opts?: { blank?: boolean }): Promise<string | null>;
  navigate?(
    rawUrl: string,
    tabId?: string,
    sessionId?: string,
    origin?: "agent" | "user",
  ): Promise<import("../browserHost.js").NavigateOutcome>;
  goBack?(tabId?: string, sessionId?: string): Promise<{ ok: boolean; url?: string; error?: string }>;
  goForward?(tabId?: string, sessionId?: string): Promise<{ ok: boolean; url?: string; error?: string }>;
  executeScript?(script: string, sessionId?: string, tabId?: string): Promise<unknown>;
}

export interface ScreenFramePipelinePort {
  capture(epoch: number, waitMs: number): Promise<import("./browserSurface.js").GatedSurfaceFrame | null>;
  nextDelay(): number;
  trigger?(context: { force?: boolean }): void;
  dispose(): void;
}

export interface BrowserScreenRuntimeOptions {
  getBrowserHost: () => ScreenBrowserHostPort | null;
  pushStatus: (status: ScreenStatusPayload) => void;
  getModelInfo?: (sessionId: string) => ScreenModelRuntimeInfo;
  createLlm?: (sessionId: string) => LlmClient | undefined;
  getPolicyContext?: (sessionId: string, tabId: string) => ScreenActionPolicyContext;
  activityProbe?: ActivityProbe;
  getPointer?: () => ScreenPointerOverlayPort | null;
  pixelOrder?: PixelOrder;
  encodeJpegNative?: (bytes: Uint8Array, width: number, height: number) => Uint8Array;
  createPipeline?: (surface: BrowserSurface) => ScreenFramePipelinePort;
  lease?: ScreenLeaseRegistry;
  now?: () => number;
  id?: (prefix: "scope" | "run" | "req") => string;
  /** 仅接错误码；禁止把页面文本、URL、按键或坐标送到日志。 */
  reportError?: (code: string) => void;
}

export interface ScreenModelRuntimeInfo extends ScreenModelLocation {
  readonly providerId?: string;
  readonly endpoint?: string;
}

interface PickedScope {
  readonly binding: ScreenViewBinding;
  readonly snapshot: ScreenViewBindingState;
}

interface ActiveRun {
  readonly id: string;
  readonly ownerSessionId: string;
  readonly scopeId: string;
  readonly binding: ScreenViewBinding;
  readonly mode: ScreenMode;
  goal: string;
  revision: number;
  readonly epoch: number;
  phase: ScreenPhase;
  controller: AbortController;
  readonly pipeline: ScreenFramePipelinePort;
  hub: FrameHub<GatedSurfaceFrame> | null;
  frame: number;
  observation: number;
  processing: ScreenProgress["processing"];
  metrics?: ScreenFrameMetrics;
  lastReason?: ScreenLastReason;
  blockReason?: ScreenBlockReason;
  lastCapturedAt?: number;
  closed: boolean;
  llm?: LlmClient;
  modelInfo?: ScreenModelRuntimeInfo;
  modelRoute?: ScreenRoute;
  modelStarted: boolean;
  maskState?: ScreenMaskState;
  approval?: ScreenApprovalTable;
  browserRunHost?: BrowserRunHost;
  takeover?: ScreenTakeoverController;
  modelTask?: Promise<void>;
  modelToken: number;
  control: "idle" | "agent" | "user" | "paused";
  runStatus?: ScreenRunResult["status"];
  lastDelivery?: ScreenDelivery;
  pendingApproval?: ScreenStatusPayload["pendingApproval"];
  pendingDisclosure?: ScreenPendingDisclosure;
  guidance?: ScreenStatusPayload["guidance"];
}

function defaultId(prefix: "scope" | "run" | "req"): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function sameScope(left: ScreenViewBindingState, right: ScreenViewBindingState): boolean {
  return (
    left.attached === right.attached &&
    left.visible === right.visible &&
    left.navigating === right.navigating &&
    left.nav === right.nav &&
    left.refs === right.refs &&
    left.bounds?.x === right.bounds?.x &&
    left.bounds?.y === right.bounds?.y &&
    left.bounds?.width === right.bounds?.width &&
    left.bounds?.height === right.bounds?.height
  );
}

function fallbackPolicy(): ScreenActionPolicyContext {
  return {
    browserControl: false,
    permissions: null,
    permissionsHealthy: false,
    policyHealthy: false,
    grantsHealthy: false,
    policyConfig: null,
    control: "idle",
  };
}

function httpOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

function actualTabUrl(
  browser: ScreenBrowserHostPort,
  sessionId: string,
  tabId: string,
  binding?: ScreenViewBinding,
): string | null {
  try {
    const tab = browser.getTab?.(sessionId, tabId) ?? browser.getTab?.(undefined, tabId);
    if (tab?.url) return tab.url;
  } catch {
    // Fall through to the bound WebContents identity.
  }
  try {
    return binding?.view.webContents.getURL?.() ?? null;
  } catch {
    return null;
  }
}

function sameRoute(left: ScreenRoute | undefined, right: ScreenRoute | undefined): boolean {
  return Boolean(
    left &&
    right &&
    left.length === right.length &&
    left.every((value, index) => value === right[index]),
  );
}

const CAPTURE_FAILURE_CODES = new Set([
  "CAPTURE_REJECTED",
  "CAPTURE_FAILED",
  "CAPTURE_EMPTY",
  "CAPTURE_SIZE",
  "SNAPSHOT_FAILED",
  "TARGET_UNAVAILABLE",
  "TARGET_CHANGED",
  "MASK",
  "GEOMETRY",
  "WORKER_FAILED",
]);

export class BrowserScreenRuntime implements ScreenController {
  private readonly views = new Map<string, ScreenViewBinding>();
  private readonly picks = new Map<string, PickedScope>();
  private host: ScreenBrowserHostPort | null = null;
  private active: ActiveRun | null = null;
  private readonly now: () => number;
  private readonly makeId: (prefix: "scope" | "run" | "req") => string;
  private readonly disclosures: ScreenDisclosureTable;

  constructor(private readonly options: BrowserScreenRuntimeOptions) {
    this.now = options.now ?? (() => Date.now());
    this.makeId = options.id ?? defaultId;
    this.disclosures = new ScreenDisclosureTable({
      now: this.now,
      id: () => `${this.makeId("req")}-d`,
      onExpired: (runId) => this.disclosureExpired(runId),
    });
  }

  bindBrowserHost(host: ScreenBrowserHostPort): void {
    this.host = host;
  }

  attachView(binding: ScreenViewBinding): () => void {
    const key = `${binding.sessionId}::${binding.tabId}`;
    this.views.set(key, binding);
    if (this.active?.binding === binding) {
      const run = this.active;
      this.finish(run, "CAPTURE_REJECTED", true);
      this.active = null;
    }
    for (const [scopeId, picked] of this.picks) {
      if (picked.binding === binding) this.picks.delete(scopeId);
    }
    return () => {
      if (this.views.get(key) === binding) this.views.delete(key);
      if (this.active?.binding === binding) {
        const run = this.active;
        this.finish(run, "CAPTURE_REJECTED", true);
        this.active = null;
      }
      for (const [scopeId, picked] of this.picks) {
        if (picked.binding === binding) this.picks.delete(scopeId);
      }
    };
  }

  isActive(): boolean {
    return this.active !== null && !this.active.closed;
  }

  isScreenAgent(sessionId: string): boolean {
    return (
      this.active !== null &&
      !this.active.closed &&
      this.active.mode === "agent" &&
      this.active.ownerSessionId === sessionId
    );
  }

  async pick(input: { sessionId: string; kind: "browser" }): Promise<ScreenActionResult> {
    if (this.active) return { ok: true, status: this.runStatus(this.active) };
    for (const [scopeId, picked] of this.picks) {
      if (picked.binding.sessionId === this.host?.visibleSessionId()) this.picks.delete(scopeId);
    }
    const visibleSession = this.host?.visibleSessionId() ?? "";
    const candidates: ScreenScopeCandidate[] = [];
    let index = 0;
    for (const binding of this.views.values()) {
      if (binding.sessionId !== visibleSession) continue;
      const snapshot = binding.snapshot?.();
      if (
        !snapshot ||
        !snapshot.attached ||
        !snapshot.visible ||
        snapshot.navigating ||
        !snapshot.bounds ||
        snapshot.bounds.width <= 0 ||
        snapshot.bounds.height <= 0
      ) {
        continue;
      }
      index += 1;
      const scopeId = this.makeId("scope");
      this.picks.set(`${input.sessionId}::${scopeId}`, { binding, snapshot });
      candidates.push({
        scopeId,
        kind: input.kind,
        label: `内置浏览器标签 ${index}`,
        detail: "当前可见范围",
      });
    }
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
  }

  async start(input: {
    sessionId: string;
    scopeId: string;
    mode: ScreenMode;
    goal: string;
  }): Promise<ScreenActionResult> {
    if (this.active) {
      return { ok: false, error: "RUN_ACTIVE", status: this.runStatus(this.active) };
    }
    if (input.mode !== "observe" && input.mode !== "guide" && input.mode !== "agent") {
      return { ok: false, error: "UNSUPPORTED_MODE" };
    }
    const picked = this.picks.get(`${input.sessionId}::${input.scopeId}`);
    if (!picked) return { ok: false, error: "NO_TARGET" };
    const latest = picked.binding.snapshot?.();
    if (
      !latest ||
      !sameScope(latest, picked.snapshot) ||
      !latest.attached ||
      !latest.visible ||
      latest.navigating ||
      !latest.bounds
    ) {
      this.picks.delete(`${input.sessionId}::${input.scopeId}`);
      return { ok: false, error: "TARGET_CHANGED" };
    }

    let binding = picked.binding;
    const browser = this.host;
    if (input.mode !== "observe") {
      if (!browser || typeof browser.snapshot !== "function") {
        return { ok: false, error: "SCREEN_HOST_UNAVAILABLE" };
      }
      if (input.mode === "agent" && this.policyFor(input.sessionId, binding.tabId).browserControl !== true) {
        return { ok: false, error: "BROWSER_CONTROL_OFF" };
      }
    }

    const urlBrowser = browser ?? this.host;
    const sourceUrl = urlBrowser ? actualTabUrl(urlBrowser, binding.sessionId, binding.tabId, binding) : null;
    const sourceOrigin = httpOrigin(sourceUrl);
    if (input.mode === "agent" && (!browser?.ensureAgentTab || !sourceOrigin)) {
      return { ok: false, error: browser?.ensureAgentTab ? "NO_ACTUAL_URL" : "AGENT_TAB_UNAVAILABLE" };
    }

    const runId = this.makeId("run");
    const lease = this.options.lease?.beginScreen(runId, input.sessionId, binding.tabId);
    if (lease && !lease.ok) return { ok: false, error: lease.code ?? "BUSY" };
    const closeLease = (): void => {
      this.options.lease?.endScreen(runId);
    };

    if (input.mode === "agent" && browser?.ensureAgentTab) {
      let agentTabId: string | null = null;
      try {
        agentTabId = await browser.ensureAgentTab(input.sessionId);
      } catch {
        agentTabId = null;
      }
      const sid = input.sessionId.trim();
      const adopted = agentTabId ? this.views.get(`${sid}::${agentTabId}`) : undefined;
      const adoptedState = adopted?.snapshot?.();
      if (
        !agentTabId?.trim() ||
        !adopted ||
        !adoptedState ||
        !adoptedState.attached ||
        !adoptedState.visible ||
        adoptedState.navigating ||
        !adoptedState.bounds ||
        adoptedState.bounds.width <= 0 ||
        adoptedState.bounds.height <= 0
      ) {
        closeLease();
        return { ok: false, error: "AGENT_TAB_UNAVAILABLE" };
      }
      const adoptedOrigin = httpOrigin(actualTabUrl(browser, sid, agentTabId, adopted));
      if (adoptedOrigin !== sourceOrigin) {
        closeLease();
        return { ok: false, error: "ORIGIN_MISMATCH" };
      }
      const sourceLatest = picked.binding.snapshot?.();
      if (picked.binding !== adopted && (!sourceLatest || !sameScope(sourceLatest, picked.snapshot))) {
        closeLease();
        return { ok: false, error: "TARGET_CHANGED" };
      }
      if (lease && !this.options.lease?.rekeyScreen(runId, agentTabId)) {
        closeLease();
        return { ok: false, error: "AGENT_TAB_UNAVAILABLE" };
      }
      binding = adopted;
    }

    let llm: LlmClient | undefined;
    let modelInfo: ScreenModelRuntimeInfo | undefined;
    let modelRoute: ScreenRoute | undefined;
    if (input.mode !== "observe") {
      llm = this.options.createLlm?.(input.sessionId);
      modelInfo = this.modelInfoFor(input.sessionId);
      if (
        !llm ||
        !modelInfo.available ||
        modelInfo.vision === false ||
        !modelInfo.providerId ||
        !modelInfo.endpoint ||
        !modelInfo.model
      ) {
        closeLease();
        return { ok: false, error: "MODEL_UNAVAILABLE" };
      }
      modelRoute = [
        runId,
        modelInfo.providerId,
        modelInfo.endpoint,
        modelInfo.model,
        input.scopeId,
        SCREEN_ROUTE_DATA,
      ];
      if (modelInfo.location === "cloud") llm = undefined;
    }

    const controller = new AbortController();
    const maskState: ScreenMaskState | undefined =
      input.mode === "observe" ? undefined : { rects: [], version: 0 };
    let run!: ActiveRun;
    const surface = new BrowserSurface({
      binding: {
        sessionId: binding.sessionId,
        tabId: binding.tabId,
        contentsId: binding.contentsId,
        view: binding.view,
      },
      pixelOrder: this.options.pixelOrder ?? nativePixelOrder(),
      state: () =>
        input.mode === "observe"
          ? this.stateFor(run, binding)
          : this.modelStateFor(run, binding),
    });
    let pipeline: ScreenFramePipelinePort;
    try {
      pipeline = this.options.createPipeline
        ? this.options.createPipeline(surface)
        : new WorkerScreenFramePipeline(surface, {
            ...(this.options.encodeJpegNative
              ? { encodeJpegNative: this.options.encodeJpegNative }
              : {}),
          });
    } catch {
      this.options.lease?.endScreen(runId);
      return { ok: false, error: "START_FAILED" };
    }
    run = {
      id: runId,
      ownerSessionId: input.sessionId,
      scopeId: input.scopeId,
      binding,
      mode: input.mode,
      goal: input.goal,
      revision: 1,
      epoch: 1,
      phase: "observing",
      controller,
      pipeline,
      hub: null,
      frame: 0,
      observation: 0,
      processing: "capturing",
      closed: false,
      ...(llm ? { llm } : {}),
      ...(modelInfo ? { modelInfo } : {}),
      ...(modelRoute ? { modelRoute } : {}),
      ...(maskState ? { maskState } : {}),
      modelToken: 0,
      modelStarted: false,
      control: input.mode === "agent" ? "agent" : "idle",
    };
    this.active = run;
    this.picks.clear();
    this.setPointerRunState(run, true);

    if (input.mode === "observe") {
      run.hub = createScreenFrameHub(pipeline, {
        onAvailable: () => this.drain(run),
        onCaptureError: () => this.captureFailed(run),
      });
      run.hub.start(run.controller.signal);
      this.publish(run);
      return { ok: true, status: this.runStatus(run) };
    }

    if (!browser || typeof browser.snapshot !== "function" || !modelInfo || !modelRoute) {
      this.finish(run, "MODEL_UNAVAILABLE", false);
      this.active = null;
      return { ok: false, error: "MODEL_UNAVAILABLE" };
    }
    run.approval = new ScreenApprovalTable({
      timeoutMs: 180_000,
      onPending: (pending) => this.updateApproval(run, pending),
    });
    if (!this.attachModelHost(run, browser as ScreenBrowserControl)) {
      this.finish(run, "PROBE_UNAVAILABLE", false);
      this.active = null;
      return { ok: false, error: "PROBE_UNAVAILABLE" };
    }
    if (modelInfo.location === "cloud") {
      const previewed = await this.beginCloudDisclosure(run, browser as ScreenBrowserControl);
      if (!previewed.ok) {
        const status = this.finish(run, previewed.code, false);
        this.active = null;
        return { ok: false, error: previewed.code, status };
      }
    } else {
      if (!llm) {
        this.finish(run, "MODEL_UNAVAILABLE", false);
        this.active = null;
        return { ok: false, error: "MODEL_UNAVAILABLE" };
      }
      this.startCoordinator(run, llm);
    }
    this.publish(run);
    return { ok: true, status: this.runStatus(run) };
  }

  async control(input: ScreenControlInput): Promise<ScreenActionResult> {
    const run = this.active;
    if (!run || run.id !== input.runId) return { ok: false, error: "RUN_NOT_FOUND" };
    if (input.command === "pause") {
      if (!run.closed) {
        run.controller.abort();
        run.takeover?.stop();
        run.approval?.invalidateRun(run.id);
        this.disclosures.invalidateRun(run.id);
        run.pendingDisclosure = undefined;
        this.setPointerRunState(run, false);
        void run.browserRunHost?.abortInput();
        run.hub?.stop();
        run.pipeline.dispose();
        run.phase = "paused";
        run.processing = "idle";
        run.control = "paused";
        run.blockReason = "PAUSE_REQUESTED";
        this.publish(run);
      }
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
    const browser = this.host;
    if (!browser || typeof browser.snapshot !== "function" || !run.modelRoute || !run.modelInfo) {
      return { ok: false, error: "MODEL_UNAVAILABLE", status: this.runStatus(run) };
    }
    run.controller.abort();
    run.modelToken += 1;
    run.takeover?.stop();
    run.approval?.invalidateRun(run.id);
    this.disclosures.invalidateRun(run.id);
    void run.browserRunHost?.abortInput();
    run.pendingApproval = undefined;
    run.pendingDisclosure = undefined;
    run.guidance = undefined;
    run.blockReason = undefined;
    run.runStatus = undefined;
    run.modelStarted = false;
    run.revision += 1;
    run.controller = new AbortController();
    run.phase = "observing";
    run.processing = "capturing";
    run.control = run.mode === "agent" ? "agent" : "idle";
    if (!this.attachModelHost(run, browser as ScreenBrowserControl)) {
      const status = this.finish(run, "PROBE_UNAVAILABLE", true);
      this.active = null;
      return { ok: false, error: "PROBE_UNAVAILABLE", status };
    }
    if (run.modelInfo.location === "cloud") {
      const previewed = await this.beginCloudDisclosure(run, browser as ScreenBrowserControl);
      if (!previewed.ok) {
        const status = this.finish(run, previewed.code, true);
        this.active = null;
        return { ok: false, error: previewed.code, status };
      }
    } else {
      const llm = this.options.createLlm?.(run.ownerSessionId);
      if (!llm) {
        const status = this.finish(run, "MODEL_UNAVAILABLE", true);
        this.active = null;
        return { ok: false, error: "MODEL_UNAVAILABLE", status };
      }
      this.startCoordinator(run, llm);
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
    if (run.approval?.answer(run.id, input.requestId, input.decision)) {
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
    const activeRoute = this.currentModelRoute(run);
    if (!activeRoute || !sameRoute(activeRoute, run.modelRoute)) {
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
    this.startCoordinator(run, llm);
    this.publish(run);
    return { ok: true, status: this.runStatus(run) };
  }

  revokeOtherSessions(nextSessionId: string, reason: "SESSION_CHANGED"): void {
    const run = this.active;
    if (!run || run.ownerSessionId === nextSessionId) return;
    this.finish(run, reason, true);
    this.active = null;
  }

  revokeSession(sessionId: string, reason: "SESSION_DELETED" | "SESSION_CHANGED"): void {
    for (const [key, picked] of this.picks) {
      if (key.startsWith(`${sessionId}::`) || picked.binding.sessionId === sessionId) this.picks.delete(key);
    }
    const run = this.active;
    if (!run || run.ownerSessionId !== sessionId) return;
    this.finish(run, reason, true);
    this.active = null;
  }

  dispose(): void {
    const run = this.active;
    if (run) this.finish(run, "USER_STOP", false);
    this.disclosures.clear();
    this.active = null;
    this.picks.clear();
    this.views.clear();
  }

  private attachModelHost(
    run: ActiveRun,
    browser: ScreenBrowserControl,
  ): boolean {
    if (run.mode === "agent") {
      const takeover = new ScreenTakeoverController(
        this.options.activityProbe ?? createWindowsActivityProbe(),
      );
      run.takeover = takeover;
      if (!takeover.start((reason) => this.takeover(run, reason), run.controller.signal)) {
        return false;
      }
      run.control = "agent";
    }
    const host = new BrowserRunHost({
      runId: run.id,
      sessionId: run.ownerSessionId,
      scopeId: run.scopeId,
      revision: run.revision,
      epoch: run.epoch,
      goal: run.goal,
      mode: run.mode === "agent" ? "agent" : "guide",
      binding: run.binding,
      browser,
      pipeline: run.pipeline,
      maskState: run.maskState!,
      approval: run.approval!,
      ...(run.llm ? { llm: run.llm } : {}),
      policyContext: () => this.policyFor(run.ownerSessionId, run.binding.tabId, run.control),
      controlState: () => run.control,
      valid: () =>
        !run.closed &&
        this.active === run &&
        !run.controller.signal.aborted &&
        (this.options.lease ? this.options.lease.current()?.runId === run.id : true),
      signal: run.controller.signal,
      pointer: this.options.getPointer?.() ?? null,
      ...(this.options.encodeJpegNative
        ? { encodeJpegNative: this.options.encodeJpegNative }
        : {}),
      onGuidance: (guidance) => {
        if (run.closed || this.active !== run) return;
        run.guidance = guidance;
        this.publish(run);
      },
      now: this.now,
    });
    run.browserRunHost = host;
    return true;
  }

  private startCoordinator(run: ActiveRun, llm: LlmClient): void {
    const host = run.browserRunHost;
    if (!host) return;
    run.llm = llm;
    const guarded = this.guardedLlm(run, llm);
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
      () =>
        this.completeModel(run, token, {
          status: "error",
          reason: "MODEL_FAILED",
          actions: 0,
          decisions: 0,
          usage: { totalTokens: 0, inputTokens: 0, outputTokens: 0 },
        }),
    );
  }

  private async beginCloudDisclosure(
    run: ActiveRun,
    _browser: ScreenBrowserControl,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: ScreenBlockReason }> {
    const host = run.browserRunHost;
    const route = run.modelRoute;
    const info = run.modelInfo;
    if (!host || !route || !info || info.location !== "cloud") {
      return { ok: false, code: "CLOUD_PREVIEW_UNAVAILABLE" };
    }
    let observation: import("loopsoar-services").ScreenObservation;
    try {
      observation = await host.observe(run.controller.signal);
    } catch {
      return {
        ok: false,
        code: run.controller.signal.aborted ? "USER_TAKEOVER" : "CLOUD_PREVIEW_UNAVAILABLE",
      };
    }
    if (run.closed || this.active !== run || run.controller.signal.aborted) {
      return { ok: false, code: "USER_TAKEOVER" };
    }
    if (!observation.image?.base64) {
      return { ok: false, code: "CLOUD_PREVIEW_UNAVAILABLE" };
    }
    const summary = [
      `任务目标：${run.goal.replace(/[\u0000-\u001f\u007f]+/g, " ").trim()}`,
      `当前观察：${observation.summary}`,
    ].join("\n");
    try {
      const pending = this.disclosures.request({
        runId: run.id,
        route,
        preview: { mime: "image/jpeg", base64: observation.image.base64 },
        summary,
      });
      run.pendingDisclosure = {
        requestId: pending.requestId,
        ...(info.provider ? { provider: info.provider } : {}),
        endpoint: info.endpoint!,
        model: info.model!,
        data: "已遮罩画面 + 脱敏语义摘要 + 当前任务目标",
        summary: pending.summary,
        preview: pending.preview,
        expiresAt: pending.expiresAt,
      };
      run.processing = "approving";
      run.modelStarted = false;
      return { ok: true };
    } catch {
      return { ok: false, code: "CLOUD_PREVIEW_UNAVAILABLE" };
    }
  }

  private guardedLlm(run: ActiveRun, inner: LlmClient): LlmClient {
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

  private modelGateState(
    run: ActiveRun,
  ): "ok" | "SCREEN_ROUTE_CHANGED" | "SCREEN_GRANT_EXPIRED" | "SCREEN_RUN_INVALID" {
    if (run.closed || this.active !== run || run.controller.signal.aborted) {
      return "SCREEN_RUN_INVALID";
    }
    const active = this.currentModelRoute(run);
    if (!active || !sameRoute(active, run.modelRoute)) return "SCREEN_ROUTE_CHANGED";
    if (
      run.modelInfo?.location === "cloud" &&
      !this.disclosures.permits(run.id, active, this.now())
    ) {
      return "SCREEN_GRANT_EXPIRED";
    }
    return "ok";
  }

  private currentModelRoute(run: ActiveRun): ScreenRoute | null {
    const info = this.modelInfoFor(run.ownerSessionId);
    if (!info.providerId || !info.endpoint || !info.model) return null;
    return [
      run.id,
      info.providerId,
      info.endpoint,
      info.model,
      run.scopeId,
      SCREEN_ROUTE_DATA,
    ];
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
        const location = isLocalScreenEndpoint(raw.endpoint) ? "local" : "cloud";
        return {
          ...raw,
          location,
          providerId,
          endpoint: raw.endpoint,
          model: raw.model,
          available: raw.available && raw.vision !== false,
        };
      }
      return {
        ...raw,
        ...(providerId ? { providerId } : {}),
        available: raw.available && raw.vision !== false,
      };
    }
    if (!this.options.getModelInfo && this.options.createLlm) {
      return {
        location: "local",
        available: true,
        providerId: "embedded-local",
        provider: "local",
        endpoint: "http://127.0.0.1/screen",
        model: "embedded-vision",
        vision: true,
      };
    }
    return { location: "local", available: false };
  }

  private disclosureExpired(runId: string): void {
    const run = this.active;
    if (!run || run.id !== runId || run.modelStarted || run.closed) return;
    this.finish(run, "CLOUD_GRANT_EXPIRED", true);
    this.active = null;
  }

  private policyFor(
    sessionId: string,
    tabId: string,
    control?: ActiveRun["control"],
  ): ScreenActionPolicyContext {
    try {
      const value = this.options.getPolicyContext?.(sessionId, tabId) ?? fallbackPolicy();
      return { ...value, control: control ?? value.control };
    } catch {
      return fallbackPolicy();
    }
  }

  private takeover(run: ActiveRun, reason: string): void {
    if (run.closed || this.active !== run || run.phase === "paused") return;
    const block: ScreenBlockReason = reason.startsWith("probe:")
      ? "PROBE_UNAVAILABLE"
      : "USER_TAKEOVER";
    this.finish(run, block, true);
    this.active = null;
  }

  private updateApproval(run: ActiveRun, pending: readonly ScreenPendingApproval[]): void {
    if (run.closed || this.active !== run) return;
    const entry = pending.find((item) => item.runId === run.id);
    run.pendingApproval = entry
      ? {
          requestId: entry.requestId,
          target: entry.target,
          consequence: entry.consequence,
          expiresAt: entry.expiresAt,
          ...(entry.transfer ? { transfer: entry.transfer } : {}),
          ...(entry.desktop ? { desktop: entry.desktop } : {}),
        }
      : undefined;
    if (entry) run.processing = "approving";
    else if (run.processing === "approving") run.processing = "dispatching";
    this.publish(run);
  }

  private modelProgress(
    run: ActiveRun,
    token: number,
    event: ScreenRunProgress,
  ): void {
    if (run.closed || this.active !== run || token !== run.modelToken) return;
    if (run.phase === "paused") return;
    if (event.phase === "observing") {
      run.frame += 1;
      run.observation += 1;
      run.processing = "capturing";
      run.phase = "observing";
    } else if (event.phase === "planning") {
      run.processing = "planning";
      run.phase = "observing";
    } else if (event.phase === "dispatching") {
      run.processing = "dispatching";
      run.phase = "observing";
    } else if (event.phase === "verifying") {
      run.processing = "verifying";
      run.phase = "observing";
      if (event.delivery) run.lastDelivery = event.delivery;
    } else if (event.phase === "blocked") {
      run.processing = "idle";
      if (event.code) run.lastDelivery = event.delivery;
    }
    this.publish(run);
  }

  private completeModel(run: ActiveRun, token: number, result: ScreenRunResult): void {
    if (run.closed || this.active !== run || token !== run.modelToken) return;
    if (run.phase === "paused") return;
    run.runStatus = result.status;
    if (result.status === "error") {
      const code = /^[A-Z][A-Z0-9_]{2,39}$/.test(result.reason)
        ? result.reason
        : "MODEL_FAILED";
      try {
        this.options.reportError?.(code);
      } catch {
        // 诊断回调失败不能改变错误收束。
      }
    }
    run.phase = "stopped";
    run.processing = "idle";
    run.control = "idle";
    run.pendingApproval = undefined;
    run.pendingDisclosure = undefined;
    if (result.status !== "done" && !run.blockReason) {
      run.blockReason =
        result.status === "unverified"
          ? "VERIFICATION_UNPROVEN"
          : result.status === "budget"
            ? "BUDGET_EXCEEDED"
            : result.status === "blocked"
              ? "STRATEGY_DENIED"
              : result.status === "error"
                ? result.reason === "OBSERVE_FAILED" || CAPTURE_FAILURE_CODES.has(result.reason)
                  ? "CAPTURE_REJECTED"
                  : result.reason === "SCREEN_ROUTE_CHANGED"
                  ? "MODEL_ROUTE_CHANGED"
                  : result.reason === "SCREEN_GRANT_EXPIRED"
                    ? "CLOUD_GRANT_EXPIRED"
                    : "MODEL_FAILED"
                : "USER_STOP";
    }
    run.closed = true;
    run.controller.abort();
    run.takeover?.stop();
    run.approval?.invalidateRun(run.id);
    this.disclosures.invalidateRun(run.id);
    this.setPointerRunState(run, false);
    void run.browserRunHost?.abortInput();
    run.pipeline.dispose();
    this.options.lease?.endScreen(run.id);
    this.publish(run);
    this.active = null;
  }

  private stateFor(run: ActiveRun, binding: ScreenViewBinding) {
    if (run.closed || this.active !== run) return null;
    const snapshot = binding.snapshot?.();
    if (
      !snapshot ||
      !snapshot.attached ||
      !snapshot.visible ||
      snapshot.navigating ||
      !snapshot.bounds ||
      snapshot.bounds.width <= 0 ||
      snapshot.bounds.height <= 0
    ) {
      return null;
    }
    const bounds = snapshot.bounds;
    return {
      attached: true,
      visible: true,
      navigating: false,
      bounds,
      nav: snapshot.nav,
      refs: snapshot.refs,
      maskVersion: 1,
      dpr: 0,
      masks: {
        rects: [{ x: 0, y: 0, w: bounds.width, h: bounds.height }],
        clear: () => undefined,
      },
    };
  }

  private modelStateFor(run: ActiveRun, binding: ScreenViewBinding) {
    const base = this.stateFor(run, binding);
    if (!base || !run.maskState) return null;
    const bounds = base.bounds;
    const rects = run.maskState.version === 0
      ? fullFrameMask(bounds)
      : run.maskState.rects
          .map((rect) => {
            const x = Math.max(0, Math.min(bounds.width, rect.x));
            const y = Math.max(0, Math.min(bounds.height, rect.y));
            const right = Math.max(x, Math.min(bounds.width, rect.x + rect.w));
            const bottom = Math.max(y, Math.min(bounds.height, rect.y + rect.h));
            return { x, y, w: right - x, h: bottom - y };
          })
          .filter((rect) => rect.w > 0 && rect.h > 0);
    return {
      ...base,
      maskVersion: Math.max(1, run.maskState.version),
      masks: {
        rects: rects.length > 0 ? rects : fullFrameMask(bounds),
        clear: () => undefined,
      },
    };
  }

  private drain(run: ActiveRun): void {
    const frame = run.hub?.take();
    if (!frame) return;
    try {
      if (run.closed || this.active !== run) return;
      run.frame += 1;
      run.observation += 1;
      run.metrics = frame.decision.metrics;
      run.lastReason = frame.decision.reason;
      run.processing = "ready";
      run.lastCapturedAt = this.now();
      this.publish(run);
    } finally {
      frame.release();
    }
  }

  private captureFailed(run: ActiveRun): void {
    if (run.closed || this.active !== run) return;
    run.processing = "idle";
    this.publish(run);
  }

  private finish(run: ActiveRun, reason: ScreenBlockReason, publish: boolean): ScreenStatusPayload {
    if (!run.closed) {
      run.closed = true;
      run.phase = "stopped";
      run.processing = "idle";
      run.control = "idle";
      run.blockReason = reason;
      run.pendingApproval = undefined;
      run.pendingDisclosure = undefined;
      run.controller.abort();
      run.takeover?.stop();
      run.approval?.invalidateRun(run.id);
      this.disclosures.invalidateRun(run.id);
      this.setPointerRunState(run, false);
      void run.browserRunHost?.abortInput();
      run.hub?.stop();
      run.pipeline.dispose();
      this.options.lease?.endScreen(run.id);
    }
    const status = this.runStatus(run);
    if (publish) this.send(status);
    return status;
  }

  private modelFor(sessionId: string): ScreenModelLocation {
    const info = this.modelInfoFor(sessionId);
    return {
      location: info.location,
      available: info.available,
      ...(info.provider ? { provider: info.provider } : {}),
      ...(info.model ? { model: info.model } : {}),
      ...(info.vision !== undefined ? { vision: info.vision } : {}),
    };
  }

  private setPointerRunState(run: ActiveRun, active: boolean): void {
    try {
      const pointer = this.options.getPointer?.();
      if (!pointer) return;
      if (active && run.mode !== "observe") {
        pointer.hold?.(true);
        return;
      }
      pointer.highlight(null);
      pointer.hold?.(false);
      if (!active) pointer.hide?.();
    } catch {
      // 指针灯效是旁路提示，不能改变运行安全或清理闭环。
    }
  }

  private runStatus(run: ActiveRun): ScreenStatusPayload {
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
      ...(run.metrics ? { metrics: run.metrics } : {}),
      ...(run.lastReason ? { lastReason: run.lastReason } : {}),
      ...(run.blockReason ? { blockReason: run.blockReason } : {}),
      ...(run.runStatus ? { runStatus: run.runStatus } : {}),
      ...(run.lastDelivery ? { lastDelivery: run.lastDelivery } : {}),
      ...(run.pendingDisclosure ? { pendingDisclosure: run.pendingDisclosure } : {}),
      ...(run.pendingApproval ? { pendingApproval: run.pendingApproval } : {}),
      ...(run.guidance ? { guidance: run.guidance } : {}),
      model: this.modelFor(run.ownerSessionId),
    };
  }

  private publish(run: ActiveRun): void {
    this.send(this.runStatus(run));
  }

  private send(status: ScreenStatusPayload): void {
    try {
      this.options.pushStatus(status);
    } catch {
      // 主窗口关闭/销毁时停止推送；运行状态仍由 stop/dispose 收敛。
    }
  }
}

export function createScreenRuntime(options: BrowserScreenRuntimeOptions): BrowserScreenRuntime {
  return new BrowserScreenRuntime(options);
}

export interface DesktopRendererWindowLike {
  isDestroyed?(): boolean;
  webContents: {
    mainFrame?: unknown;
    isDestroyed?(): boolean;
    send?(channel: string, payload: unknown): void;
  };
}

export interface DesktopScreenModel {
  id?: string | null;
  provider?: string | null;
  model?: string | null;
  baseUrl?: string | null;
  apiFormat?: "auto" | "openai" | "anthropic";
  vision?: boolean;
}

export interface DesktopScreenWiringOptions {
  getWindow: () => DesktopRendererWindowLike | null;
  getBrowserHost: () => ScreenBrowserHostPort | null;
  /** 桌面屏幕操作总开关；只影响 Windows 桌面运行时，不影响内置浏览器。 */
  getDesktopEnabled?: () => boolean;
  getModel?: () => DesktopScreenModel | null | undefined;
  createLlm?: (sessionId: string) => LlmClient | undefined;
  getPolicyContext?: (sessionId: string, tabId: string) => ScreenActionPolicyContext;
  activityProbe?: ActivityProbe;
  getPointer?: () => ScreenPointerOverlayPort | null;
  getDesktopPointer?: () => ScreenPointerOverlayPort | null;
  createWindowsClient?: () => WindowsAgentClient | null;
  toDipRect?: (rect: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }) => { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  encodeJpegNative?: (bytes: Uint8Array, width: number, height: number) => Uint8Array;
  reportError?: (code: string) => void;
}

export interface DesktopScreenWiring {
  readonly runtime: DesktopScreenRuntime;
  readonly lease: ScreenLeaseRegistry;
  getOwner(): ScreenOwnerIdentity | null;
}

export function createDesktopScreenWiring(options: DesktopScreenWiringOptions): DesktopScreenWiring {
  const liveWindow = (): DesktopRendererWindowLike | null => {
    const win = options.getWindow();
    if (!win || win.isDestroyed?.() || win.webContents.isDestroyed?.()) return null;
    return win;
  };
  const lease = new ScreenLeaseRegistry();
  const pushStatus = (status: ScreenStatusPayload): void => {
    const win = liveWindow();
    win?.webContents.send?.("loopsoar:screen:status", status);
  };
  const modelInfo = (): ScreenModelRuntimeInfo => {
    try {
      const model = options.getModel?.();
      if (!model?.model || !model.baseUrl || !model.provider) {
        return { location: "local", available: false };
      }
      const endpoint = canonicalScreenEndpoint(model.baseUrl, model.apiFormat ?? "auto");
      const providerId = model.id ?? model.provider;
      return {
        location: isLocalScreenEndpoint(endpoint) ? "local" : "cloud",
        available: true,
        providerId,
        provider: model.provider,
        endpoint,
        model: model.model,
        ...(model.vision !== undefined ? { vision: model.vision } : {}),
      };
    } catch {
      return { location: "local", available: false };
    }
  };
  const browserRuntime = new BrowserScreenRuntime({
    lease,
    getBrowserHost: options.getBrowserHost,
    createLlm: options.createLlm,
    getPolicyContext: options.getPolicyContext,
    reportError: options.reportError,
    activityProbe: options.activityProbe ?? createWindowsActivityProbe(),
    getPointer: options.getPointer,
    pushStatus,
    getModelInfo: modelInfo,
    ...(options.encodeJpegNative ? { encodeJpegNative: options.encodeJpegNative } : {}),
  });
  const windowsClient = options.createWindowsClient
    ? options.createWindowsClient()
    : process.platform === "win32"
      ? new WindowsAgentClient()
      : null;
  const windowsRuntime = windowsClient
    ? new WindowsScreenRuntime({
        getClient: () => windowsClient,
        ...(options.getDesktopEnabled ? { getEnabled: options.getDesktopEnabled } : {}),
        getModelInfo: modelInfo,
        createLlm: options.createLlm,
        getPointer: options.getDesktopPointer ?? options.getPointer,
        ...(options.toDipRect ? { toDipRect: options.toDipRect } : {}),
        lease,
        pushStatus,
        reportError: options.reportError,
      })
    : null;
  const runtime = new DesktopScreenRuntime(browserRuntime, windowsRuntime);
  return {
    runtime,
    lease,
    getOwner: () => {
      const win = liveWindow();
      if (!win?.webContents.mainFrame) return null;
      return { sender: win.webContents, frame: win.webContents.mainFrame };
    },
  };
}
