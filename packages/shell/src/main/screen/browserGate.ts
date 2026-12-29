import { createHash } from "node:crypto";
import type { BrowserActionKind, BrowserPolicyConfig } from "loopsoar-core/browser";
import type { Delivery, Outcome, ScreenCommand } from "loopsoar-core/screen";
import { classifySensitiveStep } from "loopsoar-core/sensitiveSteps";
import type { Permissions } from "loopsoar-core/permissions";
import {
  combineScreenVerdicts,
  evaluateScreenPolicy,
  type ScreenControlState,
  type ScreenPolicyDecision,
  type ScreenPolicyInput,
  type ScreenPolicyVerdict,
} from "loopsoar-services";
import { buildFocusProbeScript, type RefRegistry, type ScriptRunner } from "../../browserAdapter/refs.js";
import type { ScreenApprovalBinding, ScreenApprovalTable } from "./approval.js";
import {
  resolveScreenTarget,
  type GroundedScreenTarget,
  type GroundingResult,
  type ScreenGroundTarget,
} from "./grounding.js";

export interface ActiveScreenLease {
  readonly runId: string;
  readonly sessionId: string;
  readonly tabId: string;
}

export interface ScreenLeaseBeginResult {
  readonly ok: boolean;
  readonly code?: "RUN_ACTIVE" | "BROWSER_TOOL_ACTIVE" | "INVALID_TARGET";
}

export interface OrdinaryBrowserLease {
  readonly ok: boolean;
  readonly code?: "SCREEN_LEASE_ACTIVE";
  release(): void;
}

/**
 * 同一桌面浏览器只有一个输入/观察租约。屏幕运行与普通 browser_* 工具不能
 * 对同一浏览器并行读图、快照或输入，否则旧引用和屏幕动作会互相踩踏。
 */
export class ScreenLeaseRegistry {
  private screen: ActiveScreenLease | null = null;
  private readonly ordinary = new Set<symbol>();

  current(): ActiveScreenLease | undefined {
    return this.screen ? { ...this.screen } : undefined;
  }

  beginScreen(runId: string, sessionId: string, tabId: string): ScreenLeaseBeginResult {
    if (!runId.trim() || !sessionId.trim() || !tabId.trim()) {
      return { ok: false, code: "INVALID_TARGET" };
    }
    if (this.screen) return { ok: false, code: "RUN_ACTIVE" };
    if (this.ordinary.size > 0) return { ok: false, code: "BROWSER_TOOL_ACTIVE" };
    this.screen = { runId, sessionId, tabId };
    return { ok: true };
  }

  endScreen(runId: string): boolean {
    if (!this.screen || this.screen.runId !== runId) return false;
    this.screen = null;
    return true;
  }

  /** 代操作克隆任务页后，在同一租约内原子改绑目标，避免异步准备窗口被普通工具插入。 */
  rekeyScreen(runId: string, tabId: string): boolean {
    if (!this.screen || this.screen.runId !== runId || !tabId.trim()) return false;
    this.screen = { ...this.screen, tabId };
    return true;
  }

  enterOrdinary(_sessionId: string | undefined, _toolName: string): OrdinaryBrowserLease {
    if (this.screen) {
      return { ok: false, code: "SCREEN_LEASE_ACTIVE", release: () => undefined };
    }
    const token = Symbol("browser-tool");
    this.ordinary.add(token);
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.ordinary.delete(token);
      },
    };
  }
}

export interface ScreenActionPolicyContext {
  readonly browserControl: boolean;
  readonly permissions?: Pick<Permissions, "browser"> | null;
  readonly permissionsHealthy: boolean;
  readonly policyHealthy: boolean;
  readonly grantsHealthy: boolean;
  readonly policyConfig?: BrowserPolicyConfig | null;
  readonly control: ScreenControlState;
  readonly sandbox?: ScreenPolicyVerdict;
}

export interface ScreenActionContext {
  readonly runId: string;
  readonly revision: number;
  readonly epoch: number;
  readonly scopeId: string;
  readonly sessionId: string;
  readonly tabId: string;
  readonly url: string | null;
  readonly registry: RefRegistry | null;
  readonly run: ScriptRunner;
  readonly viewport: { readonly width: number; readonly height: number };
  readonly policy: ScreenActionPolicyContext;
  readonly approval: ScreenApprovalTable;
  readonly stillValid: () => boolean;
}

