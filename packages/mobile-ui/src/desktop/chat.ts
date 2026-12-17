/**
 * 桌面源的对话：发消息 + 轮询投影。
 *
 * 为什么是轮询而不是 WebSocket：网关在 Cloudflare Access 后面，而**浏览器无法给 WS 握手加自定义头**
 * （Access 要的是 CF-Access-Client-Id/Secret）。fetch 能带头，所以走 HTTPS 轮询——多几毫秒延迟，
 * 但这条路在 Access 后面真的通。等以后有了 Access 的 cookie 会话或同源部署，再换 WS。
 *
 * 语义对齐 gateway：POST /api/chat 只回 turnId（不阻塞），随后 GET /api/view 拿投影。
 * 所以这里给出 sendMessage / viewSession / waitForIdle 三个原语，由 UI 决定怎么展示。
 */
import { ApiError } from "../api/http.js";
import { remoteFetch, type DesktopConnection, type RemoteResponse } from "./connection.js";

function baseUrl(conn: DesktopConnection): string {
  return conn.url.replace(/\/+$/, "");
}

function headers(conn: DesktopConnection): Record<string, string> {
  const out: Record<string, string> = { "content-type": "application/json" };
  if (conn.cfId && conn.cfSecret) {
    out["CF-Access-Client-Id"] = conn.cfId;
    out["CF-Access-Client-Secret"] = conn.cfSecret;
  }
  if (conn.token) out.Authorization = "Bearer " + conn.token;
  return out;
}

/** 网关的会话投影（只读面）。 */
export interface DesktopView {
  sessionId: string;
  status: string;
  finalText: string;
  tools: { name: string; status: string; at: number }[];
  lastSeq: number;
  updatedAt: number;
}

async function readError(res: { status: number }, text: string): Promise<never> {
  let message = "HTTP " + res.status;
  try {
    const parsed = JSON.parse(text) as { error?: string };
    if (typeof parsed.error === "string") message = parsed.error;
  } catch {
    // 保留状态码文案
  }
  if (res.status === 401) throw new ApiError("配对已失效，请重新配对", 401, "unauthorized");
  if (res.status === 403) throw new ApiError(message, 403, "mode_denied");
  // status 0 = 没拿到有效响应（代理信封不对 / 上游网络失败）。把原始正文带上，
  // 否则界面上只剩一个 HTTP 0，谁都无从下手。
  if (res.status === 0) {
    throw new ApiError("没拿到电脑的有效响应" + (text ? "：" + text.slice(0, 160) : "（响应为空）"), 0, "no_response");
  }
  throw new ApiError(message, res.status);
}

export interface SendResult {
  turnId: string;
}

export async function sendMessage(
  conn: DesktopConnection,
  sessionId: string,
  text: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SendResult> {
  if (!conn.token) throw new ApiError("这台电脑还没配对", 401, "unpaired");
  let res: RemoteResponse;
  try {
    res = await remoteFetch(conn, "/api/chat", { method: "POST", body: { sessionId, text } }, fetchImpl);
  } catch (err) {
    throw new ApiError("连不上电脑：" + (err instanceof Error ? err.message : String(err)), 0, "network");
  }
  const body = await res.text();
  if (!res.ok) await readError(res, body);
  const parsed = JSON.parse(body) as { turnId?: string };
  if (typeof parsed.turnId !== "string") throw new ApiError("电脑没有返回 turnId", 0, "bad_shape");
  return { turnId: parsed.turnId };
}

export async function viewSession(
  conn: DesktopConnection,
  sessionId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DesktopView | null> {
  if (!conn.token) throw new ApiError("这台电脑还没配对", 401, "unpaired");
  let res: RemoteResponse;
  try {
    res = await remoteFetch(conn, "/api/view?sessionId=" + encodeURIComponent(sessionId), {}, fetchImpl);
  } catch (err) {
    throw new ApiError("连不上电脑：" + (err instanceof Error ? err.message : String(err)), 0, "network");
  }
  const text = await res.text();
  if (res.status === 404) return null;
  if (!res.ok) await readError(res, text);
  const parsed = JSON.parse(text) as Record<string, unknown>;
  return {
    sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId : sessionId,
    status: typeof parsed.status === "string" ? parsed.status : "idle",
    finalText: typeof parsed.finalText === "string" ? parsed.finalText : "",
    tools: Array.isArray(parsed.tools) ? (parsed.tools as DesktopView["tools"]) : [],
    lastSeq: typeof parsed.lastSeq === "number" ? parsed.lastSeq : 0,
    updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : 0,
  };
}

/**
 * 轮询到这一轮结束。
 *
 * 退避策略：前 2 秒 500ms 一次（用户刚发完，急着看到反应），之后 1.5 秒一次（长任务不烧流量）。
 * 超时不是错误——返回最后一次读到的投影，由 UI 决定是继续等还是放手。
 */
export async function waitForIdle(
  conn: DesktopConnection,
  sessionId: string,
  options: { timeoutMs?: number; onUpdate?: (view: DesktopView) => void; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<DesktopView | null> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const startedAt = Date.now();
  let last: DesktopView | null = null;
  while (Date.now() - startedAt < timeoutMs) {
    if (options.signal?.aborted) return last;
    last = await viewSession(conn, sessionId, options.fetchImpl ?? fetch);
    if (last) options.onUpdate?.(last);
    if (last && last.status !== "running") return last;
    const elapsed = Date.now() - startedAt;
    await new Promise((resolve) => setTimeout(resolve, elapsed < 2000 ? 500 : 1500));
  }
  return last;
}
