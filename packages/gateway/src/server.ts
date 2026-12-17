/**
 * gateway 服务器：node:http 薄壳，一个请求一条判定链。
 *
 * 为什么不用 Fastify（规划里原本写的是 Fastify 薄壳）：这条链路上**没有中间件的需求**——
 * 顺序是固定的（锁定 → 令牌 → 档位 → 处理），一旦有了插件模型，就有人能把某个钩子插到
 * 档位判定之前。几十行 http 代码换掉一个插件系统，在安全路径上是划算的。
 * 代价是少了 Fastify 的生态（schema 校验、日志），这里用 zod 之外的显式收窄补上。
 *
 * 判定顺序（顺序本身就是安全属性，不许重排）：
 *   ① 解析 URL → ② 公开路由（health/lock-status/pair）→ ③ 锁定（423）
 *   → ④ 令牌（401）→ ⑤ 档位（403）→ ⑥ 处理
 * 为什么锁定在令牌之前：被锁时任何凭据都不该生效，否则「锁定」只是延迟而不是阻断。
 * 为什么令牌在档位之前：401 说的是「你是谁」，403 说的是「你能干什么」；
 * 反过来会让未授权请求得到 403，把真正的问题（没带令牌）掩盖掉。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  modeAllows,
  type AccessModeController,
  type DeviceRegistry,
  type LockoutController,
} from "loopsoar-core/device";
import { GatewayAuth } from "./auth.js";
import {
  findRoute,
  pathExists,
  type GatewayRoute,
} from "./policy.js";
import {
  GATEWAY_BODY_LIMIT_BYTES,
  GATEWAY_DEFAULT_PORT,
  GATEWAY_PROTOCOL_VERSION,
  GATEWAY_SERVICE,
  type AccessModeName,
  type GatewayChatRequest,
  type GatewayChatResponse,
  type GatewayApprovalView,
  type GatewayExecResponse,
  type GatewayModelsResponse,
  type GatewaySetModelResponse,
  type GatewayWorkspacesResponse,
  type GatewayAskView,
  type GatewayFsListResponse,
  type GatewayTimelineResponse,
  type GatewayFsReadResponse,
  type GatewayDeviceStatus,
  type GatewayError,
  type GatewayHealth,
  type GatewayModeResult,
  type GatewaySessionsResponse,
  type GatewayViewResponse,
} from "./protocol.js";

/** 被控机器要做的事，由宿主注入（桌面端传真实的，CLI 传自检桩）。 */
export interface GatewayHost {
  describe(): { host: string; platform: string; version: string };
  listSessions(): Promise<GatewaySessionsResponse["sessions"]>;
  viewSession(sessionId: string): Promise<GatewayViewResponse | null>;
  /** chat 档：把一句话交给本机 Agent。返回 turnId；会话不存在时返回 null。 */
  sendChat(sessionId: string, text: string): Promise<{ turnId: string } | null>;
  /**
   * 只读面（view 档）。**范围由宿主负责**：网关把路径原样交出去，
   * 由宿主决定"哪些根可读、哪些文件名一律不给、超过多大就截断"——
   * 只有宿主知道工作区根在哪、哪些目录被授权过。
   */
  listDir(dirPath: string): Promise<GatewayFsListResponse>;
  readFile(filePath: string): Promise<GatewayFsReadResponse>;
  /** 抓屏：返回二进制 + mime，由网关直接写裸字节（不塞 base64，避免体积膨胀 33%）。 */
  captureScreen(options: { maxWidth?: number }): Promise<{ bytes: Buffer; mime: string; width: number; height: number }>;
  /**
   * 执行一条命令（full 档）。宿主负责硬规则、cwd 范围、超时、输出上限与审计；
   * 网关只负责"这扇门开没开"与"进来的人有没有权限"。
   */
  exec(command: string, options: { cwd?: string }): Promise<GatewayExecResponse>;
  /** 完整时间线（消息 + 工具调用）。会话不存在返回 null。 */
  timeline(sessionId: string): Promise<GatewayTimelineResponse | null>;
  /** 当前待确认的权限请求（桌面端与远程侧看到的是同一份）。 */
  approvals(): Promise<GatewayApprovalView[]>;
  /** 回答确认；返回是否命中（重复/过期返回 false）。 */
  respondApproval(input: { requestId: string; choice: "allow-once" | "allow-session" | "deny" }): Promise<boolean>;
  /** 当前待回答的 ask_user。 */
  asks(): Promise<GatewayAskView[]>;
  respondAsk(input: { requestId: string; answer?: string; selected?: string[] }): Promise<boolean>;
  /** PC 上的供应商 / 模型清单与当前选择。 */
  models(): Promise<GatewayModelsResponse>;
  /** 切换 PC 的激活供应商 / 模型（写操作，chat 档）。 */
  setActiveModel(input: { providerId: string; model?: string }): Promise<GatewaySetModelResponse>;
  /** PC 的工作区列表。 */
  workspaces(): Promise<GatewayWorkspacesResponse>;
}

