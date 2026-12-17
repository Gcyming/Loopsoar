/**
 * 桌面源代理：手机 WebView 不直接连 PC，改由本机宿主代发。
 *
 * 为什么必须这样：浏览器对「跨域 + 自定义头」一定先发 OPTIONS 预检，
 * 而预检按规范**不带凭证** → Cloudflare Access 直接 403 → 浏览器报 "Failed to fetch"。
 * 网关那层 CORS 再全也没用，请求根本没到它。
 *
 * 宿主是 Node，没有同源策略也没有预检，还能自由带 CF-Access-* 头。
 * WebView 只跟 127.0.0.1 同源通信，问题从根上消失，Access 可以继续开着。
 */
import type { ServerResponse } from "node:http";

export interface DesktopRouteDeps {
  pathname: string;
  method: string;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  res: ServerResponse;
  fetchImpl?: typeof fetch;
}

/**
 * 允许转发的路径白名单。
 * 不做「任意 URL 转发」：那等于给宿主开了一个 SSRF 入口，
 * 而这里只需要覆盖桌面源真正用到的那些接口。
 */
const ALLOWED_PATHS = [
  "/health",
  "/api/pair",
  "/api/sessions",
  "/api/timeline",
  "/api/view",
  "/api/chat",
  "/api/approvals",
  "/api/approvals/respond",
  "/api/asks",
  "/api/asks/respond",
  "/api/device/status",
  "/api/device/request",
  // 模型与工作区：手机端要选 PC 的模型、按 PC 的工作区分组。
  "/api/models",
  "/api/models/active",
  "/api/workspaces",
];

function allowed(target: string): boolean {
  return ALLOWED_PATHS.some((p) => target === p || target.startsWith(p + "?"));
}

export async function handleDesktopRoutes(deps: DesktopRouteDeps): Promise<boolean> {
  if (deps.pathname !== "/api/desktop/proxy") return false;
  const { method, readBody, sendJson, res } = deps;
  const run = deps.fetchImpl ?? fetch;
  if (method !== "POST") {
    sendJson(res, 405, { error: "方法不允许" });
    return true;
  }
  let body: Record<string, unknown>;
  try {
    body = await readBody();
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : "请求体不合法" });
    return true;
  }
  const base = typeof body.base === "string" ? body.base.replace(/\/+$/, "") : "";
  const path = typeof body.path === "string" ? body.path : "";
  if (!/^https?:\/\/[^/]+/.test(base)) {
    sendJson(res, 400, { error: "base 必须是 http(s) 地址" });
    return true;
  }
  if (!allowed(path)) {
    sendJson(res, 400, { error: "该路径不在桌面源允许列表内" });
    return true;
  }
  const headers: Record<string, string> = {};
  if (typeof body.cfId === "string" && body.cfId && typeof body.cfSecret === "string" && body.cfSecret) {
    headers["CF-Access-Client-Id"] = body.cfId;
    headers["CF-Access-Client-Secret"] = body.cfSecret;
  }
  if (typeof body.token === "string" && body.token) headers.Authorization = "Bearer " + body.token;
  // 不跟随重定向：Access 未放行时会 302 到登录页，跟随之后我们拿到的是一张 HTML，
  // 调用方再 JSON.parse 就会报 "Unexpected token '<'"，完全看不出真正原因。
  const init: RequestInit = { method: typeof body.method === "string" ? body.method : "GET", headers, redirect: "manual" };
  if (body.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body.body);
  }
  try {
    const upstream = await run(base + path, init);
    const text = await upstream.text();
    if (upstream.status >= 300 && upstream.status < 400) {
      // 被 Access（或其它网关）重定向：这几乎总是"没有 Service Token / 策略没放行"。
      sendJson(res, 200, {
        status: 403,
        body: JSON.stringify({
          error: "被 Cloudflare Access 拦截（HTTP " + upstream.status + "）：请在手机端填 Access Client ID / Secret，或确认 Access 策略已放行",
        }),
      });
      return true;
    }
    // 原样回传状态码与正文：调用方与直连时的解析逻辑完全一致。
    sendJson(res, 200, { status: upstream.status, body: text });
  } catch (err) {
    sendJson(res, 200, { status: 0, body: JSON.stringify({ error: "连不上电脑：" + (err instanceof Error ? err.message : String(err)) }) });
  }
  return true;
}