export interface ScreenInputPort {
  move(point: { x: number; y: number }): Promise<boolean>;
  click(point: { x: number; y: number }, button: "left" | "right", count: number): Promise<boolean>;
  drag(from: { x: number; y: number }, to: { x: number; y: number }): Promise<boolean>;
  scroll(point: { x: number; y: number }, dx: number, dy: number): Promise<boolean>;
  type(text: string, mode: "append" | "replace"): Promise<boolean>;
  press(keys: readonly string[]): Promise<boolean>;
  select(point: { x: number; y: number }, value: string): Promise<boolean>;
  focus?(point: { x: number; y: number }): Promise<boolean>;
  navigate?(url: string, mode: "open" | "back" | "forward"): Promise<boolean>;
  switchTab?(tab: string): Promise<boolean>;
  upload?(point: { x: number; y: number }, files: readonly string[]): Promise<boolean>;
  download?(point: { x: number; y: number }): Promise<boolean>;
}

interface GroundedFocus {
  readonly point: { x: number; y: number };
  readonly label: string;
  readonly tag: string;
  readonly type: string;
  readonly role: string;
  readonly editable: boolean;
  readonly multiline: boolean;
  readonly focusToken: string;
}

export interface PreparedScreenAction {
  readonly command: ScreenCommand;
  readonly context: ScreenActionContext;
  readonly actionKind: BrowserActionKind;
  readonly grounded: ReadonlyMap<string, GroundedScreenTarget>;
  readonly focus?: GroundedFocus;
  readonly focusToken: string;
  readonly policyCode: string;
  readonly approval?: {
    readonly table: ScreenApprovalTable;
    readonly requestId: string;
    readonly binding: ScreenApprovalBinding;
  };
}

export type PrepareScreenActionResult =
  | { readonly ok: true; readonly action: PreparedScreenAction }
  | { readonly ok: false; readonly code: string; readonly message: string };

function fail(code: string, message: string): PrepareScreenActionResult {
  return { ok: false, code, message };
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 20);
}

function actionKind(command: ScreenCommand): BrowserActionKind {
  switch (command.op) {
    case "navigate":
    case "back":
    case "forward":
      return "navigate";
    case "click":
    case "double":
    case "right":
    case "hover":
    case "drag":
    case "select":
      return "click";
    case "type":
      return "type";
    case "press":
      return command.keys.some((key) => key === "v" || key === "x" || key === "c")
        ? "clipboard"
        : "type";
    case "upload":
      return "upload";
    case "download":
      return "download";
    default:
      return "read";
  }
}

function targetRequests(command: ScreenCommand): Array<{ key: string; target: ScreenGroundTarget }> {
  switch (command.op) {
    case "inspect":
    case "crop":
    case "label":
    case "circle":
    case "move":
    case "hover":
    case "click":
    case "double":
    case "right":
    case "scroll":
    case "type":
    case "select":
    case "upload":
    case "download":
      return [{ key: "target", target: command.target }];
    case "drag":
      return [
        { key: "from", target: command.from },
        { key: "to", target: command.to },
      ];
    case "press":
      return command.target ? [{ key: "target", target: command.target }] : [];
    default:
      return [];
  }
}

async function groundTargets(
  command: ScreenCommand,
  context: ScreenActionContext,
): Promise<{ ok: true; grounded: Map<string, GroundedScreenTarget> } | { ok: false; code: string; message: string }> {
  const grounded = new Map<string, GroundedScreenTarget>();
  for (const item of targetRequests(command)) {
    const result: GroundingResult = await resolveScreenTarget(item.target, {
      registry: context.registry,
      run: context.run,
      viewport: context.viewport,
    });
    if (!result.ok) return result;
    grounded.set(item.key, result);
  }
  return { ok: true, grounded };
}

function focusLabel(tag: string, type: string, label: string): string {
  return `${tag}${type ? `[${type}]` : ""}${label ? ` ${label}` : ""}`.trim();
}

function groundLabel(target: GroundedScreenTarget): string {
  return focusLabel(target.tag, target.type ?? "", target.label);
}

function focusDescription(focus: GroundedFocus): string {
  return focusLabel(focus.tag, focus.type, focus.label);
}

function safeText(value: unknown, max: number): string {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
    : "";
}