export interface GatewayAccess {
  mode: AccessModeController;
  lockout: LockoutController;
  registry: DeviceRegistry;
}

export interface GatewayOptions {
  host: GatewayHost;
  access: GatewayAccess;
  hostname?: string;
  port?: number;
  log?: (line: string) => void;
  /**
   * 采信 X-Forwarded-For / CF-Connecting-IP 作为来源标识。
   * 默认关：只有确认「请求一定经过你自己的隧道/反代」时才能打开，
   * 否则客户端可以自填「我来自某地」，去影响本机批准人的判断。
   */
  trustProxy?: boolean;
  /**
   * 执行面总开关（默认关）。
   * 与档位是两个独立的闸：档位说"这个人现在是 full"，这个说"这扇门本身装没装"。
   * 两道都开才可能执行——单独一道被误开不会直接变成远程 RCE。
   */
  execEnabled?: boolean;
}

export interface Gateway {
  /** 监听后的地址（端口 0 时是真实分配到的端口）。 */
  url: string;
  port: number;
  listen(): Promise<void>;
  close(): Promise<void>;
  /** 本机视角：当前待用配对码（给桌面 UI 显示；**永不出现在任何响应里**）。 */
  localPairingCode(): { code: string; expiresAt: number } | null;
}

/** 会话 ID 形状（与 contracts 的 SessionIdSchema 同源规则：禁止路径分隔符与 ..）。 */
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const MAX_CHAT_TEXT = 20_000;

/**
 * CORS：手机端（WebView / PWA）与网关不同源，而我们用的是**自定义头**
 * （CF-Access-Client-Id/Secret、Authorization），浏览器必先发 OPTIONS 预检。
 * 不实现预检的后果不是 4xx，而是浏览器直接抛 "Failed to fetch" —— 看起来像网络不通。
 *
 * 为什么允许 `*`：这套鉴权走头部 Bearer 与 Access 头，**不用 Cookie**，
 * 所以通配来源不会带来 CSRF（浏览器不会自动带上这些头）。
 */
const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "Content-Type, Authorization, CF-Access-Client-Id, CF-Access-Client-Secret",
  "access-control-max-age": "600",
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(text)),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...CORS_HEADERS,
  });
  res.end(text);
}

function sendError(res: ServerResponse, status: number, body: GatewayError): void {
  sendJson(res, status, body);
}

/** 读 JSON body：超过上限直接断，坏 JSON 给 400（不把解析异常漏成 500）。 */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > GATEWAY_BODY_LIMIT_BYTES) {
      const err = new Error("请求体过大") as Error & { statusCode?: number };
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  if (total === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      const err = new Error("请求体必须是 JSON 对象") as Error & { statusCode?: number };
      err.statusCode = 400;
      throw err;
    }
    return parsed as Record<string, unknown>;
  } catch (e) {
    if ((e as { statusCode?: number }).statusCode) throw e;
    const err = new Error("请求体不是合法 JSON") as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }
}

