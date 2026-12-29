import { createHash } from "node:crypto";
import type { LlmClient } from "loopsoar-core/llm";
import {
  projectPoint,
  type Outcome,
  type Projection,
  type ScreenCommand,
  type Stamp,
} from "loopsoar-core/screen";
import {
  buildScreenVerifyRequest,
  type ScreenObservation,
  type ScreenRunHost,
  type ScreenVerification,
} from "loopsoar-services";
import type { BrowserSnapshot } from "../../browserAdapter/types.js";
import type { NavigateOutcome, TabState } from "../browserHost.js";
import type { AgentInputHost, AgentInputTab } from "../agentInput.js";
import {
  getTabRegistry,
  performTypeReadback,
  type RefRegistry,
  type ScriptRunner,
} from "../../browserAdapter/refs.js";
import type { ScreenApprovalTable } from "./approval.js";
import {
  executePreparedScreenAction,
  prepareScreenAction,
  type PreparedScreenAction,
  type ScreenActionPolicyContext,
  type ScreenInputPort,
} from "./browserGate.js";
import { ScreenAgentInput } from "./browserInput.js";
import {
  resolveScreenTarget,
  type GroundedScreenTarget,
} from "./grounding.js";
import type { MaskRect } from "./mask.js";
import {
  buildScreenSemanticsScript,
  describeScreenSnapshot,
  fullFrameMask,
  parseScreenSemantics,
  type ScreenSemanticsInfo,
} from "./semantics.js";
import type { ScreenViewBinding } from "./browserSurface.js";
import type { ScreenFramePipelinePort } from "./wiring.js";

export interface ScreenBrowserControl {
  visibleSessionId(): string;
  snapshot(sessionId?: string, tabId?: string): Promise<BrowserSnapshot | null>;
  getTab?(sessionId?: string, tabId?: string): TabState | null;
  navigate?(
    rawUrl: string,
    tabId?: string,
    sessionId?: string,
    origin?: "agent" | "user",
  ): Promise<NavigateOutcome>;
  goBack?(tabId?: string, sessionId?: string): Promise<{ ok: boolean; url?: string; error?: string }>;
  goForward?(tabId?: string, sessionId?: string): Promise<{ ok: boolean; url?: string; error?: string }>;
  executeScript?(script: string, sessionId?: string, tabId?: string): Promise<unknown>;
}

export interface ScreenMaskState {
  rects: MaskRect[];
  version: number;
}

export interface ScreenPointerOverlayPort {
  setArea?(rect: { x: number; y: number; width: number; height: number } | null): void;
  moveTo?(x: number, y: number): void;
  highlight(rect: { x: number; y: number; width: number; height: number } | null): void;
  chip(text: string): void;
  click(x: number, y: number): void;
  hold?(active: boolean): void;
  hide?(): void;
  settle?(): Promise<void>;
}

export interface BrowserRunHostOptions {
  readonly runId: string;
  readonly sessionId: string;
  readonly scopeId: string;
  readonly revision: number;
  readonly epoch: number;
  readonly goal: string;
  readonly mode: "guide" | "agent";
  readonly binding: ScreenViewBinding;
  readonly browser: ScreenBrowserControl;
  readonly pipeline: ScreenFramePipelinePort;
  readonly maskState: ScreenMaskState;
  readonly approval: ScreenApprovalTable;
  readonly llm?: LlmClient;
  readonly policyContext: () => ScreenActionPolicyContext;
  readonly controlState: () => "idle" | "agent" | "user" | "paused";
  readonly valid: () => boolean;
  readonly signal: AbortSignal;
  readonly pointer?: ScreenPointerOverlayPort | null;
  readonly encodeJpegNative?: (bytes: Uint8Array, width: number, height: number) => Uint8Array;
  readonly onGuidance?: (guidance: {
    readonly kind: "label" | "circle" | "say" | "clear";
    readonly text?: string;
    readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  }) => void;
  readonly now?: () => number;
}

function hashNumber(value: unknown): number {
  const digest = createHash("sha256").update(JSON.stringify(value)).digest();
  return digest.readUInt32BE(0);
}

