/**
 * 浏览器权限与 origin 作用域策略（内核层，纯逻辑，零 IO / 零 Electron）。
 *
 * 现状缺口（为什么必须搬到内核）：
 *   现在浏览器边界散在三处：`permissions.ts` 的 browser 档（全局 allow/confirm/deny）、
 *   `browserRequestGuard.ts` 的 SSRF/私网拦截（壳层）、`sensitiveSteps.ts` 的敏感动作名单。
 *   三者口径不同，且都是「进程级/会话级」，无法回答用户真正关心的问题：
 *     「这个 Agent 凭什么能在我已登录的 bank.com 上点『确认转账』？」
 *
 * 这里的模型（对标 Comet 的三层 URL 边界 + 站点级 capability）：
 *   1. 边界层：协议白名单 → 内部页 → 私网/回环 → 站点黑名单（硬拒，任何授权都不可越过）；
 *   2. 授权层：按 **origin** 授予动作类别（navigate/read/type/upload/payment…），
 *      而不是一次 `browser: allow` 放开全部站点；
 *   3. 确认层：敏感动作（登录/支付/不可撤销）逐次确认，即便站点已授权（fail-closed）。
 *
 * 纯函数：给定 (url, 动作类别, 策略) 返回 allow / confirm / deny + 可读原因 + 错误码，
 * 壳层只负责执行与弹窗，判定口径唯一。
 */

/** Agent 对页面的动作类别（比工具名稳定：新增工具只需归类，不改策略模型）。 */
export type BrowserActionKind =
  | "navigate"
  | "read"
  | "type"
  | "click"
  | "upload"
  | "download"
  | "clipboard"
  | "payment";

/** 策略判定结果。confirm = 必须由人点一次（不缓存为长期授权）。 */
export type BrowserPolicyVerdict = "allow" | "confirm" | "deny";

/** 判定错误码（模型据此决策，而不是读一段散文）。 */
export type BrowserPolicyCode =
  | "OK"
  | "BAD_PROTOCOL"
  | "INTERNAL_PAGE"
  | "PRIVATE_NETWORK"
  | "LOOPBACK_AGENT"
  | "SITE_BLOCKED"
  | "SITE_NOT_GRANTED"
  | "ACTION_NOT_GRANTED"
  | "SENSITIVE_ACTION";

export interface BrowserPolicyDecision {
  verdict: BrowserPolicyVerdict;
  code: BrowserPolicyCode;
  /** 人读原因（可直接进工具结果/界面）。 */
  reason: string;
  /** 判定用的 origin（解析失败为 null）。 */
  origin: string | null;
}

/** 站点授权：origin → 允许的动作集合（缺省 = 只读）。 */
export interface SiteGrant {
  /** 精确 origin，如 `https://example.com`（含端口；不含路径）。 */
  origin: string;
  actions: readonly BrowserActionKind[];
  /** 谁授予的：用户在界面上点的 / 会话默认 / 配置文件。 */
  grantedBy?: "user" | "session" | "config";
  /** 过期时间（ms）；缺省不过期。过期后按未授权处理。 */
  expiresAt?: number;
}

export interface BrowserPolicyConfig {
  /** 站点级授权表（顺序无关；同一 origin 多次出现时取并集）。 */
  grants?: readonly SiteGrant[];
  /** 用户/产品黑名单（主机名，支持 `.example.com` 后缀形式）。 */
  blockedHosts?: readonly string[];
  /**
   * Agent 标签是否允许回环/私网。
   * 默认 false：Agent 若能顶层导航到 127.0.0.1:11434，就能用 browser_snapshot 绕过 web_fetch 的 SSRF 钉扎。
   */
  allowLoopback?: boolean;
  /** 未在授权表里的 origin 的默认动作集合（缺省 = 只读：能看不能动）。 */
  defaultActions?: readonly BrowserActionKind[];
  /** 敏感动作是否强制确认（默认 true；关掉只用于调试）。 */
  sensitiveConfirm?: boolean;
  /** 注入时钟（测试/过期判定）。 */
  now?: () => number;
}