/**
 * 令牌来源：Authorization 头优先；`?token=` **只对 GET 开放**。
 * POST 的 URL 会进访问日志、代理日志、浏览器历史——把长期令牌放进去等于主动泄露。
 */
function bearerFrom(header: string | undefined, url: URL, method: string): string | null {
  if (typeof header === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(header.trim());
    if (match) return match[1].trim();
  }
  return method.toUpperCase() === "GET" ? url.searchParams.get("token") : null;
}

/**
 * 来源标识（会出现在本机「待批准」提示里）。
 *
 * 默认**只信 socket 地址**：X-Forwarded-For 是客户端可以自己填的头，
 * 而它的值会被拿去影响批准人的判断——一个能伪造"来自 203.0.113.9"的请求，
 * 就是在社工那个准备点「批准」的人。只有显式开了 trustProxy（隧道/反代部署）才采信。
 */
function clientLabel(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const cf = req.headers["cf-connecting-ip"];
    if (typeof cf === "string" && cf.length > 0) return cf;
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.length > 0) return xff.split(",")[0]?.trim() ?? "";
  }
  return req.socket.remoteAddress ?? "unknown";
}

export function createGateway(options: GatewayOptions): Gateway {
  const log = options.log ?? (() => {});
  const auth = new GatewayAuth({ registry: options.access.registry, lockout: options.access.lockout });
  const hostname = options.hostname ?? "127.0.0.1";
  const requestedPort = options.port ?? GATEWAY_DEFAULT_PORT;
  let boundPort = requestedPort;

  /** 档位判定：远程侧每次请求都会刷新活跃时间并触发空闲降级。 */
  function modeGate(route: GatewayRoute, res: ServerResponse): AccessModeName | null {
    const current = options.access.mode.touch() as AccessModeName;
    if (modeAllows(current, route.mode)) return current;
    sendError(res, 403, {
      error: "当前访问档位不允许该接口",
      current,
      required: route.mode,
      hint: route.mode === "full" ? "在被控机器上打开 Loopsoar 设置 · 远程与设备用批准码升档" : "先在被控机器上把档位升到对话",
    });
    return null;
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? "GET").toUpperCase();
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      sendError(res, 400, { error: "请求地址不合法" });
      return;
    }
    const pathname = url.pathname;

    // 预检：必须在鉴权之前（预检本身不带凭证），否则手机端所有跨域请求都会被浏览器拦掉。
    if (method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    // 根路径：给"用浏览器打开这个域名"的人一句人话。
    // 不给 HTML 页面：网关是纯 API，做一个首页会让人以为这里有 UI、有登录，
    // 而真正的界面在手机端（mobile-ui）与桌面端（设置 · 远程与设备）。
    if (pathname === "/") {
      sendJson(res, 200, {
        ok: true,
        service: GATEWAY_SERVICE,
        protocol: GATEWAY_PROTOCOL_VERSION,
        hint: "这是 Loopsoar 远程网关的 API 端点，没有网页界面。健康检查：GET /health",
      });
      return;
    }

    const route = findRoute(pathname, method);

    if (!route) {
      if (pathExists(pathname)) sendError(res, 405, { error: "方法不允许" });
      else sendError(res, 404, { error: "未找到该接口" });
      return;
    }

    // ── 公开路由 ──
    if (route.public) {
      if (pathname === "/health") {
        const info = options.host.describe();
        // 健康检查**不刷新空闲计时**：它是公开接口，若每次都 touch，
        // 任何路人每隔几分钟敲一次就能把「忘了降档自动掉档」这条防线永久顶住。
        // 用 current()（只判降级、不续命）而不是 touch()。
        const authed = auth.verify(bearerFrom(req.headers.authorization, url, method)) !== null;
        const body: GatewayHealth = {
          ok: true,
          service: GATEWAY_SERVICE,
          protocol: GATEWAY_PROTOCOL_VERSION,
          // 主机名只在带令牌时给：公开接口上的主机名是白送的侦察信息。
          host: authed ? info.host : "***",
          platform: info.platform,
          version: info.version,
          mode: options.access.mode.current() as AccessModeName,
          locked: auth.isLocked(),
          pairingOpen: auth.pairingOpen(),
        };
        sendJson(res, 200, body);
        return;
      }
      if (pathname === "/api/lock-status") {
        sendJson(res, 200, auth.lockStatus());
        return;
      }
      if (pathname === "/api/pair") {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (e) {
          sendError(res, (e as { statusCode?: number }).statusCode ?? 400, { error: (e as Error).message });
          return;
        }
        const out = auth.pair(body.code, body.label, clientLabel(req, options.trustProxy === true));
        if (!out.ok) {
          log("[gateway] 配对失败：" + out.body.error);
          sendError(res, out.status, out.body);
          return;
        }
        log("[gateway] 设备配对成功：" + out.response.device.label);
        sendJson(res, 200, out.response);
        return;
      }
    }

    // ── 受保护路由：锁定 → 令牌 → 档位 ──
    if (auth.isLocked()) {
      const s = auth.lockStatus();
      sendError(res, 423, { error: "已锁定：请在被控机器上解除", hint: s.lockedReason });
      return;
    }
    const token = bearerFrom(req.headers.authorization, url, method);
    const device = auth.verify(token);
    if (!device) {
      sendError(res, 401, { error: "未授权" });
      return;
    }
    const current = modeGate(route, res);
    if (current === null) return;
    // 审计：谁、什么时候、用什么档位碰了哪个接口（真正的执行审计在桌面端自己的链路里）。
    log("[gateway] " + method + " " + pathname + " device=" + device.id + " mode=" + current);

    try {
      if (pathname === "/api/device/status") {
        const status = options.access.mode.status();
        const body: GatewayDeviceStatus = {
          mode: status.mode,
          label: status.label,
          desc: status.desc,
          level: status.level,
          since: status.since,
          idleTimeoutMs: status.idleTimeoutMs,
          // 只有时间摘要：批准码不在这条响应里，也永远不会在。
          pending: status.pending,
        };
        sendJson(res, 200, body);
        return;
      }

      if (pathname === "/api/device/request") {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (e) {
          sendError(res, (e as { statusCode?: number }).statusCode ?? 400, { error: (e as Error).message });
          return;
        }
        const out = options.access.mode.request(body.mode, device.label || clientLabel(req, options.trustProxy === true));
        const result: GatewayModeResult = out.ok
          ? { ok: true, mode: out.mode as AccessModeName }
          : out.code === "unknown_mode"
            ? { ok: false, mode: options.access.mode.current() as AccessModeName, code: "unknown_mode", message: out.message }
            : {
                ok: false,
                mode: options.access.mode.current() as AccessModeName,
                code: "local_approval_required",
                pending: { requestedAt: out.pending.requestedAt, expiresAt: out.pending.expiresAt },
                message: out.message,
              };
        sendJson(res, out.ok ? 200 : 409, result);
        return;
      }

      if (pathname === "/api/sessions") {
        const body: GatewaySessionsResponse = { sessions: await options.host.listSessions() };
        sendJson(res, 200, body);
        return;
      }

      if (pathname === "/api/view") {
        const sessionId = url.searchParams.get("sessionId") ?? "";
        if (!SESSION_ID_RE.test(sessionId)) {
          sendError(res, 400, { error: "sessionId 缺失或不合法" });
          return;
        }
        const view = await options.host.viewSession(sessionId);
        if (!view) {
          sendError(res, 404, { error: "会话不存在" });
          return;
        }
        sendJson(res, 200, view);
        return;
      }

      if (pathname === "/api/chat") {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (e) {
          sendError(res, (e as { statusCode?: number }).statusCode ?? 400, { error: (e as Error).message });
          return;
        }
        const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
        const text = typeof body.text === "string" ? body.text : "";
        if (!SESSION_ID_RE.test(sessionId)) {
          sendError(res, 400, { error: "sessionId 缺失或不合法" });
          return;
        }
        if (!text.trim()) {
          sendError(res, 400, { error: "text 不能为空" });
          return;
        }
        if (text.length > MAX_CHAT_TEXT) {
          sendError(res, 413, { error: "text 过长" });
          return;
        }
        const sent = await options.host.sendChat(sessionId, text);
        if (!sent) {
          sendError(res, 404, { error: "会话不存在" });
          return;
        }
        const chat: GatewayChatResponse = { accepted: true, sessionId, turnId: sent.turnId };
        sendJson(res, 200, chat);
        return;
      }

      if (pathname === "/api/models") {
        sendJson(res, 200, await options.host.models());
        return;
      }

      if (pathname === "/api/models/active") {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (e) {
          sendError(res, (e as { statusCode?: number }).statusCode ?? 400, { error: (e as Error).message });
          return;
        }
        const providerId = typeof body.providerId === "string" ? body.providerId : "";
        if (!providerId) {
          sendError(res, 400, { error: "providerId 必填" });
          return;
        }
        const model = typeof body.model === "string" && body.model.length > 0 ? body.model : undefined;
        const out = await options.host.setActiveModel(model ? { providerId, model } : { providerId });
        // 写操作进审计：谁在什么时候换了电脑上的模型。
        log("[gateway] 切换模型 device=" + device.id + " provider=" + providerId + " model=" + (model ?? "-") + " ok=" + out.ok);
        sendJson(res, 200, out);
        return;
      }

      if (pathname === "/api/workspaces") {
        sendJson(res, 200, await options.host.workspaces());
        return;
      }

      if (pathname === "/api/timeline") {
        const sessionId = url.searchParams.get("sessionId") ?? "";
        if (!SESSION_ID_RE.test(sessionId)) {
          sendError(res, 400, { error: "sessionId 缺失或不合法" });
          return;
        }
        const timeline = await options.host.timeline(sessionId);
        if (!timeline) {
          sendError(res, 404, { error: "会话不存在" });
          return;
        }
        sendJson(res, 200, timeline);
        return;
      }

      if (pathname === "/api/approvals") {
        sendJson(res, 200, { approvals: await options.host.approvals() });
        return;
      }

      if (pathname === "/api/approvals/respond") {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (e) {
          sendError(res, (e as { statusCode?: number }).statusCode ?? 400, { error: (e as Error).message });
          return;
        }
        const requestId = typeof body.requestId === "string" ? body.requestId : "";
        const choice = body.choice;
        if (!requestId || (choice !== "allow-once" && choice !== "allow-session" && choice !== "deny")) {
          sendError(res, 400, { error: "requestId 与 choice 必填（allow-once / allow-session / deny）" });
          return;
        }
        const received = await options.host.respondApproval({ requestId, choice });
        log("[gateway] 远程确认 device=" + device.id + " request=" + requestId + " choice=" + choice + " hit=" + received);
        sendJson(res, 200, { received });
        return;
      }

      if (pathname === "/api/asks") {
        sendJson(res, 200, { asks: await options.host.asks() });
        return;
      }

      if (pathname === "/api/asks/respond") {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (e) {
          sendError(res, (e as { statusCode?: number }).statusCode ?? 400, { error: (e as Error).message });
          return;
        }
        const requestId = typeof body.requestId === "string" ? body.requestId : "";
        if (!requestId) {
          sendError(res, 400, { error: "requestId 必填" });
          return;
        }
        const answer = typeof body.answer === "string" ? body.answer : undefined;
        const selected = Array.isArray(body.selected) ? body.selected.filter((v): v is string => typeof v === "string") : undefined;
        const received = await options.host.respondAsk({ requestId, ...(answer !== undefined ? { answer } : {}), ...(selected ? { selected } : {}) });
        log("[gateway] 远程回答询问 device=" + device.id + " request=" + requestId + " hit=" + received);
        sendJson(res, 200, { received });
        return;
      }

      if (pathname === "/api/exec") {
        if (options.execEnabled !== true) {
          sendError(res, 403, { error: "远程执行未启用（设置 · 远程与设备 · 允许远程执行）" });
          return;
        }
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (e) {
          sendError(res, (e as { statusCode?: number }).statusCode ?? 400, { error: (e as Error).message });
          return;
        }
        const command = typeof body.command === "string" ? body.command : "";
        const cwd = typeof body.cwd === "string" ? body.cwd : undefined;
        if (!command.trim()) {
          sendError(res, 400, { error: "command 不能为空" });
          return;
        }
        const result = await options.host.exec(command, cwd ? { cwd } : {});
        log("[gateway] exec device=" + device.id + " code=" + String(result.code) + " ms=" + result.ms + " cmd=" + command.slice(0, 120));
        sendJson(res, 200, result);
        return;
      }

      if (pathname === "/api/fs/list") {
        const listing = await options.host.listDir(url.searchParams.get("path") ?? "");
        sendJson(res, 200, listing);
        return;
      }

      if (pathname === "/api/fs/read") {
        const read = await options.host.readFile(url.searchParams.get("path") ?? "");
        sendJson(res, 200, read);
        return;
      }

      if (pathname === "/api/screenshot") {
        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (e) {
          sendError(res, (e as { statusCode?: number }).statusCode ?? 400, { error: (e as Error).message });
          return;
        }
        const maxWidth = typeof body.maxWidth === "number" ? body.maxWidth : undefined;
        const shot = await options.host.captureScreen(maxWidth ? { maxWidth } : {});
        // 二进制直写：截图走 base64 进 JSON 会膨胀 33%，还会被 body 上限撞到。
        res.writeHead(200, {
          "content-type": shot.mime,
          "content-length": String(shot.bytes.length),
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "x-shot-size": shot.width + "x" + shot.height,
          ...CORS_HEADERS,
        });
        res.end(shot.bytes);
        return;
      }

      sendError(res, 404, { error: "未找到该接口" });
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode ?? 500;
      const detail = err instanceof Error ? err.message : String(err);
      // 细节只进本机日志：把内部错误原文回给远程侧，等于免费送一份内部结构说明。
      log("[gateway] " + method + " " + pathname + " 处理失败：" + detail);
      if (!res.headersSent) sendError(res, status, { error: status >= 500 ? "内部错误" : detail });
      else res.end();
    }
  }

  const server: Server = createServer((req, res) => {
    void handleRequest(req, res).catch((err: unknown) => {
      if (!res.headersSent) sendError(res, 500, { error: err instanceof Error ? err.message : "内部错误" });
      else res.end();
    });
  });

  return {
    get url() {
      return "http://" + (hostname === "0.0.0.0" ? "127.0.0.1" : hostname) + ":" + boundPort;
    },
    get port() {
      return boundPort;
    },
    listen() {
      return new Promise<void>((resolve, reject) => {
        const onError = (err: Error) => reject(err);
        server.once("error", onError);
        server.listen(requestedPort, hostname, () => {
          server.removeListener("error", onError);
          const addr = server.address() as AddressInfo | null;
          boundPort = addr?.port ?? requestedPort;
          log("[gateway] 监听 " + hostname + ":" + boundPort);
          resolve();
        });
      });
    },
    close() {
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        // keep-alive 连接不主动断开的话 close() 会一直等到客户端超时（表现为「关不掉」）。
        const closable = server as Server & { closeAllConnections?: () => void };
        closable.closeAllConnections?.();
      });
    },
    localPairingCode() {
      return options.access.registry.currentPairingCode();
    },
  };
}

export type { GatewayChatRequest };