function abortError(): Error {
  return new DOMException("Aborted", "AbortError");
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, Math.max(0, ms));
    timer.unref?.();
    function done(): void {
      signal.removeEventListener("abort", aborted);
      resolve();
    }
    function aborted(): void {
      clearTimeout(timer);
      reject(abortError());
    }
    if (signal.aborted) aborted();
    else signal.addEventListener("abort", aborted, { once: true });
  });
}

const GUIDE_CAPABILITIES = [
  "inspect",
  "crop",
  "label",
  "circle",
  "clear",
  "say",
  "wait",
  "done",
] as const;

const AGENT_CAPABILITIES = [
  ...GUIDE_CAPABILITIES,
  "move",
  "hover",
  "click",
  "double",
  "right",
  "drag",
  "scroll",
  "type",
  "press",
  "navigate",
  "back",
  "forward",
] as const;

function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (
    bytes.byteLength < 4 ||
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8
  ) {
    return null;
  }
  let offset = 2;
  while (offset + 3 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) return null;
    const marker = bytes[offset]!;
    offset += 1;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 1 >= bytes.byteLength) return null;
    const length = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (length < 2 || offset + length > bytes.byteLength) return null;
    if (
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    ) {
      if (length < 7) return null;
      const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
      const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
      return width > 0 && height > 0 ? { width, height } : null;
    }
    offset += length;
  }
  return null;
}

export class BrowserRunHost implements ScreenRunHost {
  private readonly now: () => number;
  private maskVersion = 0;
  private frame = 0;
  private observation = 0;
  private semantics: ScreenSemanticsInfo = {
    rects: [],
    selectValues: [],
    complete: false,
  };
  private snapshot: BrowserSnapshot | null = null;
  private registry: RefRegistry | null = null;
  private latestStamp: Stamp | null = null;
  private cachedObservation: ScreenObservation | null = null;
  private lastCommand: ScreenCommand | null = null;
  private lastNavigateUrl: string | null = null;
  private lastSelectVerified = false;
  private lastTypeVerified: boolean | null = null;
  private activeInput: ScreenAgentInput | null = null;
  private llm: LlmClient | undefined;
  private goal: string;
  private modelProjection: Projection | null = null;

  constructor(private readonly options: BrowserRunHostOptions) {
    this.now = options.now ?? (() => performance.now());
    this.llm = options.llm;
    this.goal = options.goal;
  }

  setLlm(llm: LlmClient | undefined): void {
    this.llm = llm;
  }

  setGoal(goal: string): void {
    this.goal = goal;
  }

  clearCachedObservation(): void {
    this.cachedObservation = null;
    this.modelProjection = null;
  }

  async observe(signal: AbortSignal): Promise<ScreenObservation> {
    if (this.cachedObservation) {
      const cached = this.cachedObservation;
      this.cachedObservation = null;
      return cached;
    }
    return this.captureObservation(signal);
  }

  commandOptions(stamp: Stamp) {
    const refs = this.snapshot?.elements.map((element) => `#${element.ref}`) ?? [];
    const allowNavigation = (url: string): boolean => {
      try {
        const decision = this.options.policyContext();
        // 导航目标由 CommandStream 先做 http(s) 粗筛，细策略在准备动作时再完整判定。
        if (!decision.browserControl || !decision.permissionsHealthy || !decision.policyHealthy || !decision.grantsHealthy) {
          return false;
        }
        return /^https?:\/\//i.test(url);
      } catch {
        return false;
      }
    };
    if (this.options.mode === "guide") {
      return {
        capabilities: GUIDE_CAPABILITIES,
        refs,
        allowNavigation: () => false,
      };
    }
    const capabilities = [
      ...AGENT_CAPABILITIES,
      ...(this.semantics.selectValues.length > 0 ? ["select" as const] : []),
    ];
    return {
      capabilities,
      refs,
      allowNavigation,
      ...(this.semantics.selectValues.length > 0
        ? { selectOptions: this.semantics.selectValues }
        : {}),
    };
  }

