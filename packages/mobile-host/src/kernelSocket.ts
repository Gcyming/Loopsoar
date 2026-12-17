/**
 * 内核事件流的 WebSocket 接线（/ws）。
 *
 * 为什么单独成文件：它是"协议"而不是"路由"——握手校验、hello、订阅切换、
 * 审批与询问的应答，全是消息级语义，和 HTTP 路由表放在一起会把两者都搅浑。
 *
 * 一条硬规则：**同一 requestId 的结算只能成功一次**。
 * 重连时宿主会把未决审批/询问重发一遍（前端按 id 去重），
 * 因此这里的 respond 必须走各自的"一次性"通道（chat.resolvePermission / askBus.respond），
 * 不能自己记状态。
 */
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { RawData, WebSocket, WebSocketServer } from "ws";

export interface KernelSocketDeps {
  wsServer: WebSocketServer;
  auth: { verify: (token: string | undefined) => boolean };
  kernelWsPath: string;
  terminalWsPath: string;
  bearerFrom: (header: string | undefined) => string | null | undefined;
  validSessionId: (raw: unknown) => string | undefined;
  parseCursor: (raw: string | null) => number;
  rawToString: (raw: RawData) => string;
  now: () => number;
  sendWs: (ws: WebSocket, payload: never) => void;
  attachKernel: (ws: WebSocket, sessionId: string | undefined, cursor: number) => void;
  attachTerminal: (ws: WebSocket, sessionId: string | undefined) => void;
  onTerminalOpen: (ws: WebSocket) => void;
  onTerminalClose: (ws: WebSocket) => void;
  /** 档位门禁：返回 false 表示当前档位不允许该 WebSocket 路径（缺省不限制）。 */
  accessGate?: (pathname: string) => boolean;
}

/**
 * 安装 /ws 与 /ws/terminal 的 upgrade 处理。
 *
 * 校验顺序是刻意的：先 401（连不上就是令牌问题），再 404（路径不对），
 * 最后 400（参数格式不对）。用户看到的第一个错就是真正的原因。
 */
export function installKernelUpgrade(deps: KernelSocketDeps, server: { on: (event: "upgrade", fn: (req: IncomingMessage, socket: Duplex, head: Buffer) => void) => void }): void {
  const {
    wsServer, auth, kernelWsPath, terminalWsPath, bearerFrom, validSessionId,
    attachKernel, attachTerminal, onTerminalOpen, onTerminalClose,
  } = deps;

  server.on("upgrade", (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    // bearerFrom 在"没有 Authorization 头"时返回 null，verify 只吃 string | undefined。
    const token = url.searchParams.get("token") ?? bearerFrom(req.headers.authorization) ?? undefined;
    if (!auth.verify(token)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    // 档位在令牌之后判：401 说的是「你是谁」，403 说的是「你能干什么」，顺序反了会掩盖真原因。
    if (deps.accessGate && !deps.accessGate(url.pathname)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    if (url.pathname !== kernelWsPath && url.pathname !== terminalWsPath) {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }
    const rawSession = url.searchParams.get("sessionId");
    const wsSessionId = rawSession === null ? undefined : validSessionId(rawSession);
    if (rawSession !== null && !wsSessionId) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    wsServer.handleUpgrade(req, socket, head, (ws) => {
      if (url.pathname === terminalWsPath) {
        onTerminalOpen(ws);
        ws.on("close", () => onTerminalClose(ws));
        attachTerminal(ws, wsSessionId);
        return;
      }
      attachKernel(ws, wsSessionId, deps.parseCursor(url.searchParams.get("cursor")));
    });
  });
}