async function groundFocus(context: ScreenActionContext): Promise<GroundedFocus | { ok: false; code: string; message: string }> {
  let raw: unknown;
  try {
    raw = await context.run(buildFocusProbeScript());
  } catch {
    return { ok: false, code: "FOCUS_UNKNOWN", message: "无法读取当前焦点，拒绝键盘动作" };
  }
  const probe = raw as Record<string, unknown> | null;
  if (!probe || probe.ok !== true) {
    return { ok: false, code: "FOCUS_UNKNOWN", message: "当前没有可核验的焦点元素" };
  }
  const tag = safeText(probe.tag, 24).toLowerCase();
  if (!tag) {
    return { ok: false, code: "FOCUS_UNKNOWN", message: "焦点探针无法证明元素身份" };
  }
  const type = safeText(probe.type, 32).toLowerCase();
  const role = safeText(probe.role, 32).toLowerCase() || tag;
  const label = safeText(probe.name, 80);
  const editable = probe.editable === true;
  const multiline = probe.multiline === true;
  const token = hash([tag, type, role, label, editable, multiline, context.registry?.gen ?? 0]);
  return {
    point: { x: context.viewport.width / 2, y: context.viewport.height / 2 },
    label,
    tag,
    type,
    role,
    editable,
    multiline,
    focusToken: token,
  };
}

function sensitiveStep(command: ScreenCommand, grounded: Map<string, GroundedScreenTarget>, focus?: GroundedFocus): boolean {
  const label = (key: string): string => {
    const target = grounded.get(key);
    return target ? groundLabel(target) : "";
  };
  switch (command.op) {
    case "click":
    case "double":
    case "right":
      return classifySensitiveStep({
        toolName: "browser_click",
        params: { target: label("target"), text: label("target") },
      }).sensitive;
    case "drag":
      return classifySensitiveStep({
        toolName: "browser_drag",
        params: { from: label("from"), to: label("to"), text: `${label("from")} ${label("to")}` },
      }).sensitive;
    case "type": {
      const target = grounded.get("target");
      if (target?.type === "password") return true;
      return classifySensitiveStep({ toolName: "browser_type", params: { text: command.text } }).sensitive;
    }
    case "press":
      return classifySensitiveStep({
        toolName: "browser_press_key",
        params: { key: command.keys.join("+"), name: focus?.label ?? label("target") },
      }).sensitive;
    case "select":
      return classifySensitiveStep({
        toolName: "browser_select",
        params: { value: command.value, label: label("target") },
      }).sensitive;
    case "navigate":
      return classifySensitiveStep({ toolName: "browser_navigate", url: command.url }).sensitive;
    default:
      return false;
  }
}

function decidePolicy(
  command: ScreenCommand,
  context: ScreenActionContext,
  action: BrowserActionKind,
  sensitive: boolean,
): ScreenPolicyDecision {
  const evaluate = (url: string | null, kind: BrowserActionKind): ScreenPolicyDecision =>
    evaluateScreenPolicy({
      browserControl: context.policy.browserControl,
      permissions: context.policy.permissions,
      permissionsHealthy: context.policy.permissionsHealthy,
      policyHealthy: context.policy.policyHealthy,
      grantsHealthy: context.policy.grantsHealthy,
      policyConfig: context.policy.policyConfig,
      url,
      action: kind,
      control: context.policy.control,
      ...(context.policy.sandbox ? { sandbox: context.policy.sandbox } : {}),
      sensitive,
    } satisfies ScreenPolicyInput);

  if (command.op === "navigate") {
    const source = evaluate(context.url, "read");
    const target = evaluate(command.url, "navigate");
    const verdict = combineScreenVerdicts([source.verdict, target.verdict]);
    if (verdict === "deny") return source.verdict === "deny" ? source : target;
    if (verdict === "confirm") return source.verdict === "confirm" ? source : target;
    return target;
  }
  return evaluate(context.url, action);
}

function sameGrounding(
  before: Map<string, GroundedScreenTarget>,
  after: Map<string, GroundedScreenTarget>,
): boolean {
  if (before.size !== after.size) return false;
  for (const [key, target] of before) {
    const next = after.get(key);
    if (!next || next.focusToken !== target.focusToken) return false;
  }
  return true;
}

