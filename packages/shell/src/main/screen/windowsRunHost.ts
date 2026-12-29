import { createHash } from "node:crypto";
import type { LlmClient } from "loopsoar-core/llm";
import {
  projectPoint,
  type Outcome,
  type Projection,
  type ScreenCommand,
  type Stamp,
} from "loopsoar-core/screen";
import { classifySensitiveStep } from "loopsoar-core/sensitiveSteps";
import {
  buildScreenVerifyRequest,
  type ScreenObservation,
  type ScreenRunHost,
  type ScreenVerification,
} from "loopsoar-services";
import type { ScreenApprovalBinding, ScreenApprovalTable } from "./approval.js";
import type { ScreenPointerOverlayPort } from "./browserRunHost.js";
import type {
  WindowsAgentClient,
  WindowsControl,
  WindowsObservedFrame,
  WindowsResolvedTarget,
} from "./windowsAgentClient.js";

export interface WindowsRunHostOptions {
  readonly runId: string;
  readonly sessionId: string;
  readonly scopeId: string;
  readonly revision: number;
  readonly epoch: number;
  readonly goal: string;
  readonly mode: "guide" | "agent";
  readonly windowId: string;
  readonly client: WindowsAgentClient;
  readonly approval: ScreenApprovalTable;
  readonly llm?: LlmClient;
  readonly pointer?: ScreenPointerOverlayPort | null;
  readonly toDipRect?: (rect: WindowsObservedFrame["rect"]) => WindowsObservedFrame["rect"];
  readonly controlState: () => "idle" | "agent" | "user" | "paused";
  readonly sessionAllowed?: () => boolean;
  readonly valid: () => boolean;
  readonly signal: AbortSignal;
  readonly onGuidance?: (guidance: {
    readonly kind: "label" | "circle" | "say" | "clear";
    readonly text?: string;
    readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  }) => void;
  readonly now?: () => number;
}

interface WindowsLastAction {
  readonly command: ScreenCommand;
  readonly readback?: boolean;
}

function hashNumber(value: unknown): number {
  return createHash("sha256").update(JSON.stringify(value)).digest().readUInt32BE(0);
}

function hashText(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 20);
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

const GUIDE_CAPABILITIES = ["inspect", "label", "circle", "clear", "say", "wait", "done"] as const;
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
] as const;

export class WindowsRunHost implements ScreenRunHost {
  private readonly now: () => number;
  private llm: LlmClient | undefined;
  private goal: string;
  private frame = 0;
  private observation = 0;
  private cached: ScreenObservation | null = null;
  private latestStamp: Stamp | null = null;
  private controls = new Map<string, WindowsControl>();
  private projection: Projection | null = null;
  private physicalRect: WindowsObservedFrame["rect"] | null = null;
  private pointerScaleX = 1;
  private pointerScaleY = 1;
  private lastCommand: ScreenCommand | null = null;
  private lastAction: WindowsLastAction | null = null;

  constructor(private readonly options: WindowsRunHostOptions) {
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
    this.cached = null;
  }

