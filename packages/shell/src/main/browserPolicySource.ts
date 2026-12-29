/**
 * 浏览器策略来源（壳层适配）：把「设置 · 权限」的 browser 档解释成 core 的 origin 授权表。
 *
 * 为什么这么映射（而不是另起一套开关）：
 *   · browser=allow  —— 会话级「浏览器控制」开关已经是一次显式授权，站点级再拦一层等于重复授权，
 *                       长任务（打开 20 个页面点 200 次）会寸步难行。此时 defaultActions=全部，
 *                       只保留**硬边界**（内部页 / 私网 / 回环）——那些是任何授权都不可越过的。
 *   · browser=confirm —— 每个站点默认只读，写动作交给已有的确认链（PermRequestBus / confirmSensitive），
 *                       策略层不重复弹窗，也不假装已授权。
 *   · browser=deny   —— 一条都不给（defaultActions=[]），与「工具面不可见」互为双保险。
 *
 * sensitiveConfirm 恒为 false：支付/上传/剪贴板的逐次确认已由 `sensitiveSteps` 与 `confirmSensitive`
 * 钩子承担（那里能拿到元素真实文案）。若这里再判一次 confirm，会变成"没人应答就拒绝"的假确认。
 */
import { agentLoopbackAllowed } from "./browserRequestGuard.js";
import type { BrowserActionKind, BrowserPolicyConfig, SiteGrant } from "loopsoar-core/browser";
import type { Permissions } from "loopsoar-core/permissions";
import type { BrowserPolicySource } from "./browserTools/policyGate.js";
import type { ScreenActionPolicyContext } from "./screen/browserGate.js";

/** browser 档允许的动作全集（allow 档下等价于"当前行为"）。 */
const ALL_ACTIONS: readonly BrowserActionKind[] = [
  "navigate",
  "read",
  "type",
  "click",
  "upload",
  "download",
  "clipboard",
  "payment",
];

export function createBrowserPolicySource(opts: {
  /** 现取权限（设置保存后立即生效）。 */
  permissions: () => Pick<Permissions, "browser">;
  /**
   * 站点级授权账本（用户逐站点点过的"这一次允许"）。
   *
   * 语义：有该站点的记录时**以记录为准**（可能比 defaultActions 更窄）。
   * 这正是"只准读这个站"能成立的原因：allow 档默认全放开，但用户可以给单个站点缩权。
   * deny 档忽略账本——总开关关掉时，任何站点授权都不该生效（否则等于绕过用户关掉的开关）。
   */
  grants?: () => readonly SiteGrant[];
}): BrowserPolicySource {
  return () => {
    let mode: "allow" | "confirm" | "deny" = "allow";
    try {
      mode = opts.permissions().browser;
    } catch {
      // 读不到权限时按最严格处理（fail-closed）。
      mode = "deny";
    }
    const base: BrowserPolicyConfig = {
      allowLoopback: agentLoopbackAllowed(),
      sensitiveConfirm: false,
      blockedHosts: [],
      grants: [],
    };
    // deny 时连账本一起忽略：总开关关掉后，历史授权不能继续生效。
    if (mode === "deny") return { ...base, defaultActions: [] };
    const siteGrants = (() => {
      try {
        return opts.grants?.() ?? [];
      } catch {
        // 读不到账本时按"没有站点授权"处理（回到 defaultActions），不让异常冒到策略层。
        return [];
      }
    })();
    if (mode === "confirm") return { ...base, defaultActions: ["read"], grants: siteGrants };
    return { ...base, defaultActions: ALL_ACTIONS, grants: siteGrants };
  };
}

/**
 * 屏幕分支的策略快照：分别记录权限策略与账本是否可读，任何异常都交给上层 fail-closed，
 * 而不是沿用普通工具“未配策略=不介入”的旧行为。
 */
export function screenBrowserPolicyContext(opts: {
  browserControl: boolean;
  permissions: () => Permissions;
  grants?: () => readonly SiteGrant[];
}): ScreenActionPolicyContext {
  let permission: Pick<Permissions, "browser"> | null = null;
  let permissionsHealthy = true;
  try {
    const current = opts.permissions();
    permission = { browser: current.browser };
  } catch {
    permissionsHealthy = false;
  }
  let grantsHealthy = true;
  try {
    opts.grants?.();
  } catch {
    grantsHealthy = false;
  }
  let policyConfig: BrowserPolicyConfig | null = null;
  let policyHealthy = true;
  try {
    policyConfig = createBrowserPolicySource({
      permissions: opts.permissions,
      ...(opts.grants ? { grants: opts.grants } : {}),
    })({ sessionId: "", tabId: null, url: null, tool: "" });
    if (!policyConfig) policyHealthy = false;
  } catch {
    policyHealthy = false;
  }
  return {
    browserControl: opts.browserControl,
    permissions: permission,
    permissionsHealthy,
    policyHealthy,
    grantsHealthy,
    policyConfig,
    control: "idle",
  };
}