const BROWSER_SAFE_PROTOCOLS = new Set(["http:", "https:"]);

/** 内部页协议前缀：这些地址连「读」都不该给 Agent（浏览器自身 UI/设置/密码库）。 */
const INTERNAL_SCHEMES = [
  "chrome:",
  "chrome-extension:",
  "devtools:",
  "edge:",
  "about:",
  "file:",
  "view-source:",
  "javascript:",
  "data:",
  "blob:",
  "loopsoar:",
];

/** 敏感动作：即便站点已授权，也必须逐次由人确认（不可撤销/涉及凭据与资金）。 */
const SENSITIVE_ACTIONS = new Set<BrowserActionKind>(["payment", "upload", "clipboard"]);

const DEFAULT_ACTIONS: readonly BrowserActionKind[] = ["read"];

function allow(origin: string | null, code: BrowserPolicyCode = "OK", reason = "允许"): BrowserPolicyDecision {
  return { verdict: "allow", code, reason, origin };
}

function deny(origin: string | null, code: BrowserPolicyCode, reason: string): BrowserPolicyDecision {
  return { verdict: "deny", code, reason, origin };
}

function confirm(origin: string | null, code: BrowserPolicyCode, reason: string): BrowserPolicyDecision {
  return { verdict: "confirm", code, reason, origin };
}