function consequenceOf(
  command: ScreenCommand,
  grounded: Map<string, GroundedScreenTarget>,
  focus?: GroundedFocus,
): { target: string; consequence: string } {
  const target = grounded.get("target") ?? grounded.get("from");
  const targetLabel = target
    ? groundLabel(target)
    : focus
      ? focusDescription(focus)
      : "当前页面";
  switch (command.op) {
    case "click":
      return { target: targetLabel, consequence: `点击 ${targetLabel}` };
    case "double":
      return { target: targetLabel, consequence: `双击 ${targetLabel}` };
    case "right":
      return { target: targetLabel, consequence: `右键点击 ${targetLabel}` };
    case "move":
    case "hover":
      return { target: targetLabel, consequence: `移动鼠标到 ${targetLabel}` };
    case "drag": {
      const to = grounded.get("to");
      return {
        target: targetLabel,
        consequence: `把 ${targetLabel} 拖到 ${to ? groundLabel(to) : "目标位置"}`,
      };
    }
    case "scroll":
      return { target: targetLabel, consequence: `在 ${targetLabel} 滚动 ${command.dx},${command.dy}` };
    case "type":
      return {
        target: targetLabel,
        consequence: `向 ${targetLabel} ${command.mode === "append" ? "追加" : "替换"} ${Array.from(command.text).length} 个字符`,
      };
    case "press":
      return { target: targetLabel, consequence: `在 ${targetLabel} 按 ${command.keys.join("+")}` };
    case "select":
      return { target: targetLabel, consequence: `在 ${targetLabel} 选择 ${command.value}` };
    case "navigate":
      return { target: command.url, consequence: `打开 ${command.url}` };
    case "back":
      return { target: "当前标签", consequence: "浏览器后退" };
    case "forward":
      return { target: "当前标签", consequence: "浏览器前进" };
    case "switchTab":
      return { target: command.tab, consequence: "切换任务标签" };
    case "upload":
      return { target: targetLabel, consequence: `向 ${targetLabel} 上传 ${command.files.length} 个已选文件` };
    case "download":
      return { target: targetLabel, consequence: `从 ${targetLabel} 下载` };
    default:
      return { target: targetLabel, consequence: `执行 ${command.op}` };
  }
}

function valid(ctx: ScreenActionContext): boolean {
  try {
    return ctx.stillValid() === true;
  } catch {
    return false;
  }
}

function approvalBinding(
  command: ScreenCommand,
  context: ScreenActionContext,
  grounded: Map<string, GroundedScreenTarget>,
  focus: GroundedFocus | undefined,
  target: string,
  consequence: string,
): ScreenApprovalBinding {
  const focusToken = focus?.focusToken ?? hash({
    items: [...grounded.entries()].map(([key, value]) => [key, value.focusToken]),
    gen: context.registry?.gen ?? 0,
  });
  return {
    runId: context.runId,
    revision: context.revision,
    epoch: context.epoch,
    scopeId: context.scopeId,
    target,
    actionDigest: hash(command),
    consequence,
    focusToken,
  };
}

/**
 * 复核策略、无副作用定位与本机确认，返回尚未执行的单次动作。
 * 批准后再次定位并比较完整焦点令牌；目标移动/焦点变化立即失效。
 */
export async function prepareScreenAction(
  command: ScreenCommand,
  context: ScreenActionContext,
): Promise<PrepareScreenActionResult> {
  if (!valid(context)) return fail("STALE_RUN", "屏幕运行代号已失效");
  const action = actionKind(command);
  const initialGrounding = await groundTargets(command, context);
  if (!initialGrounding.ok) return initialGrounding;
  let focus: GroundedFocus | undefined;
  if (command.op === "press" || (command.op === "type" && !initialGrounding.grounded.get("target")?.editable)) {
    const probe = await groundFocus(context);
    if ("ok" in probe) return probe;
    focus = probe;
  }
  const sensitive = sensitiveStep(command, initialGrounding.grounded, focus);
  const policy = decidePolicy(command, context, action, sensitive);
  if (policy.verdict === "deny") return fail(policy.code, policy.reason);
  const target = initialGrounding.grounded.get("target");
  if (command.op === "type") {
    if (!target || !target.editable || target.readonly || target.disabled) {
      return fail("NOT_EDITABLE", "目标不可编辑或已被禁用");
    }
  }
  if (["click", "double", "right", "drag", "select", "upload", "download"].includes(command.op)) {
    for (const point of initialGrounding.grounded.values()) {
      if (point.disabled) return fail("TARGET_DISABLED", "目标已被禁用");
    }
  }
  if (!valid(context)) return fail("STALE_RUN", "定位后运行代号已失效");

  const described = consequenceOf(command, initialGrounding.grounded, focus);
  const binding = approvalBinding(
    command,
    context,
    initialGrounding.grounded,
    focus,
    described.target,
    described.consequence,
  );
  let approved: { requestId: string; binding: ScreenApprovalBinding } | undefined;
  if (policy.verdict === "confirm") {
    const ask = context.approval.request(binding);
    const decision = await ask.decision;
    if (decision !== "allowOnce") return fail("APPROVAL_DENIED", "本机没有批准该屏幕动作");
    if (!valid(context)) return fail("STALE_RUN", "批准后运行代号已失效");

    const again = await groundTargets(command, context);
    if (!again.ok) return fail(again.code, again.message);
    let focusAgain: GroundedFocus | undefined;
    if (command.op === "press" || (command.op === "type" && !again.grounded.get("target")?.editable)) {
      const probe = await groundFocus(context);
      if ("ok" in probe) return fail(probe.code, probe.message);
      focusAgain = probe;
    }
    if (
      !sameGrounding(initialGrounding.grounded, again.grounded) ||
      (focus?.focusToken ?? "") !== (focusAgain?.focusToken ?? "")
    ) {
      context.approval.invalidateRun(context.runId);
      return fail("TARGET_MOVED", "批准后目标或焦点发生变化");
    }
    const policyAgain = decidePolicy(command, context, action, sensitive);
    if (policyAgain.verdict !== "confirm") {
      context.approval.invalidateRun(context.runId);
      return fail("POLICY_CHANGED", "批准后策略发生变化");
    }
    approved = { requestId: ask.requestId, binding };
  }
  return {
    ok: true,
    action: {
      command,
      context,
      actionKind: action,
      grounded: initialGrounding.grounded,
      ...(focus ? { focus } : {}),
      focusToken: binding.focusToken,
      policyCode: policy.code,
      ...(approved
        ? {
            approval: {
              table: context.approval,
              requestId: approved.requestId,
              binding: approved.binding,
            },
          }
        : {}),
    },
  };
}

