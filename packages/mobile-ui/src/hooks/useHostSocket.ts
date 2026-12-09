/**
 * host WS 连接管理：token 握手、指数退避重连、帧分发。
 *
 * 同一份实现服务两条连接：内核/审批 /ws 与终端 /ws/terminal（path 参数）。
 * 重连语义：非 clean close / 网络断开 → 退避重连（1s 起 ×2，封顶 30s）；
 * 401 握手拒绝（close code 4001）→ 不重连，回调 onUnauthorized 回配对页。
 * 回调全部 ref 化（对齐 useKernelAuthority/useKernelStream 的 handlers-ref
 * 模式），effect deps 只有 [url, path, token, queryKey]——调用方换回调不触发重连抖动。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { parseHostServerFrame } from "../api/frames.js";
import type { HostServerFrame } from "../api/types.js";

/** host 拒绝未授权 WS 握手时使用的 close code（P2 约定）。 */
export const WS_UNAUTHORIZED_CLOSE_CODE = 4001;

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
/** 心跳间隔：比宿主 30s 的空闲判死更密，后台冻结时也能尽早暴露"半死连接"。 */
const PING_INTERVAL_MS = 20_000;

export interface UseHostSocketOptions {
  /** ws(s)://host[:port]（不带 path/query）；token 与 path 由本 hook 拼。 */
  url: string;
  /** WS 路径，默认 "/ws"；终端传 "/ws/terminal"。 */
  path?: string;
  /** null = 未配对不连接。 */
  token: string | null;
  /**
   * 额外 query 参数（如终端 socket 的 sessionId）。
   * 值变化会重建连接；undefined/空串的参数不会出现在 URL 上。
   */
  query?: Record<string, string | undefined>;
  onFrame: (frame: HostServerFrame) => void;
  onUnauthorized?: () => void;
  onOpen?: () => void;
}

export interface HostSocketHandle {
  connected: boolean;
  /** 未连接时静默丢弃并返回 false（调用方可缓冲/提示）。 */
  send: (raw: string) => boolean;
}

/** 拼接最终 WS URL（导出便于单测；非法 base 由 new URL 抛错）。 */
export function buildSocketUrl(
  url: string,
  path: string,
  token: string,
  query?: Record<string, string | undefined>,
): string {
  const base = url.replace(/\/+$/, "");
  const suffix = path.startsWith("/") ? path : `/${path}`;
  const full = base.endsWith(suffix) ? base : `${base}${suffix}`;
  const target = new URL(full);
  target.searchParams.set("token", token);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === "") continue;
    target.searchParams.set(key, value);
  }
  return target.toString();
}

export function useHostSocket(options: UseHostSocketOptions): HostSocketHandle {
  const { url, token, query } = options;
  const path = options.path ?? "/ws";
  // 参数语义相同就不重连：对象每次渲染都是新的，用序列化键做 effect 依赖。
  const queryKey = query ? JSON.stringify(query) : "";
  const [connected, setConnected] = useState(false);

  const onFrameRef = useRef(options.onFrame);
  onFrameRef.current = options.onFrame;
  const onUnauthorizedRef = useRef(options.onUnauthorized);
  onUnauthorizedRef.current = options.onUnauthorized;
  const onOpenRef = useRef(options.onOpen);
  onOpenRef.current = options.onOpen;

  const socketRef = useRef<WebSocket | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const attemptsRef = useRef(0);

  useEffect(() => {
    if (!token) {
      setConnected(false);
      return;
    }
    let disposed = false;

    const clearTimer = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attemptsRef.current);
      attemptsRef.current = Math.min(attemptsRef.current + 1, 5);
      timerRef.current = setTimeout(connect, delay);
    };

    /**
     * 回到前台时立刻重连，而不是等退避计时器。
     *
     * 为什么必须做：Android 把 WebView 挂到后台时，socket 往往已经半死
     * （TCP 还在、对端已关），onclose 可能要几十秒后才到；而退避已经涨到 8s。
     * 用户切回来看到的是"已断开、发消息没反应"——以为程序不工作了。
     * 这里在可见性变化时直接重置退避并重连，切回来即恢复。
     */
    const onVisibility = (): void => {
      if (disposed || typeof document === "undefined") return;
      if (document.visibilityState !== "visible") return;
      attemptsRef.current = 0;
      const current = socketRef.current;
      if (current && (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING)) return;
      connect();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);

    const connect = () => {
      if (disposed) return;
      clearTimer();
      let ws: WebSocket;
      try {
        ws = new WebSocket(buildSocketUrl(url, path, token, query));
      } catch {
        scheduleReconnect();
        return;
      }
      socketRef.current = ws;
      ws.onmessage = (message) => {
        const frame = parseHostServerFrame(String(message.data ?? ""));
        if (frame) onFrameRef.current(frame);
      };
      ws.onopen = () => {
        if (disposed) return;
        attemptsRef.current = 0;
        setConnected(true);
        onOpenRef.current?.();
        /**
         * 心跳：每 20s 发一条 ping。
         *
         * 为什么必须有：WebView 在后台被系统冻结时，socket 会变成"半死"——
         * TCP 还在、对端早已关闭，而 onclose 可能要几十秒才来。这期间界面显示"已连接"，
         * 但发出去的消息没有任何响应；回到前台又因为 readyState 还是 OPEN 而不重连。
         * 主动 ping 让连接保持活跃，也让对端能及时回 pong（宿主侧已有 ping/pong 分支）。
         */
        if (pingTimer.current !== null) clearInterval(pingTimer.current);
        pingTimer.current = setInterval(() => {
          const current = socketRef.current;
          if (!current || current.readyState !== WebSocket.OPEN) return;
          try {
            current.send(JSON.stringify({ type: "ping", ts: Date.now() }));
          } catch {
            // 发送失败交给 onclose 处理
          }
        }, PING_INTERVAL_MS);
      };
      ws.onclose = (event) => {
        if (disposed) return;
        setConnected(false);
        socketRef.current = null;
        if (pingTimer.current !== null) {
          clearInterval(pingTimer.current);
          pingTimer.current = null;
        }
        if (event.code === WS_UNAUTHORIZED_CLOSE_CODE) {
          onUnauthorizedRef.current?.();
          return;
        }
        scheduleReconnect();
      };
      ws.onerror = () => {
        // onclose 随后必至（浏览器语义），重连调度统一在 onclose。
      };
    };

    connect();
    return () => {
      disposed = true;
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
      clearTimer();
      if (pingTimer.current !== null) {
        clearInterval(pingTimer.current);
        pingTimer.current = null;
      }
      const ws = socketRef.current;
      socketRef.current = null;
      if (ws) {
        ws.onmessage = null;
        ws.onopen = null;
        ws.onclose = null;
        ws.onerror = null;
        try {
          ws.close();
        } catch {
          // 已断开时 close 抛错可忽略。
        }
      }
      setConnected(false);
    };
    // queryKey 而非 query：调用方每次渲染新建对象不应触发重连。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, path, token, queryKey]);

  const send = useCallback((raw: string): boolean => {
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(raw);
    return true;
  }, []);

  return { connected, send };
}