/** 解析 origin（失败 null）。只接受 http/https；其它协议由协议层判死。 */
export function originOf(rawUrl: string): string | null {
  try {
    const url = new URL(String(rawUrl ?? "").trim());
    if (!BROWSER_SAFE_PROTOCOLS.has(url.protocol)) return null;
    if (!url.hostname) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** 主机名是否命中黑名单条目（精确或 `.后缀` 形式；大小写不敏感、带点边界）。 */
export function hostBlocked(hostname: string, blockedHosts: readonly string[]): string | null {
  const host = String(hostname ?? "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return null;
  for (const raw of blockedHosts) {
    const entry = String(raw ?? "").trim().toLowerCase();
    if (!entry) continue;
    if (entry.startsWith(".") || entry.startsWith("*.")) {
      const suffix = entry.replace(/^\*\./, ".").replace(/^\./, "");
      if (host === suffix || host.endsWith(`.${suffix}`)) return entry;
      continue;
    }
    if (host === entry || host.endsWith(`.${entry}`)) return entry;
  }
  return null;
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0";
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (/^10\./.test(host)) return true;
  if (/^192\.168\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^169\.254\./.test(host)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d)\./.test(host)) return true;
  return false;
}

function grantedActions(origin: string, grants: readonly SiteGrant[], now: number, fallback: readonly BrowserActionKind[]): Set<BrowserActionKind> {
  const out = new Set<BrowserActionKind>();
  let matched = false;
  for (const grant of grants) {
    if (!grant || grant.origin !== origin) continue;
    if (typeof grant.expiresAt === "number" && now >= grant.expiresAt) continue;
    matched = true;
    for (const action of grant.actions ?? []) out.add(action);
  }
  if (!matched) for (const action of fallback) out.add(action);
  return out;
}

/**
 * 判定一次 Agent 浏览器动作。
 *
 * 顺序即优先级（前面的拒绝不可被后面的授权覆盖）：
 *   ① 协议/解析 → ② 内部页 → ③ 回环（Agent 标签默认拒） → ④ 私网 → ⑤ 站点黑名单
 *   → ⑥ 站点未授权 → ⑦ 动作未授权 → ⑧ 敏感动作逐次确认。
 */
export function decideBrowserAction(
  rawUrl: string,
  action: BrowserActionKind,
  config: BrowserPolicyConfig = {},
): BrowserPolicyDecision {
  const now = config.now?.() ?? Date.now();
  const grants = config.grants ?? [];
  const fallback = config.defaultActions ?? DEFAULT_ACTIONS;

  let url: URL;
  try {
    url = new URL(String(rawUrl ?? "").trim());
  } catch {
    return deny(null, "BAD_PROTOCOL", `无法解析的地址：${String(rawUrl ?? "")}`);
  }
  const scheme = url.protocol.toLowerCase();
  if (INTERNAL_SCHEMES.some((prefix) => scheme === prefix)) {
    return deny(null, "INTERNAL_PAGE", `浏览器内部页/本地资源不允许 Agent 访问（${scheme}）`);
  }
  if (!BROWSER_SAFE_PROTOCOLS.has(scheme)) {
    return deny(null, "BAD_PROTOCOL", `仅允许 http/https（拒绝 ${scheme}）`);
  }
  const origin = url.origin;
  const host = url.hostname;

  if (isLoopbackHost(host) && config.allowLoopback !== true) {
    return deny(origin, "LOOPBACK_AGENT", "Agent 不允许访问本机/回环地址（可能被用来读取本机服务）");
  }
  if (isPrivateHost(host) && config.allowLoopback !== true) {
    return deny(origin, "PRIVATE_NETWORK", "Agent 不允许访问私网地址（内网服务可能无鉴权）");
  }
  const blocked = hostBlocked(host, config.blockedHosts ?? []);
  if (blocked) {
    return deny(origin, "SITE_BLOCKED", `站点在黑名单内（${blocked}）`);
  }

  const granted = grantedActions(origin, grants, now, fallback);
  if (granted.size === 0) {
    return deny(origin, "SITE_NOT_GRANTED", `该站点未授权给 Agent（${origin}）`);
  }

  const sensitive = SENSITIVE_ACTIONS.has(action);
  if (sensitive) {
    if (config.sensitiveConfirm === false) return allow(origin, "SENSITIVE_ACTION", "敏感动作已放行（调试）");
    // 敏感动作即使已授权也必须逐次确认：这是「不可撤销」的最后一层。
    const why =
      action === "payment"
        ? "支付/转账类动作必须每次由你确认"
        : action === "upload"
          ? "上传文件会离开本机，必须每次由你确认"
          : "读取剪贴板可能包含凭据，必须每次由你确认";
    return confirm(origin, "SENSITIVE_ACTION", why);
  }

  if (!granted.has(action)) {
    const needsWrite = action === "type" || action === "click" || action === "download";
    return deny(
      origin,
      "ACTION_NOT_GRANTED",
      needsWrite
        ? `该站点只授予了「${[...granted].join("/")}」，不允许 ${action}（${origin}）`
        : `该站点不允许 ${action}（${origin}）`,
    );
  }
  return allow(origin);
}

/** 工具名 → 动作类别（壳层注册工具时用它归类，避免每个工具各写一套判定）。 */
export const BROWSER_TOOL_ACTIONS: Readonly<Record<string, BrowserActionKind>> = {
  browser_snapshot: "read",
  browser_screenshot: "read",
  browser_tabs: "read",
  browser_wait: "read",
  browser_diagnostics: "read",
  browser_downloads: "download",
  browser_cookies: "clipboard",
  browser_navigate: "navigate",
  browser_back: "navigate",
  browser_forward: "navigate",
  browser_reload: "navigate",
  browser_click: "click",
  browser_type: "type",
  browser_press_key: "type",
  browser_select: "click",
  browser_hover: "read",
  browser_scroll: "read",
  browser_drag: "click",
  browser_dismiss_popup: "click",
  browser_upload: "upload",
};

export function actionForTool(toolName: string): BrowserActionKind {
  return BROWSER_TOOL_ACTIONS[toolName] ?? "click";
}

/** 默认站点授权（新会话）：只读放开，其余需用户显式授予——fail-closed 的最小可用起点。 */
export function defaultSiteGrant(origin: string, grantedBy: SiteGrant["grantedBy"] = "session"): SiteGrant {
  return { origin, actions: ["read"], ...(grantedBy ? { grantedBy } : {}) };
}

/** 给已有授权加上动作（返回新对象，不原地改调用方数据）。 */
export function withActions(grant: SiteGrant, actions: readonly BrowserActionKind[]): SiteGrant {
  const merged = new Set<BrowserActionKind>([...(grant.actions ?? []), ...actions]);
  return { ...grant, actions: [...merged] };
}