  async observe(signal: AbortSignal): Promise<ScreenObservation> {
    if (this.cached) {
      const value = this.cached;
      this.cached = null;
      return value;
    }
    if (signal.aborted || !this.options.valid()) throw abortError();
    const frame = await this.options.client.observe(
      this.options.windowId,
      this.options.epoch,
      this.options.mode === "agent",
    );
    if (signal.aborted || !this.options.valid()) throw abortError();
    this.controls = new Map(frame.controls.map((control) => [control.ref, control]));
    this.physicalRect = frame.rect;
    const dip = this.options.toDipRect?.(frame.rect) ?? frame.rect;
    this.pointerScaleX =
      frame.rect.width > 0 && dip.width > 0 ? dip.width / frame.rect.width : 1;
    this.pointerScaleY =
      frame.rect.height > 0 && dip.height > 0 ? dip.height / frame.rect.height : 1;
    this.pointer?.setArea?.(dip);
    this.projection = {
      content: { x: 0, y: 0, w: frame.width, h: frame.height },
      source: { x: 0, y: 0, w: frame.physicalWidth, h: frame.physicalHeight },
      unit: "physical",
    };
    this.frame += 1;
    this.observation += 1;
    const focus = frame.controls.find((control) => control.focused) ?? null;
    const lines = [
      `坐标图：${frame.width}x${frame.height} → 物理 ${frame.physicalWidth}x${frame.physicalHeight}`,
      `窗口：${frame.processName} / ${frame.title || "（无标题）"}`,
      `UIA：${frame.uiaComplete ? `${frame.controls.length} 个可定位控件` : "不可用（整帧遮罩）"}`,
      ...frame.controls.slice(0, 70).map((control) =>
        `${control.ref} ${control.role}${control.name ? ` ${JSON.stringify(control.name)}` : ""}${control.enabled ? "" : "（禁用）"}`
      ),
    ];
    const stamp: Stamp = {
      sessionId: this.options.sessionId,
      runId: this.options.runId,
      revision: this.options.revision,
      epoch: this.options.epoch,
      scopeId: this.options.scopeId,
      surface: {
        kind: "windows",
        windowId: this.options.windowId,
        processBirth: frame.processBirth,
        topology: frame.topology,
      },
      geometry: hashNumber([frame.width, frame.height, frame.physicalWidth, frame.physicalHeight, frame.rect]),
      focus: hashNumber(focus),
      policy: hashNumber(this.options.controlState()),
      observation: this.observation,
      frame: this.frame,
      capturedMs: this.now(),
    };
    this.latestStamp = stamp;
    return {
      stamp,
      summary: lines.join("\n").slice(0, 7_000),
      image: { mime: "image/jpeg", base64: frame.image, width: frame.width, height: frame.height },
    };
  }

  commandOptions() {
    return {
      capabilities: this.options.mode === "guide" ? GUIDE_CAPABILITIES : AGENT_CAPABILITIES,
      refs: this.controls.keys(),
      allowNavigation: () => false,
    };
  }

  commandSignature(command: ScreenCommand): string {
    const target = (value: unknown): unknown => {
      const item = value as { ref?: unknown; x?: unknown; y?: unknown } | null;
      if (item && typeof item.ref === "string") {
        const control = this.controls.get(item.ref);
        return control
          ? { role: control.role, name: control.name }
          : { unknownRef: true };
      }
      if (item && typeof item.x === "number" && typeof item.y === "number") {
        return { x: item.x, y: item.y };
      }
      return null;
    };
    const record = command as ScreenCommand & { target?: unknown; from?: unknown; to?: unknown; text?: unknown };
    return hashText({
      op: command.op,
      target: record.target === undefined ? undefined : target(record.target),
      from: record.from === undefined ? undefined : target(record.from),
      to: record.to === undefined ? undefined : target(record.to),
      ...(typeof record.text === "string" ? { text: hashText(record.text) } : {}),
      ...(command.op === "scroll" ? { dx: command.dx, dy: command.dy } : {}),
      ...(command.op === "press" ? { keys: command.keys } : {}),
    });
  }

  async dispatch(stamp: Stamp, command: ScreenCommand, signal: AbortSignal): Promise<Outcome> {
    if (!this.accepts(stamp, signal)) {
      this.clearHighlight();
      return { delivery: "not_sent", code: "STALE_OBSERVATION", evidence: [] };
    }
    const projected = this.projectCommand(command);
    if (!projected) {
      this.clearHighlight();
      return { delivery: "not_sent", code: "OUTSIDE", evidence: [] };
    }
    if (
      this.options.mode === "guide" ||
      projected.op === "inspect" ||
      projected.op === "label" ||
      projected.op === "circle" ||
      projected.op === "clear" ||
      projected.op === "say" ||
      projected.op === "wait"
    ) {
      return this.dispatchGuide(projected, signal);
    }
    return this.dispatchAgent(projected, signal);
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
    const started = this.now();
    const fresh = await this.observe(signal);
    this.cached = fresh;
    if (outcome.code === "DONE_REQUESTED" || outcome.code === "DONE_UNVERIFIED") {
      return { started: started > after ? started : after + Number.EPSILON, ...(await this.verifyGoal(fresh, signal)) };
    }
    if (this.lastCommand?.op === "type" && this.lastAction?.readback !== undefined) {
      return {
        started: started > after ? started : after + Number.EPSILON,
        matches: this.lastAction.readback,
        proven: this.lastAction.readback,
      };
    }
    return { started: started > after ? started : after + Number.EPSILON, matches: false, proven: false };
  }

