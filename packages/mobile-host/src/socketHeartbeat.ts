/**
 * 内核 WS 的死连接清扫。
 *
 * 为什么需要：WebView 被系统冻结/切后台时，客户端 socket 会变成"半死"——
 * 服务端还认为连接是 OPEN，但 write 全部进了黑洞。心跳包能发现它：
 * 连续两个心跳周期没有收到任何客户端帧（ping/pong/subscribe 都算），就主动 terminate，
 * 让客户端下一次 onclose 触发重连。
 *
 * 为什么放独立文件：server.ts 已到体量天花板，而这段是纯定时逻辑，可单测。
 */
import type { WebSocket } from "ws";

export interface SocketHeartbeat {
  /** 停止清扫（关闭服务器时调用）。 */
  stop: () => void;
  /** 记录一次客户端活动（任何帧都算），用于判断"半死连接"。 */
  touch: (socket: WebSocket) => void;
}

/**
 * @param sockets 当前内核 WS 集合（与 server 共用同一个 Set）
 * @param options.intervalMs 清扫间隔，默认 30s
 * @param options.idleLimit 允许的最大空闲周期数，默认 2（即 60s 无任何客户端帧）
 */
export function startSocketHeartbeat(
  sockets: Set<WebSocket>,
  options: { intervalMs?: number; idleLimit?: number; now?: () => number } = {},
): SocketHeartbeat {
  const intervalMs = options.intervalMs ?? 30_000;
  const idleLimit = Math.max(1, options.idleLimit ?? 2);
  const now = options.now ?? (() => Date.now());
  /** 每个 socket 最后一次收到客户端帧的时间（连接建立即算活跃）。 */
  const lastSeen = new WeakMap<WebSocket, number>();
  for (const socket of sockets) lastSeen.set(socket, now());

  const timer = setInterval(() => {
    const at = now();
    for (const socket of sockets) {
      // 新连接（本轮才加入）先登记，避免第一拍就被判死
      if (!lastSeen.has(socket)) {
        lastSeen.set(socket, at);
        continue;
      }
      const seen = lastSeen.get(socket) ?? at;
      if (at - seen < intervalMs * idleLimit) continue;
      // 半死连接：terminate 而不是 close —— close 会等对端回应，而它永远不会回。
      try {
        socket.terminate();
      } catch {
        // 已经关了
      }
      sockets.delete(socket);
    }
  }, intervalMs);
  timer.unref?.();

  return {
    stop: () => clearInterval(timer),
    touch: (socket: WebSocket) => lastSeen.set(socket, now()),
  };
}
