import {
  decideBrowserAction,
  type BrowserActionKind,
  type BrowserPolicyConfig,
} from "loopsoar-core/browser";
import type { Permissions } from "loopsoar-core/permissions";
import {
  decideToolCall,
  type ToolPolicyDecision,
  type ToolPolicyInput,
} from "loopsoar-core/toolPolicy";

export type ScreenPolicyVerdict = "allow" | "confirm" | "deny";
export type ScreenControlState = "idle" | "agent" | "user" | "paused";

export interface ScreenPolicyInput {
  browserControl: boolean;
  permissions?: Pick<Permissions, "browser"> | null;
  permissionsHealthy: boolean;
  policyHealthy: boolean;
  grantsHealthy: boolean;
  policyConfig?: BrowserPolicyConfig | null;
  url: string | null;
  action: BrowserActionKind;
  control: ScreenControlState;
  sandbox?: ScreenPolicyVerdict;
  sensitive?: boolean;
}

export interface ScreenPolicyDecision {
  readonly verdict: ScreenPolicyVerdict;
  readonly code: string;
  readonly reason: string;
}

/**
 * 普通工具与屏幕分支共享的唯一 core 决策入口。
 * services 只负责补齐宿主已算好的沙箱结论，不能再写第二套权限优先级。
 */
export function evaluateSharedToolPolicy(input: ToolPolicyInput): ToolPolicyDecision {
  return decideToolCall(input);
}

/** 多道安全结论合并：拒绝压倒确认，确认压倒允许；空集合默认拒绝。 */
export function combineScreenVerdicts(
  verdicts: readonly ScreenPolicyVerdict[],
): ScreenPolicyVerdict {
  if (verdicts.length === 0 || verdicts.includes("deny")) return "deny";
  if (verdicts.includes("confirm")) return "confirm";
  return "allow";
}

function result(
  verdict: ScreenPolicyVerdict,
  code: string,
  reason: string,
): ScreenPolicyDecision {
  return { verdict, code, reason };
}

/**
 * 屏幕运行的动作策略。与普通工具策略共用 Permissions / BrowserPolicy，但屏幕 lease
 * 还要额外确认：真实 URL 存在、策略来源健康、站点授权账本可读、当前确实持有本地控制权。
 */
export function evaluateScreenPolicy(input: ScreenPolicyInput): ScreenPolicyDecision {
  if (!input.browserControl) {
    return result("deny", "BROWSER_CONTROL_OFF", "当前会话未开启浏览器控制");
  }
  if (!input.permissionsHealthy || !input.policyHealthy) {
    return result("deny", "POLICY_SOURCE_ERROR", "权限或页面策略来源不可用");
  }
  if (!input.grantsHealthy) {
    return result("deny", "GRANT_LEDGER_ERROR", "站点授权账本不可用");
  }
  if (!input.url) {
    return result("deny", "NO_ACTUAL_URL", "缺少实际页面 URL，不能凭模型声明放行");
  }
  if (input.control !== "agent") {
    return result("deny", "NO_LOCAL_CONTROL", "本机当前没有授予屏幕输入控制权");
  }
  if (!input.policyConfig) {
    return result("deny", "POLICY_SOURCE_ERROR", "页面策略未装配");
  }
  if (!input.permissions) {
    return result("deny", "PERMISSION_DENIED", "权限策略未装配");
  }

  const verdicts: ScreenPolicyDecision[] = [];
  const permission = input.permissions.browser;
  if (permission === "deny") {
    verdicts.push(result("deny", "PERMISSION_DENIED", "权限设置拒绝浏览器操作"));
  } else if (permission === "confirm") {
    verdicts.push(result("confirm", "PERMISSION_CONFIRM", "权限设置要求浏览器操作确认"));
  }

  const sandbox = input.sandbox ?? "allow";
  if (sandbox === "deny") {
    verdicts.push(result("deny", "SANDBOX_DENIED", "沙箱禁止该浏览器动作"));
  } else if (sandbox === "confirm") {
    verdicts.push(result("confirm", "SANDBOX_CONFIRM", "沙箱要求确认该浏览器动作"));
  }

  const browserDecision = decideBrowserAction(input.url, input.action, {
    ...input.policyConfig,
    // 屏幕操作始终保留逐次确认语义，不能被普通浏览器配置的调试开关绕过。
    sensitiveConfirm: true,
  });
  verdicts.push(result(browserDecision.verdict, browserDecision.code, browserDecision.reason));

  if (
    input.sensitive === true ||
    input.action === "payment" ||
    input.action === "upload" ||
    input.action === "clipboard"
  ) {
    verdicts.push(result("confirm", "SENSITIVE_ACTION", "敏感动作必须由本机逐次确认"));
  }

  for (const item of verdicts) {
    if (item.verdict === "deny") return item;
  }
  for (const item of verdicts) {
    if (item.verdict === "confirm") return item;
  }
  return result("allow", "OK", "屏幕动作策略允许");
}