  async abortInput(): Promise<void> {
    await this.options.client.cancel(this.options.windowId, this.options.epoch).catch(() => undefined);
  }

  private get pointer(): ScreenPointerOverlayPort | null {
    return this.options.pointer ?? null;
  }

  private accepts(stamp: Stamp, signal: AbortSignal): boolean {
    return Boolean(
      !signal.aborted &&
      this.options.valid() &&
      this.latestStamp &&
      this.latestStamp.frame === stamp.frame &&
      this.latestStamp.epoch === stamp.epoch
    );
  }

  private projectCommand(command: ScreenCommand): ScreenCommand | null {
    const record = command as ScreenCommand & { target?: unknown; from?: unknown; to?: unknown };
    let needed = false;
    const rewrite = (value: unknown): unknown => {
      if (!value || typeof value !== "object") return value;
      const target = value as { ref?: unknown; x?: unknown; y?: unknown };
      if (typeof target.ref === "string") return value;
      if (typeof target.x !== "number" || typeof target.y !== "number") return value;
      needed = true;
      if (!this.projection) return null;
      try {
        const point = projectPoint({ x: target.x, y: target.y }, this.projection);
        return { x: Math.max(0, Math.floor(point.x)), y: Math.max(0, Math.floor(point.y)) };
      } catch {
        return null;
      }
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
    if (!needed) return command;
    return {
      ...command,
      ...(target !== undefined ? { target } : {}),
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
    } as ScreenCommand;
  }

  private displayBox(target: WindowsResolvedTarget): { x: number; y: number; width: number; height: number } {
    return {
      x: target.box.left * this.pointerScaleX,
      y: target.box.top * this.pointerScaleY,
      width: target.box.width * this.pointerScaleX,
      height: target.box.height * this.pointerScaleY,
    };
  }

  private displayPoint(target: WindowsResolvedTarget): { x: number; y: number } {
    return {
      x: target.point.x * this.pointerScaleX,
      y: target.point.y * this.pointerScaleY,
    };
  }

  private clearHighlight(): void {
    try {
      this.pointer?.highlight(null);
    } catch {
      // 视觉旁路不能阻塞拒绝路径。
    }
  }

  private presentTarget(target: WindowsResolvedTarget | undefined, label: string): Promise<void> {
    const pointer = this.pointer;
    if (!pointer || !target) return Promise.resolve();
    try {
      const point = this.displayPoint(target);
      pointer.moveTo?.(point.x, point.y);
      pointer.highlight(this.displayBox(target));
      pointer.chip(label);
      return Promise.resolve(pointer.settle?.()).catch(() => undefined).then(() => undefined);
    } catch {
      // 纯视觉旁路不能影响真实输入。
      return Promise.resolve();
    }
  }

  private showRipple(target: WindowsResolvedTarget): void {
    const pointer = this.pointer;
    if (!pointer) return;
    try {
      const point = this.displayPoint(target);
      pointer.click(point.x, point.y);
    } catch {
      // 输入已投递，涟漪失败不能改变结果。
    }
  }

  private async resolveTarget(
    target: unknown,
    strictAction = false,
  ): Promise<{ ok: true; value: WindowsResolvedTarget } | { ok: false; code: string }> {
    try {
      const resolved = await this.options.client.resolve(
        this.options.windowId,
        this.options.epoch,
        target as { ref: string } | { x: number; y: number },
      );
      if (resolved.password) return { ok: false, code: "PASSWORD_FIELD" };
      if (resolved.confidence === "low") {
        return { ok: false, code: "TARGET_AMBIGUOUS" };
      }
      if (strictAction && resolved.ref && resolved.confidence !== "high") {
        return { ok: false, code: "TARGET_AMBIGUOUS" };
      }
      return { ok: true, value: resolved };
    } catch (error) {
      const code = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : "RESOLVE_FAILED";
      return { ok: false, code };
    }
  }

  private async dispatchGuide(command: ScreenCommand, signal: AbortSignal): Promise<Outcome> {
    const pointer = this.pointer;
    switch (command.op) {
      case "say":
        pointer?.chip(command.text);
        this.options.onGuidance?.({ kind: "say", text: command.text });
        return { delivery: "delivered_unverified", code: "GUIDANCE_SHOWN", evidence: ["guide:say"] };
      case "clear":
        pointer?.highlight(null);
        this.options.onGuidance?.({ kind: "clear" });
        return { delivery: "delivered_unverified", code: "GUIDANCE_SHOWN", evidence: ["guide:clear"] };
      case "wait":
        try {
          await wait(command.ms, signal);
          return { delivery: "delivered_unverified", code: "WAIT_DONE", evidence: [] };
        } catch {
          return { delivery: "not_sent", code: "CANCELLED", evidence: [] };
        }
      case "inspect":
      case "label":
      case "circle": {
        const resolved = await this.resolveTarget(command.target, false);
        if (!resolved.ok) {
          this.clearHighlight();
          return { delivery: "not_sent", code: resolved.code, evidence: [] };
        }
        const point = this.displayPoint(resolved.value);
        const box = this.displayBox(resolved.value);
        pointer?.moveTo?.(point.x, point.y);
        pointer?.highlight(box);
        if (command.op === "label") {
          pointer?.chip(command.text);
          this.options.onGuidance?.({ kind: "label", text: command.text, rect: { x: box.x, y: box.y, w: box.width, h: box.height } });
        } else if (command.op === "circle") {
          this.options.onGuidance?.({ kind: "circle", rect: { x: box.x, y: box.y, w: box.width, h: box.height } });
        }
        return { delivery: "delivered_unverified", code: "TARGET_INSPECTED", evidence: [`guide:${command.op}`] };
      }
      default:
        return { delivery: "not_sent", code: "GUIDE_READ_ONLY", evidence: [] };
    }
  }

  private async dispatchAgent(command: ScreenCommand, signal: AbortSignal): Promise<Outcome> {
    this.lastCommand = command;
    this.lastAction = null;
    this.clearHighlight();
    const valid = () =>
      !signal.aborted &&
      this.options.valid() &&
      this.options.controlState() === "agent";
    if (!valid()) return { delivery: "not_sent", code: "STALE_RUN", evidence: [] };

    let targets: Record<string, WindowsResolvedTarget> = {};
    const record = command as ScreenCommand & { target?: unknown; from?: unknown; to?: unknown };
    if (record.target !== undefined) {
      const target = await this.resolveTarget(record.target, true);
      if (!target.ok) return { delivery: "not_sent", code: target.code, evidence: [] };
      targets.target = target.value;
    }
    if (record.from !== undefined) {
      const from = await this.resolveTarget(record.from, true);
      if (!from.ok) return { delivery: "not_sent", code: from.code, evidence: [] };
      targets.from = from.value;
    }
    if (record.to !== undefined) {
      const to = await this.resolveTarget(record.to, true);
      if (!to.ok) return { delivery: "not_sent", code: to.code, evidence: [] };
      targets.to = to.value;
    }
    const primary = targets.target ?? targets.from;
    if (primary && !primary.enabled) return { delivery: "not_sent", code: "TARGET_DISABLED", evidence: [] };
    if (command.op === "type") {
      const role = primary?.role ?? "";
      if (!primary || !["edit", "document", "combobox", "text", "spinner"].includes(role)) {
        return { delivery: "not_sent", code: "NOT_EDITABLE", evidence: [] };
      }
      if (primary.password) return { delivery: "not_sent", code: "PASSWORD_FIELD", evidence: [] };
    }
    if (!valid()) return { delivery: "not_sent", code: "STALE_RUN", evidence: [] };

    const targetLabel = primary ? `${primary.role}${primary.name ? ` "${primary.name}"` : ""}` : "当前窗口";
    const approvalNeeded = this.needsApproval(command, primary, targetLabel);
    const binding: ScreenApprovalBinding = {
      runId: this.options.runId,
      revision: this.options.revision,
      epoch: this.options.epoch,
      scopeId: this.options.scopeId,
      target: targetLabel,
      actionDigest: hashText(command),
      consequence: this.consequence(command, targetLabel),
      focusToken: hashText({ targets, rect: this.physicalRect }),
    };
    if (approvalNeeded) {
      const ask = this.options.approval.request(binding);
      const decision = await ask.decision;
      if (decision !== "allowOnce") return { delivery: "not_sent", code: "APPROVAL_DENIED", evidence: [] };
      if (!valid()) return { delivery: "not_sent", code: "STALE_RUN", evidence: [] };
      const again: Record<string, WindowsResolvedTarget> = {};
      if (record.target !== undefined) {
        const target = await this.resolveTarget(record.target, true);
        if (!target.ok) return { delivery: "not_sent", code: target.code, evidence: [] };
        again.target = target.value;
      }
      if (record.from !== undefined) {
        const from = await this.resolveTarget(record.from, true);
        if (!from.ok) return { delivery: "not_sent", code: from.code, evidence: [] };
        again.from = from.value;
      }
      if (record.to !== undefined) {
        const to = await this.resolveTarget(record.to, true);
        if (!to.ok) return { delivery: "not_sent", code: to.code, evidence: [] };
        again.to = to.value;
      }
      if (this.approvalSignature(targets) !== this.approvalSignature(again)) {
        this.options.approval.invalidateRun(this.options.runId);
        this.clearHighlight();
        return { delivery: "not_sent", code: "TARGET_MOVED", evidence: [] };
      }
      if (!this.options.approval.consume(ask.requestId, binding)) {
        this.clearHighlight();
        return { delivery: "not_sent", code: "APPROVAL_NOT_CONSUMED", evidence: [] };
      }
      targets = again;
    }
    if (!valid()) {
      this.clearHighlight();
      return { delivery: "not_sent", code: "STALE_RUN", evidence: [] };
    }
    const action = this.actionFor(command, targets);
    if (!action) {
      this.clearHighlight();
      return { delivery: "not_sent", code: "UNSUPPORTED_ACTION", evidence: [] };
    }
    const pointerTarget = targets.target ?? targets.from;
    const presented = this.presentTarget(
      pointerTarget,
      command.op === "type" ? "输入中" : command.op === "scroll" ? "滚动" : command.op === "press" ? "按键" : command.op === "drag" ? "拖拽" : "操作",
    );
    if (pointerTarget && this.pointer?.settle) {
      try {
        await Promise.race([presented, wait(500, signal)]);
      } catch {
        this.clearHighlight();
        return { delivery: "not_sent", code: "CANCELLED", evidence: [] };
      }
      if (!valid()) {
        this.clearHighlight();
        return { delivery: "not_sent", code: "STALE_RUN", evidence: [] };
      }
    }
    const wireTargets = Object.fromEntries(Object.entries(targets));
    try {
      const result = await this.options.client.act({
        windowId: this.options.windowId,
        epoch: this.options.epoch,
        actionId: `${this.options.runId}-${this.frame}-${hashText(command)}`,
        action,
        targets: wireTargets,
        ...(record.target && typeof (record.target as { ref?: unknown }).ref === "string"
          ? { targetRef: String((record.target as { ref: string }).ref) }
          : {}),
      });
      this.lastAction = { command, ...(result.readback !== undefined ? { readback: result.readback } : {}) };
      if (
        pointerTarget &&
        ["click", "double", "right", "drag", "type", "press"].includes(command.op)
      ) {
        this.showRipple(pointerTarget);
      }
      if (result.phase === "partial_unknown") {
        return {
          delivery: "partial_unknown",
          code: "INPUT_PARTIAL_UNKNOWN",
          evidence: ["windows:partial_unknown"],
        };
      }
      return {
        delivery: "delivered_unverified",
        code: "DELIVERED_UNVERIFIED",
        evidence: ["windows:delivered"],
      };
    } catch (error) {
      this.clearHighlight();
      const code = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : "INPUT_FAILED";
      return { delivery: "not_sent", code, evidence: [] };
    }
  }

  private needsApproval(
    command: ScreenCommand,
    target: WindowsResolvedTarget | undefined,
    label: string,
  ): boolean {
    let sessionAllowed = true;
    try {
      sessionAllowed = this.options.sessionAllowed?.() !== false;
    } catch {
      sessionAllowed = false;
    }
    if (
      !sessionAllowed &&
      ["move", "hover", "click", "double", "right", "drag", "type", "press", "scroll"].includes(command.op)
    ) {
      return true;
    }
    if (command.op === "click" || command.op === "double" || command.op === "right" || command.op === "drag") {
      return classifySensitiveStep({
        toolName: `windows_${command.op}`,
        params: { target: label, text: label },
      }).sensitive;
    }
    if (command.op === "type") {
      return classifySensitiveStep({ toolName: "windows_type", params: { text: command.text } }).sensitive ||
        Boolean(target?.name && /password|密码|验证码|支付|删除|secret/i.test(target.name));
    }
    if (command.op === "press") {
      return command.keys.some((key) => ["Enter", "Delete", "Meta"].includes(key) || key === "Ctrl");
    }
    return false;
  }

  private approvalSignature(targets: Record<string, WindowsResolvedTarget>): string {
    const stable = Object.keys(targets).sort().map((key) => {
      const target = targets[key]!;
      return [
        key,
        target.ref ?? "",
        target.role,
        target.name,
        target.identity,
        target.point.x,
        target.point.y,
        target.box.left,
        target.box.top,
        target.box.width,
        target.box.height,
        target.enabled,
        target.password,
      ];
    });
    return hashText({ stable, rect: this.physicalRect });
  }

  private consequence(command: ScreenCommand, label: string): string {
    switch (command.op) {
      case "type": return `在 ${label} ${command.mode === "replace" ? "替换" : "追加"} ${Array.from(command.text).length} 个字符`;
      case "press": return `在 ${label} 按 ${command.keys.join("+")}`;
      case "drag": return `在 ${label} 拖动鼠标`;
      default: return `${command.op} ${label}`;
    }
  }

  private actionFor(
    command: ScreenCommand,
    targets: Record<string, WindowsResolvedTarget>,
  ): Record<string, unknown> | null {
    const center = (target: WindowsResolvedTarget): { x: number; y: number } => ({
      x: Math.max(0, Math.floor(target.point.x)),
      y: Math.max(0, Math.floor(target.point.y)),
    });
    switch (command.op) {
      case "move":
      case "hover": {
        const point = center(targets.target!);
        return { op: "move", x: point.x, y: point.y };
      }
      case "click":
      case "double":
      case "right": {
        const point = center(targets.target!);
        return { op: command.op, x: point.x, y: point.y };
      }
      case "drag": {
        const from = center(targets.from!);
        const to = center(targets.to!);
        return { op: "drag", from, to };
      }
      case "scroll": {
        const point = center(targets.target!);
        return { op: "scroll", x: point.x, y: point.y, dx: command.dx, dy: command.dy };
      }
      case "type": {
        const point = center(targets.target!);
        return { op: "type", x: point.x, y: point.y, text: command.text, mode: command.mode };
      }
      case "press": {
        const target = targets.target;
        return {
          op: "press",
          ...(target ? center(target) : {}),
          keys: command.keys,
        };
      }
      default:
        return null;
    }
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
      return { matches: false, proven: false, usage: { totalTokens: 0, inputTokens: 0, outputTokens: 0 } };
    }
    let text = "";
    let totalTokens = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    try {
      const request = buildScreenVerifyRequest({ goal: this.goal, observation, signal });
      for await (const chunk of this.llm.invoke(request)) {
        if (signal.aborted) break;
        if (chunk.kind === "text") text = (text + chunk.text).slice(0, 512);
        else if (chunk.kind === "usage") {
          totalTokens += Math.max(0, chunk.tokens || 0);
          inputTokens += Math.max(0, chunk.inputTokens || 0);
          outputTokens += Math.max(0, chunk.outputTokens || 0);
        } else if (chunk.kind === "tool_call" || chunk.kind === "error") {
          return { matches: false, proven: false, usage: { totalTokens, inputTokens, outputTokens } };
        } else if (chunk.kind === "done") break;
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
