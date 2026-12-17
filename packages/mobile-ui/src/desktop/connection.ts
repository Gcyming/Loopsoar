/**
 * 桌面源（Loopsoar gateway）连接：配置存储 + 最小读取适配。
 *
 * 为什么要单独一层"适配"而不是让 UI 直接吃网关的 JSON：
 * 手机端已有的视图层认的是**本机宿主**的形状（sessionId/turn/messageCount…），
 * 网关给的是它自己的形状（id/turns + sessions 包一层）。两者都是对的，
 * 但它们各自服务不同的消费者。把差异压在这一层，UI 与两个宿主都不用改。
 *
 * 第一阶段的边界（刻意画死）：
 *   · 只读：会话列表；
 *   · 其余能力（发消息、投影、终端）一律显式报"桌面源暂不支持"，
 *     **不做假成功**——空列表让用户以为电脑上没有会话，比报错糟得多。
 */
import { ApiError } from "../api/http.js";
import { createBrowserTokenStore } from "../state/pairing.js";

/**
 * 宿主自己的令牌（不是桌面源那个配对令牌）。
 *
 * 代理接口挂在宿主的受保护路由下：不带它主机就回 401——
 * 这也正是"HTTP 401"那条报错的来源。两个令牌不能混：
 *   · 宿主令牌 —— 证明"我是这台手机上的这个应用"；
 *   · 桌面令牌 —— 证明"我配对过那台 PC"。
 */
function hostToken(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return createBrowserTokenStore(localStorage).get();
  } catch {
    return null;
  }
}

/** 一条已保存的桌面连接。令牌与 Access 凭证都在本机（手机）里，不上传任何服务器。 */
export interface DesktopConnection {
  id: string;
  /** 展示名（"我的电脑"）。 */
  name: string;
  /** 网关地址，例如 https://gateway.loopsoar.com */
  url: string;
  /** Cloudflare Access Service Token（可选；只在套了 Access 时需要）。 */
  cfId?: string;
  cfSecret?: string;
  /** 配对换来的长期令牌。 */
  token?: string;
  /** 最近一次连通时间与读到的档位（仅用于展示）。 */
  lastSeenAt?: number;
  mode?: string;
}