const spentActions = new WeakSet<PreparedScreenAction>();

function outcome(delivery: Delivery, code: string, evidence: string[]): Outcome {
  return { delivery, code, evidence };
}

async function callInput(
  prepared: PreparedScreenAction,
  input: ScreenInputPort,
): Promise<boolean> {
  const command = prepared.command;
  const point = (key: string): { x: number; y: number } => {
    const target = prepared.grounded.get(key);
    if (!target) throw new Error("GROUNDING_MISSING");
    return target.point;
  };
  switch (command.op) {
    case "move":
      return input.move(point("target"));
    case "hover":
      return input.move(point("target"));
    case "click":
      return input.click(point("target"), "left", 1);
    case "double":
      return input.click(point("target"), "left", 2);
    case "right":
      return input.click(point("target"), "right", 1);
    case "drag":
      return input.drag(point("from"), point("to"));
    case "scroll":
      return input.scroll(point("target"), command.dx, command.dy);
    case "type": {
      const target = point("target");
      if (input.focus) {
        const focused = await input.focus(target);
        if (!focused) return false;
      }
      if (!valid(prepared.context)) return false;
      return input.type(command.text, command.mode);
    }
    case "press": {
      if (prepared.grounded.has("target")) {
        if (!input.focus) return false;
        if (!(await input.focus(point("target")))) return false;
        if (!valid(prepared.context)) return false;
      }
      return input.press(command.keys);
    }
    case "select":
      return input.select(point("target"), command.value);
    case "navigate":
      return input.navigate ? input.navigate(command.url, "open") : false;
    case "back":
      return input.navigate ? input.navigate("", "back") : false;
    case "forward":
      return input.navigate ? input.navigate("", "forward") : false;
    case "switchTab":
      return input.switchTab ? input.switchTab(command.tab) : false;
    case "upload":
      return input.upload ? input.upload(point("target"), command.files) : false;
    case "download":
      return input.download ? input.download(point("target")) : false;
    default:
      return false;
  }
}

/**
 * 假/真输入适配器的统一入口：只有一次消费、批准、定位与运行代号全部满足才触达 input。
 * 返回 delivered_unverified；真正的成功仍必须由 A6 的新观察验证。
 */
export async function executePreparedScreenAction(
  prepared: PreparedScreenAction,
  input: ScreenInputPort,
): Promise<Outcome> {
  if (spentActions.has(prepared)) return outcome("not_sent", "ACTION_SPENT", []);
  if (!valid(prepared.context)) return outcome("not_sent", "STALE_RUN", []);
  if (prepared.approval && !prepared.approval.table.consume(
    prepared.approval.requestId,
    prepared.approval.binding,
  )) {
    return outcome("not_sent", "APPROVAL_NOT_CONSUMED", []);
  }
  spentActions.add(prepared);
  try {
    const delivered = await callInput(prepared, input);
    return delivered
      ? outcome("delivered_unverified", "DELIVERED_UNVERIFIED", [
          `policy:${prepared.policyCode}`,
          `input:${prepared.command.op}`,
        ])
      : outcome("not_sent", "INPUT_NOT_SENT", [`policy:${prepared.policyCode}`]);
  } catch {
    return outcome("partial_unknown", "INPUT_PARTIAL_UNKNOWN", [
      `policy:${prepared.policyCode}`,
      `input:${prepared.command.op}`,
    ]);
  }
}