  commandSignature(command: ScreenCommand): string {
    const target = (value: unknown): unknown => {
      const candidate = value as { ref?: unknown; x?: unknown; y?: unknown } | null;
      if (candidate && typeof candidate.ref === "string") {
        const rawRef = candidate.ref.replace(/^#/, "");
        const element = this.snapshot?.elements.find((item) => item.ref === rawRef);
        return {
          kind: "ref",
          tag: element?.tag ?? "unknown",
          role: element?.role ?? "unknown",
          name: element?.name ?? "",
          selector: element?.selector ?? "",
        };
      }
      if (candidate && typeof candidate.x === "number" && typeof candidate.y === "number") {
        return { kind: "point", x: candidate.x, y: candidate.y };
      }
      return null;
    };
    const payload = command as ScreenCommand & {
      target?: unknown;
      from?: unknown;
      to?: unknown;
      text?: unknown;
    };
    const canonical = {
      op: command.op,
      ...(payload.target !== undefined ? { target: target(payload.target) } : {}),
      ...(payload.from !== undefined ? { from: target(payload.from) } : {}),
      ...(payload.to !== undefined ? { to: target(payload.to) } : {}),
      ...(typeof payload.text === "string"
        ? { textDigest: createHash("sha256").update(payload.text).digest("hex").slice(0, 16) }
        : {}),
      ...(command.op === "scroll" ? { dx: command.dx, dy: command.dy } : {}),
      ...(command.op === "press" ? { keys: command.keys } : {}),
      ...(command.op === "select" ? { value: command.value } : {}),
      ...(command.op === "navigate" ? { url: command.url } : {}),
      ...(command.op === "wait" ? { ms: command.ms } : {}),
      ...(command.op === "done" ? {} : {}),
    };
    return `${command.op}:${hashNumber(canonical)}`;
  }

  async dispatch(
    stamp: Stamp,
    command: ScreenCommand,
    signal: AbortSignal,
  ): Promise<Outcome> {
    if (!this.accepts(stamp, signal)) {
      return { delivery: "not_sent", code: "STALE_OBSERVATION", evidence: [] };
    }
    const effective = this.projectCommand(command);
    if (!effective) {
      return { delivery: "not_sent", code: "GEOMETRY_UNAVAILABLE", evidence: [] };
    }
    if (
      this.options.mode === "guide" ||
      effective.op === "inspect" ||
      effective.op === "crop" ||
      effective.op === "label" ||
      effective.op === "circle" ||
      effective.op === "clear" ||
      effective.op === "say" ||
      effective.op === "wait"
    ) {
      return this.dispatchGuide(effective, signal);
    }
    return this.dispatchAgent(effective, signal);
  }

  private projectCommand(command: ScreenCommand): ScreenCommand | null {
    const projection = this.modelProjection;
    let needsProjection = false;
    const rewrite = (value: unknown): unknown => {
      if (!value || typeof value !== "object") return value;
      const target = value as { ref?: unknown; x?: unknown; y?: unknown };
      if (typeof target.ref === "string") return value;
      if (typeof target.x !== "number" || typeof target.y !== "number") return value;
      needsProjection = true;
      if (!projection) return null;
      try {
        return projectPoint({ x: target.x, y: target.y }, projection);
      } catch {
        return null;
      }
    };
    const record = command as ScreenCommand & {
      target?: unknown;
      from?: unknown;
      to?: unknown;
    };
    const target = record.target === undefined ? undefined : rewrite(record.target);
    const from = record.from === undefined ? undefined : rewrite(record.from);
    const to = record.to === undefined ? undefined : rewrite(record.to);
    if (
      (record.target !== undefined && target === null) ||
      (record.from !== undefined && from === null) ||
      (record.to !== undefined && to === null)
    ) {
      return null;
    }
    if (!needsProjection) return command;
    return {
      ...command,
      ...(target !== undefined ? { target } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
    } as ScreenCommand;
  }

  async verify(
    stamp: Stamp,
    outcome: Outcome,
    after: number,
    signal: AbortSignal,
  ): Promise<ScreenVerification> {
    if (!this.options.valid() || signal.aborted) {
      return { started: after, matches: false, proven: false };
    }
    const captureStarted = this.now();
    const fresh = await this.captureObservation(signal);
    this.cachedObservation = fresh;
    const started = captureStarted > after ? captureStarted : after + Number.EPSILON;
    if (outcome.code === "DONE_REQUESTED" || outcome.code === "DONE_UNVERIFIED") {
      const verdict = await this.verifyGoal(fresh, signal);
      return { started, ...verdict };
    }
    if (this.lastCommand?.op === "navigate" && this.lastNavigateUrl) {
      const actual = this.currentUrl();
      const matches = actual === this.lastNavigateUrl;
      return { started, matches, proven: matches };
    }
    if (this.lastCommand?.op === "type" && this.lastTypeVerified !== null) {
      return { started, matches: this.lastTypeVerified, proven: this.lastTypeVerified };
    }
    if (this.lastCommand?.op === "select" && this.lastSelectVerified) {
      return { started, matches: true, proven: true };
    }
    return { started, matches: false, proven: false };
  }

  private accepts(stamp: Stamp, signal: AbortSignal): boolean {
    if (signal.aborted || !this.options.valid() || !this.latestStamp) return false;
    return this.latestStamp.frame === stamp.frame && this.latestStamp.epoch === stamp.epoch;
  }

  private currentUrl(): string | null {
    const tab = this.options.browser.getTab?.(this.options.sessionId, this.options.binding.tabId);
    if (tab?.url) return tab.url;
    try {
      const url = this.options.binding.view.webContents.getURL?.();
      if (url) return url;
    } catch {
      // Fall through.
    }
    return this.snapshot?.url ?? null;
  }

  private scriptRunner(): ScriptRunner {
    const execute = this.options.binding.view.webContents.executeJavaScript;
    if (!execute) throw new Error("SCRIPT_UNAVAILABLE");
    return (script: string) => execute.call(this.options.binding.view.webContents, script, false);
  }

  private async captureObservation(signal: AbortSignal): Promise<ScreenObservation> {
    if (signal.aborted || !this.options.valid()) throw abortError();
    const stateBefore = this.options.binding.snapshot?.();
    if (
      !stateBefore ||
      !stateBefore.attached ||
      !stateBefore.visible ||
      stateBefore.navigating ||
      !stateBefore.bounds
    ) {
      throw new Error("TARGET_UNAVAILABLE");
    }
    const viewport = {
      width: Math.max(1, stateBefore.bounds.width),
      height: Math.max(1, stateBefore.bounds.height),
    };
    let semantics: ScreenSemanticsInfo;
    try {
      const raw = await this.scriptRunner()(buildScreenSemanticsScript());
      semantics = parseScreenSemantics(raw, viewport);
    } catch {
      semantics = {
        rects: fullFrameMask(viewport),
        selectValues: [],
        complete: false,
      };
    }
    this.semantics = semantics;
    this.maskVersion += 1;
    this.options.maskState.rects = semantics.rects.map((rect) => ({ ...rect }));
    this.options.maskState.version = this.maskVersion;

    let snapshot: BrowserSnapshot | null;
    try {
      snapshot = await this.options.browser.snapshot(this.options.sessionId, this.options.binding.tabId);
    } catch {
      snapshot = null;
    }
    if (!snapshot || (snapshot.tabId && snapshot.tabId !== this.options.binding.tabId)) {
      throw new Error("SNAPSHOT_FAILED");
    }
    this.snapshot = snapshot;
    this.registry = snapshot.tabToken ? getTabRegistry(snapshot.tabToken) : null;

    this.options.pipeline.trigger?.({ force: true });
    const frame = await this.options.pipeline.capture(this.options.epoch, 0);
    if (!frame) throw new Error("CAPTURE_REJECTED");
    let image: ScreenObservation["image"];
    let modelProjection: Projection | null = null;
    try {
      if (frame.decision.jpeg && frame.decision.jpeg.byteLength > 0) {
        const dims = jpegDimensions(frame.decision.jpeg);
        const capturedSource = frame.capture?.projection?.source;
        image = {
          mime: "image/jpeg",
          base64: Buffer.from(frame.decision.jpeg).toString("base64"),
          ...(dims ? { width: dims.width, height: dims.height } : {}),
        };
        if (dims && capturedSource) {
          modelProjection = {
            content: { x: 0, y: 0, w: dims.width, h: dims.height },
            source: { ...capturedSource },
            unit: "css",
          };
        }
      }
    } finally {
      frame.release();
    }

    const stateAfter = this.options.binding.snapshot?.();
    if (
      !stateAfter ||
      !stateAfter.attached ||
      !stateAfter.visible ||
      stateAfter.navigating ||
      stateAfter.nav !== stateBefore.nav ||
      JSON.stringify(stateAfter.bounds) !== JSON.stringify(stateBefore.bounds)
    ) {
      throw new Error("TARGET_CHANGED");
    }

    const described = describeScreenSnapshot(snapshot, semantics);
    this.modelProjection = modelProjection;
    const geometry = modelProjection
      ? `坐标图：${modelProjection.content.w}x${modelProjection.content.h} → CSS ${modelProjection.source.w}x${modelProjection.source.h}`
      : "坐标图：不可标定（只允许使用已签发 ref）";
    this.frame += 1;
    this.observation += 1;
    const stamp: Stamp = {
      sessionId: this.options.sessionId,
      runId: this.options.runId,
      revision: this.options.revision,
      epoch: this.options.epoch,
      scopeId: this.options.scopeId,
      surface: {
        kind: "browser",
        tabId: this.options.binding.tabId,
        contentsId: this.options.binding.contentsId,
        nav: stateAfter.nav,
        refs: snapshot.snapshotGen ?? stateAfter.refs,
      },
      geometry: hashNumber([stateAfter.bounds, viewport]),
      focus: hashNumber(semantics.focus ?? null),
      policy: hashNumber(this.options.policyContext()),
      observation: this.observation,
      frame: this.frame,
      capturedMs: this.now(),
    };
    this.latestStamp = stamp;
    return {
      stamp,
      summary: `${geometry}\n${described.summary}${image ? "" : "\n（图像编码不可用，仅提供语义观察）"}`,
      ...(image ? { image } : {}),
    };
  }

  private async dispatchGuide(command: ScreenCommand, signal: AbortSignal): Promise<Outcome> {
    const pointer = this.options.pointer;
    const guidance = (value: {
      kind: "label" | "circle" | "say" | "clear";
      text?: string;
      rect?: { x: number; y: number; w: number; h: number };
    }): Outcome => {
      try {
        this.options.onGuidance?.(value);
      } catch {
        // UI guidance failure does not grant any input.
      }
      return {
        delivery: "delivered_unverified",
        code: "GUIDANCE_SHOWN",
        evidence: [`guide:${value.kind}`],
      };
    };
    const ground = async (target: { ref: string } | { x: number; y: number }) =>
      resolveScreenTarget(target, {
        registry: this.registry,
        run: this.scriptRunner(),
        viewport: this.viewport(),
      });
    switch (command.op) {
      case "say":
        pointer?.chip(command.text);
        return guidance({ kind: "say", text: command.text });
      case "clear":
        pointer?.highlight(null);
        return guidance({ kind: "clear" });
      case "wait":
        try {
          await wait(command.ms, signal);
          return { delivery: "delivered_unverified", code: "WAIT_DONE", evidence: [] };
        } catch {
          return { delivery: "not_sent", code: "CANCELLED", evidence: [] };
        }
      case "inspect":
      case "crop":
      case "label":
      case "circle": {
        const grounded = await ground(command.target);
        if (!grounded.ok) return { delivery: "not_sent", code: grounded.code, evidence: [] };
        const rect = { x: grounded.box.x, y: grounded.box.y, width: grounded.box.w, height: grounded.box.h };
        pointer?.moveTo?.(grounded.point.x, grounded.point.y);
        if (command.op === "crop") {
          try {
            await this.captureCropObservation(grounded);
            return {
              delivery: "delivered_unverified",
              code: "CROP_READY",
              evidence: ["guide:crop"],
            };
          } catch {
            return { delivery: "not_sent", code: "CROP_UNAVAILABLE", evidence: [] };
          }
        }
        if (command.op === "label") {
          pointer?.highlight(rect);
          pointer?.chip(command.text);
          return guidance({ kind: "label", text: command.text, rect: grounded.box });
        }
        if (command.op === "circle") {
          pointer?.highlight(rect);
          return guidance({ kind: "circle", rect: grounded.box });
        }
        return { delivery: "delivered_unverified", code: "TARGET_INSPECTED", evidence: [`guide:${command.op}`] };
      }
      default:
        return { delivery: "not_sent", code: "GUIDE_READ_ONLY", evidence: [] };
    }
  }

  private async dispatchAgent(command: ScreenCommand, signal: AbortSignal): Promise<Outcome> {
    this.lastSelectVerified = false;
    this.lastTypeVerified = null;
    this.lastNavigateUrl = null;
    this.lastCommand = command;
    const policy = {
      ...this.options.policyContext(),
      control: this.options.controlState(),
    };
    const accepted = this.latestStamp;
    const valid = () =>
      !signal.aborted &&
      this.options.valid() &&
      this.options.controlState() === "agent" &&
      accepted !== null &&
      this.latestStamp?.frame === accepted.frame &&
      this.latestStamp?.epoch === accepted.epoch;
    const prepared = await prepareScreenAction(command, {
      runId: this.options.runId,
      revision: this.options.revision,
      epoch: this.options.epoch,
      scopeId: this.options.scopeId,
      sessionId: this.options.sessionId,
      tabId: this.options.binding.tabId,
      url: this.currentUrl(),
      registry: this.registry,
      run: this.scriptRunner(),
      viewport: this.viewport(),
      policy,
      approval: this.options.approval,
      stillValid: valid,
    });
    if (!prepared.ok) {
      return { delivery: "not_sent", code: prepared.code, evidence: [] };
    }
    if (!valid()) return { delivery: "not_sent", code: "STALE_RUN", evidence: [] };
    this.showPointerAction(command, prepared.action);

    let beforeType: string | null = null;
    const targetRef = command.op === "type" && "target" in command && "ref" in command.target
      ? command.target.ref
      : null;
    if (command.op === "type" && command.mode === "append" && targetRef) {
      const read = await performTypeReadback(this.registry, targetRef, this.scriptRunner());
      beforeType = read.ok ? read.value ?? "" : null;
    }

    const driver = new ScreenAgentInput({
      host: this.agentInputHost(),
      sessionId: this.options.sessionId,
      tabId: this.options.binding.tabId,
      stillValid: valid,
      signal,
    });
    const port: ScreenInputPort = {
      move: (point) => driver.move(point),
      click: (point, button, count) => driver.click(point, button, count),
      drag: (from, to) => driver.drag(from, to),
      scroll: (point, dx, dy) => driver.scroll(point, dx, dy),
      type: (text, mode) => driver.type(text, mode),
      press: (keys) => driver.press(keys),
      select: async (point, value) => {
        const ok = await driver.select(point, value);
        this.lastSelectVerified = ok;
        return ok;
      },
      focus: (point) => driver.focus(point),
      navigate: async (url, mode) => {
        const browser = this.options.browser;
        if (mode === "open") {
          if (!browser.navigate) return false;
          this.lastNavigateUrl = url;
          const result = await browser.navigate(
            url,
            this.options.binding.tabId,
            this.options.sessionId,
            "agent",
          );
          return result.ok && result.tabId === this.options.binding.tabId;
        }
        const result = mode === "back"
          ? await browser.goBack?.(this.options.binding.tabId, this.options.sessionId)
          : await browser.goForward?.(this.options.binding.tabId, this.options.sessionId);
        return result?.ok === true;
      },
    };
    this.activeInput = driver;
    try {
      const outcome = await executePreparedScreenAction(prepared.action, port);
      if (outcome.delivery !== "not_sent" && command.op === "type" && targetRef) {
        const read = await performTypeReadback(this.registry, targetRef, this.scriptRunner());
        const actual = read.ok ? read.value ?? "" : null;
        const expected = command.mode === "replace"
          ? command.text
          : beforeType !== null
            ? beforeType + command.text
            : null;
        this.lastTypeVerified = actual !== null && expected !== null && actual === expected;
      }
      return outcome;
    } finally {
      this.activeInput = null;
      await driver.releaseAll().catch(() => undefined);
    }
  }

  private showPointerAction(command: ScreenCommand, prepared: PreparedScreenAction): void {
    const pointer = this.options.pointer;
    if (!pointer) return;
    const target = prepared.grounded.get("target") ?? prepared.grounded.get("from");
    try {
      if (target) {
        pointer.moveTo?.(target.point.x, target.point.y);
        pointer.highlight({
          x: target.box.x,
          y: target.box.y,
          width: target.box.w,
          height: target.box.h,
        });
      }
      switch (command.op) {
        case "move":
        case "hover":
          pointer.chip("移动");
          break;
        case "click":
          if (target) pointer.click(target.point.x, target.point.y);
          pointer.chip("点击");
          break;
        case "double":
          if (target) pointer.click(target.point.x, target.point.y);
          pointer.chip("双击");
          break;
        case "right":
          if (target) pointer.click(target.point.x, target.point.y);
          pointer.chip("右键");
          break;
        case "drag":
          if (target) pointer.click(target.point.x, target.point.y);
          pointer.chip("拖拽");
          break;
        case "scroll":
          pointer.chip(
            command.dy !== 0
              ? `滚动${command.dy > 0 ? " ↓" : " ↑"}`
              : `滚动${command.dx > 0 ? " →" : " ←"}`,
          );
          break;
        case "type":
          if (target) pointer.click(target.point.x, target.point.y);
          pointer.chip("输入中");
          break;
        case "press":
          if (target) pointer.click(target.point.x, target.point.y);
          pointer.chip(`按键 ${command.keys.join("+")}`);
          break;
        case "select":
          if (target) pointer.click(target.point.x, target.point.y);
          pointer.chip("选择");
          break;
        case "navigate":
          pointer.chip("打开页面");
          break;
        case "back":
          pointer.chip("后退");
          break;
        case "forward":
          pointer.chip("前进");
          break;
        default:
          break;
      }
    } catch {
      // 覆盖层是纯视觉旁路，失败不能影响真实动作的安全检查。
    }
  }

  private async captureCropObservation(target: GroundedScreenTarget): Promise<void> {
    if (!this.options.encodeJpegNative) throw new Error("CROP_UNAVAILABLE");
    const current = this.latestStamp;
    if (!current || !this.options.valid()) throw new Error("CROP_STALE");
    this.options.pipeline.trigger?.({ force: true });
    const frame = await this.options.pipeline.capture(this.options.epoch, 0);
    if (!frame) throw new Error("CROP_UNAVAILABLE");
    try {
      const image = frame.capture.image;
      const projection = frame.capture.projection;
      if (!image || image.released || !projection) throw new Error("CROP_UNAVAILABLE");
      const source = projection.source;
      const content = projection.content;
      const pad = 32;
      const leftCss = Math.max(source.x, target.box.x - pad);
      const topCss = Math.max(source.y, target.box.y - pad);
      const rightCss = Math.min(source.x + source.w, target.box.x + target.box.w + pad);
      const bottomCss = Math.min(source.y + source.h, target.box.y + target.box.h + pad);
      if (rightCss <= leftCss || bottomCss <= topCss) throw new Error("CROP_OUTSIDE");
      const left = Math.max(0, Math.min(image.width, Math.floor((leftCss - source.x) / source.w * image.width)));
      const top = Math.max(0, Math.min(image.height, Math.floor((topCss - source.y) / source.h * image.height)));
      const right = Math.max(
        left + 1,
        Math.min(
          image.width,
          Math.ceil((rightCss - source.x) / source.w * image.width - 1e-9),
        ),
      );
      const bottom = Math.max(
        top + 1,
        Math.min(
          image.height,
          Math.ceil((bottomCss - source.y) / source.h * image.height - 1e-9),
        ),
      );
      const width = right - left;
      const height = bottom - top;
      const cropped = new Uint8Array(width * height * 4);
      for (let row = 0; row < height; row += 1) {
        const from = ((top + row) * image.width + left) * 4;
        cropped.set(image.data.subarray(from, from + width * 4), row * width * 4);
      }
      let jpeg: Uint8Array;
      try {
        jpeg = this.options.encodeJpegNative(cropped, width, height);
      } finally {
        cropped.fill(0);
      }
      const dims = jpegDimensions(jpeg);
      if (!dims) throw new Error("CROP_ENCODE");
      this.modelProjection = {
        content: { x: 0, y: 0, w: dims.width, h: dims.height },
        source: {
          x: leftCss,
          y: topCss,
          w: rightCss - leftCss,
          h: bottomCss - topCss,
        },
        unit: "css",
      };
      this.frame += 1;
      this.observation += 1;
      const stamp: Stamp = {
        ...current,
        geometry: hashNumber([
          current.geometry,
          this.modelProjection.source,
          this.modelProjection.content,
        ]),
        observation: this.observation,
        frame: this.frame,
        capturedMs: this.now(),
      };
      this.latestStamp = stamp;
      this.cachedObservation = {
        stamp,
        summary: [
          `坐标图：${dims.width}x${dims.height} → CSS ${Math.round(rightCss - leftCss)}x${Math.round(bottomCss - topCss)}`,
          `局部高清裁剪：${target.tag}${target.role && target.role !== target.tag ? `[${target.role}]` : ""}${target.label ? ` ${JSON.stringify(target.label)}` : ""}`,
          `裁剪源位置：CSS ${Math.round(leftCss)},${Math.round(topCss)}`,
        ].join("\n"),
        image: {
          mime: "image/jpeg",
          base64: Buffer.from(jpeg).toString("base64"),
          width: dims.width,
          height: dims.height,
        },
      };
    } finally {
      frame.release();
    }
  }

  async abortInput(): Promise<void> {
    await this.activeInput?.releaseAll().catch(() => undefined);
  }

  private viewport(): { width: number; height: number } {
    const bounds = this.options.binding.snapshot?.()?.bounds;
    return {
      width: Math.max(1, bounds?.width ?? 1),
      height: Math.max(1, bounds?.height ?? 1),
    };
  }

  private agentInputHost(): AgentInputHost {
    const binding = this.options.binding;
    return {
      activeSessionId: () => this.options.sessionId,
      resolve: (tabId, sessionId) => {
        if ((sessionId && sessionId !== this.options.sessionId) || (tabId && tabId !== binding.tabId)) {
          return null;
        }
        const snapshot = binding.snapshot?.();
        if (!snapshot) return null;
        const entry: AgentInputTab = {
          view: binding.view,
          adapter: {
            executeJs: (script: string) => {
              const execute = binding.view.webContents.executeJavaScript;
              if (!execute) return Promise.reject(new Error("SCRIPT_UNAVAILABLE"));
              return execute.call(binding.view.webContents, script, false);
            },
          },
          lastVisible: snapshot.visible,
        };
        return [binding.tabId, entry];
      },
      zoom: () => {
        const factor = binding.view.webContents.getZoomFactor?.() ?? 1;
        return Number.isFinite(factor) && factor > 0 ? factor : 1;
      },
      owns: (_entry, sessionId, tabId) => {
        const snapshot = binding.snapshot?.();
        return (
          tabId === binding.tabId &&
          (!sessionId || sessionId === this.options.sessionId) &&
          snapshot?.attached === true &&
          binding.view.webContents.isDestroyed?.() !== true
        );
      },
    };
  }

  private async verifyGoal(
    observation: ScreenObservation,
    signal: AbortSignal,
  ): Promise<{
    matches: boolean;
    proven: boolean;
    usage: { totalTokens: number; inputTokens: number; outputTokens: number };
  }> {
    if (!this.llm) {
      return {
        matches: false,
        proven: false,
        usage: { totalTokens: 0, inputTokens: 0, outputTokens: 0 },
      };
    }
    let text = "";
    let totalTokens = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    try {
      const request = buildScreenVerifyRequest({
        goal: this.goal,
        observation,
        signal,
      });
      for await (const chunk of this.llm.invoke(request)) {
        if (signal.aborted) break;
        if (chunk.kind === "text") {
          text = (text + chunk.text).slice(0, 512);
        } else if (chunk.kind === "usage") {
          totalTokens += Math.max(0, chunk.tokens || 0);
          inputTokens += Math.max(0, chunk.inputTokens || 0);
          outputTokens += Math.max(0, chunk.outputTokens || 0);
        } else if (chunk.kind === "tool_call" || chunk.kind === "error") {
          return { matches: false, proven: false, usage: { totalTokens, inputTokens, outputTokens } };
        } else if (chunk.kind === "done") {
          break;
        }
      }
    } catch {
      return { matches: false, proven: false, usage: { totalTokens, inputTokens, outputTokens } };
    }
    try {
      const parsed = JSON.parse(text.trim()) as { matches?: unknown; proven?: unknown };
      return {
        matches: parsed.matches === true,
        proven: parsed.matches === true && parsed.proven === true,
        usage: { totalTokens, inputTokens, outputTokens },
      };
    } catch {
      return { matches: false, proven: false, usage: { totalTokens, inputTokens, outputTokens } };
    }
  }
}