const STORAGE_KEY = "loopsoar.desktop.connections";

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadConnections(): DesktopConnection[] {
  const box = storage();
  if (!box) return [];
  try {
    const raw = JSON.parse(box.getItem(STORAGE_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is DesktopConnection => typeof item === "object" && item !== null && typeof (item as DesktopConnection).url === "string")
      .map((item) => ({ ...item }));
  } catch {
    // 配置损坏不阻断使用：当作没有连接（用户可以重新添加）。
    return [];
  }
}

export function saveConnections(list: DesktopConnection[]): void {
  const box = storage();
  if (!box) return;
  try {
    box.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // 存储满/被禁用：连接仍然在当前会话内可用，下次打开需重配。
  }
}

export function newConnectionId(): string {
  return "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function upsertConnection(list: DesktopConnection[], next: DesktopConnection): DesktopConnection[] {
  const index = list.findIndex((item) => item.id === next.id);
  const out = index >= 0 ? list.map((item, i) => (i === index ? next : item)) : [...list, next];
  saveConnections(out);
  return out;
}

export function removeConnection(list: DesktopConnection[], id: string): DesktopConnection[] {
  const out = list.filter((item) => item.id !== id);
  saveConnections(out);
  return out;
}

function gatewayHeaders(conn: DesktopConnection, withToken: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  // 只有"两个都有"才带：Access 对残缺凭证回 401，会把问题伪装成"令牌错了"。
  if (conn.cfId && conn.cfSecret) {
    headers["CF-Access-Client-Id"] = conn.cfId;
    headers["CF-Access-Client-Secret"] = conn.cfSecret;
  }
  if (withToken && conn.token) headers.Authorization = "Bearer " + conn.token;
  return headers;
}

function baseUrl(conn: DesktopConnection): string {
  return conn.url.replace(/\/+$/, "");
}

/**
 * 统一的网关请求入口：拼地址、带两个头（Access + Bearer）、把文本交回调用方。
 * 各 API 模块共用它，避免每个文件都重复一遍"哪个头该带"的判断。
 */
/**
 * 是否经由本机宿主转发。
 *
 * 应用里（WebView，origin 是 127.0.0.1:8787）必须走代理：浏览器对「跨域 + 自定义头」会先发
 * OPTIONS 预检，而预检不带凭证 → Cloudflare Access 直接 403 → fetch 抛 "Failed to fetch"。
 * 宿主是 Node，没有同源策略，还能自由带 CF-Access-* 头。
 * 测试环境（无 location）保持直连，便于用假 fetch 断言请求形状。
 */
function viaHostProxy(): boolean {
  try {
    return typeof location !== "undefined" && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(location.origin);
  } catch {
    return false;
  }
}

export async function gatewayRequest(
  conn: DesktopConnection,
  path: string,
  init: { method?: string; body?: unknown; withToken?: boolean } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; ok: boolean; text: string }> {
  if (viaHostProxy()) {
    const res = await fetchImpl("/api/desktop/proxy", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        base: baseUrl(conn),
        path,
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        ...(init.body !== undefined ? { body: init.body } : {}),
        ...(conn.cfId && conn.cfSecret ? { cfId: conn.cfId, cfSecret: conn.cfSecret } : {}),
        ...(init.withToken !== false && conn.token ? { token: conn.token } : {}),
      }),
    });
    const envelope = (await res.json()) as { status?: number; body?: string };
    const status = typeof envelope.status === "number" ? envelope.status : 0;
    return { status, ok: status >= 200 && status < 300, text: typeof envelope.body === "string" ? envelope.body : "" };
  }
  const headers: Record<string, string> = gatewayHeaders(conn, init.withToken !== false);
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetchImpl(baseUrl(conn) + path, {
    method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  return { status: res.status, ok: res.ok, text: await res.text() };
}

/** 把非 2xx 变成带可读原因的 ApiError（四种成因各自有话）。 */
export function throwGatewayError(status: number, text: string): never {
  let message = "HTTP " + status;
  try {
    const parsed = JSON.parse(text) as { error?: string };
    if (typeof parsed.error === "string") message = parsed.error;
  } catch {
    // 保留状态码文案
  }
  if (status === 401) throw new ApiError("配对已失效，请重新配对", 401, "unauthorized");
  if (status === 403) throw new ApiError(message, 403, "mode_denied");
  if (status === 0) {
    throw new ApiError("没拿到电脑的有效响应" + (text ? "：" + text.slice(0, 160) : "（响应为空）"), 0, "no_response");
  }
  throw new ApiError(message, status);
}

/** 最小响应形状：状态码 + 正文，够各 API 模块自己解析。 */
export interface RemoteResponse {
  status: number;
  ok: boolean;
  text(): Promise<string>;
}

/**
 * **所有**桌面源请求的唯一出口。
 *
 * 之前只把 `gatewayRequest` 改成走代理，health/pair/sessions 仍是直连——
 * 结果手机上真正被拦的正是那三条（浏览器预检被 Access 403）。
 * 「只有一个出口」不是洁癖：多一个出口就多一条逃过代理的路。
 */
export async function remoteFetch(
  conn: DesktopConnection,
  path: string,
  init: { method?: string; body?: unknown; withToken?: boolean } = {},
  fetchImpl: typeof fetch = fetch,
): Promise<RemoteResponse> {
  if (!viaHostProxy()) {
    const direct = await fetchImpl(baseUrl(conn) + path, {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers: {
        ...gatewayHeaders(conn, init.withToken !== false),
        ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    return { status: direct.status, ok: direct.ok, text: () => direct.text() };
  }
  const host = hostToken();
  const res = await fetchImpl("/api/desktop/proxy", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(host ? { authorization: "Bearer " + host } : {}),
    },
    body: JSON.stringify({
      base: baseUrl(conn),
      path,
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      ...(init.body !== undefined ? { body: init.body } : {}),
      ...(conn.cfId && conn.cfSecret ? { cfId: conn.cfId, cfSecret: conn.cfSecret } : {}),
      ...(init.withToken !== false && conn.token ? { token: conn.token } : {}),
    }),
  });
  const raw = await res.text();
  let envelope: { status?: unknown; body?: unknown } | null = null;
  try {
    envelope = JSON.parse(raw) as { status?: unknown; body?: unknown };
  } catch {
    envelope = null;
  }
  if (!envelope || typeof envelope.status !== "number") {
    // 宿主没给我约定的信封 = 它没有 /api/desktop/proxy（旧版运行时）。
    // 直接说人话，别再让用户看到 "HTTP 0" 这种无从下手的数字。
    const detail = JSON.stringify({
      error: "手机宿主缺少桌面代理（HTTP " + res.status + "）：请安装最新 APK（versionCode ≥ 45）",
      raw: raw.slice(0, 160),
    });
    return { status: 0, ok: false, text: () => Promise.resolve(detail) };
  }
  const status = envelope.status;
  const text = typeof envelope.body === "string" ? envelope.body : "";
  return { status, ok: status >= 200 && status < 300, text: () => Promise.resolve(text) };
}

/** 正文是 HTML 时统一翻译：几乎总是被 Cloudflare Access 拦到了登录页。 */
export function looksLikeHtml(text: string): boolean {
  return text.trimStart().startsWith("<");
}

export const ACCESS_BLOCKED_MESSAGE =
  "电脑返回的是网页而不是数据：被 Cloudflare Access 拦截了。请填写 Access Client ID / Secret，或在 Cloudflare 上确认 Access 策略放行了这台设备";

export type GatewayProbe =
  | { ok: true; mode: string; host: string; pairingOpen: boolean; locked: boolean }
  | { ok: false; error: string };

/** 连通性探测（/health 是公开路由，不需要令牌）。 */
export async function probeGateway(conn: DesktopConnection, fetchImpl: typeof fetch = fetch): Promise<GatewayProbe> {
  try {
    const res = await remoteFetch(conn, "/health", { withToken: false }, fetchImpl);
    if (res.status === 401 || res.status === 403) {
      const missing = !conn.cfId || !conn.cfSecret;
      return {
        ok: false,
        error: missing
          ? "这台电脑在 Cloudflare Access 后面：必须填 Access Client ID / Secret（Cloudflare → Access → Service Credentials 里创建）"
          : "Access 拒绝（Service Token 不对或策略没放行）",
      };
    }
    if (!res.ok) return { ok: false, error: "HTTP " + res.status };
    const body = JSON.parse(await res.text()) as Record<string, unknown>;
    return {
      ok: true,
      mode: typeof body.mode === "string" ? body.mode : "?",
      host: typeof body.host === "string" ? body.host : "",
      pairingOpen: body.pairingOpen === true,
      locked: body.locked === true,
    };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 用六位配对码换令牌（码在电脑的设置页生成，5 分钟、单次）。 */
export async function pairDesktop(
  conn: DesktopConnection,
  code: string,
  label: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; token: string } | { ok: false; error: string }> {
  try {
    const res = await remoteFetch(conn, "/api/pair", { method: "POST", body: { code, label }, withToken: false }, fetchImpl);
    const text = await res.text();
    if (looksLikeHtml(text)) return { ok: false, error: ACCESS_BLOCKED_MESSAGE };
    if (!res.ok) {
      let message = "HTTP " + res.status;
      try {
        const parsed = JSON.parse(text) as { error?: string };
        if (typeof parsed.error === "string") message = parsed.error;
      } catch {
        // 保留状态码文案
      }
      return { ok: false, error: message };
    }
    const body = JSON.parse(text) as { token?: string };
    if (typeof body.token !== "string" || body.token.length === 0) return { ok: false, error: "电脑没有返回令牌" };
    return { ok: true, token: body.token };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 本机宿主的会话形状（视图层认这个）。 */
export interface DesktopSessionRow {
  sessionId: string;
  turn: number;
  status: string;
  lastSeq: number;
  title: string;
  updatedAt: number;
  messageCount: number;
}

/** 把网关的行映射成宿主形状；字段缺失给安全默认，绝不留 undefined 进去。 */
export function adaptSessionRow(raw: unknown): DesktopSessionRow | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.id !== "string") return null;
  const turns = typeof row.turns === "number" ? row.turns : 0;
  return {
    sessionId: row.id,
    turn: turns,
    status: typeof row.status === "string" ? row.status : "idle",
    lastSeq: 0,
    title: typeof row.title === "string" ? row.title : row.id,
    updatedAt: typeof row.updatedAt === "number" ? row.updatedAt : 0,
    messageCount: turns,
  };
}

export interface DesktopSessionsApi {
  list(): Promise<DesktopSessionRow[]>;
}

/**
 * 桌面源的会话列表。
 * 失败一律抛 ApiError 并把可读原因带上——列表出错时界面必须说清是"连不上/没配对/被 Access 拦"，
 * 而不是静默显示空。
 */
export function createDesktopSessionsApi(conn: DesktopConnection, fetchImpl: typeof fetch = fetch): DesktopSessionsApi {
  return {
    async list() {
      if (!conn.token) throw new ApiError("这台电脑还没配对：点「配对」输入六位码", 401, "unpaired");
      let res: RemoteResponse;
      try {
        res = await remoteFetch(conn, "/api/sessions", {}, fetchImpl);
      } catch (err) {
        throw new ApiError("连不上电脑：" + (err instanceof Error ? err.message : String(err)), 0, "network");
      }
      const text = await res.text();
      if (looksLikeHtml(text)) throw new ApiError(ACCESS_BLOCKED_MESSAGE, 403, "access_blocked");
      if (res.status === 401) throw new ApiError("配对已失效，请重新配对", 401, "unauthorized");
      if (res.status === 403) throw new ApiError("电脑当前档位不允许读取", 403, "mode_denied");
      if (!res.ok) throw new ApiError("电脑返回 HTTP " + res.status, res.status);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new ApiError("电脑返回的不是 JSON（检查 URL 是否指向 gateway）", 0, "bad_shape");
      }
      const rows = (parsed as { sessions?: unknown }).sessions;
      if (!Array.isArray(rows)) throw new ApiError("电脑返回的会话列表形状不对", 0, "bad_shape");
      return rows.map(adaptSessionRow).filter((row): row is DesktopSessionRow => row !== null);
    },
  };
}
