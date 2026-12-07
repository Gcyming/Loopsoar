/**
 * 移动端内核会话同步 hook（投影优先 + WS 增量）。
 *
 * 生命周期：
 *   1. 挂载/切换会话 → 清空状态，GET /api/view 取投影（物化 finalText/tools/reasoning）；
 *      view 可能比内核建会话早一瞬，重试 3 次 ×120ms；仍失败则空态订阅，等事件补齐。
 *   2. 投影就绪且 WS 已连 → 发 {type:"subscribe",sessionId,cursor} 从投影尾部续读；
 *      宿主会回 hello（带 needsResync）并从 cursor 重放增量。
 *   3. hello.needsResync → 整表重拉 view，替换状态、以新 cursor 重订阅（单飞）。
 *   4. events 帧按会话过滤 → applyKernelEventsFrame（R3 reducer + user 气泡补全）。
 *
 * 不在本 hook 里做 seq 跳号重拉：内核 seq 跨会话共享，会话内跳号是正常现象
 * （其他会话事件被过滤掉），唯一权威重拉信号是 hello.needsResync / HTTP needsResync。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { KernelStreamState, KernelWireEvent } from "loopsoar-ui/kernelStreamState";

import type { MobileKernelApi } from "../api/kernelApi.js";
import type { HostServerFrame } from "../api/types.js";
import {
  applyKernelEventsFrame,
  createMobileKernelState,
  mergeProjectionWithEvents,
  type MobileKernelState,
} from "../state/kernelSync.js";

const VIEW_RETRY_COUNT = 3;
const VIEW_RETRY_DELAY_MS = 120;
/** 投影/重拉期间的早期事件缓存上限（按会话，超出丢最旧）。 */
const MAX_PENDING_EVENTS = 400;
/** 未激活会话的早期事件最多保留几个会话，避免无限增长。 */
const MAX_PENDING_SESSIONS = 8;

export type KernelSessionPhase = "idle" | "loading" | "ready" | "reconnecting";

export interface UseKernelSessionOptions {
  api: MobileKernelApi | null;
  /** null = 新会话尚未创建（首条消息发送后由宿主分配）。 */
  sessionId: string | null;
  /** 配对完成才订阅。 */
  enabled: boolean;
  /** 内核 WS 是否已连上。 */
  connected: boolean;
  /** 内核 WS 发送（未连接返回 false）。 */
  sendRaw: (raw: string) => boolean;
  /** 内核帧总线订阅（App 维护 Set，返回注销函数）。 */
  subscribeFrames: (listener: (frame: HostServerFrame) => void) => () => void;
  /** 自增即可强制重拉投影（回滚/分叉后历史被改写时用）。 */
  reloadToken?: number;
}

export interface KernelSessionHandle {
  stream: KernelStreamState;
  /** 已消费的最大 seq（重连/重订阅的 cursor）。 */
  cursor: number;
  phase: KernelSessionPhase;
  viewLoaded: boolean;
  viewError: string | null;
  resyncCount: number;
}

interface ProjectionLoad {
  view: import("loopsoar-ui/kernelStreamState").KernelProjectionSource | null;
  /** 逐轮历史（宿主 v2 的 /api/view.turns）；旧宿主没有。 */
  turns?: { turn: number; user: string; assistant: string; ts?: number }[];
  reason?: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function loadProjection(
  api: MobileKernelApi,
  sessionId: string,
  isCancelled: () => boolean,
): Promise<ProjectionLoad> {
  let reason: string | undefined;
  for (let attempt = 0; attempt < VIEW_RETRY_COUNT; attempt += 1) {
    try {
      const result = await api.view(sessionId);
      if (isCancelled()) return { view: null };
      if (result.ok && result.view) return { view: result.view, ...(result.turns ? { turns: result.turns } : {}) };
      reason = result.reason ?? "会话尚未在内核中创建";
      // 宿主明确说"会话还没建"时值得再等一轮；其它失败也重试，成本很低。
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
    if (attempt < VIEW_RETRY_COUNT - 1) await delay(VIEW_RETRY_DELAY_MS);
    if (isCancelled()) return { view: null };
  }
  return { view: null, ...(reason ? { reason } : {}) };
}

export function useKernelSession(options: UseKernelSessionOptions): KernelSessionHandle {
  const { api, sessionId, enabled, connected, sendRaw, subscribeFrames } = options;

  const [snapshot, setSnapshot] = useState<MobileKernelState>(createMobileKernelState);
  const [viewLoaded, setViewLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [viewError, setViewError] = useState<string | null>(null);
  const [resyncCount, setResyncCount] = useState(0);

  // stateRef 是帧处理的真实来源（帧到达频率高于渲染）；setSnapshot 只负责 UI。
  const stateRef = useRef<MobileKernelState>(snapshot);
  const commit = useCallback((next: MobileKernelState) => {
    stateRef.current = next;
    setSnapshot(next);
  }, []);

  const generationRef = useRef(0);
  const resyncInFlightRef = useRef(false);

  const apiRef = useRef(api);
  apiRef.current = api;
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const sendRawRef = useRef(sendRaw);
  sendRawRef.current = sendRaw;

  const projectionLoadingRef = useRef(false);
  const projectionSessionRef = useRef<string | null>(null);
  const pendingEventsRef = useRef<Map<string, KernelWireEvent[]>>(new Map());

  // 渲染阶段就登记"会话切换"：新会话的首批事件可能在本轮 effect 执行前到达
  //（WS 帧与 React 调度并行）。不先进入 loading，这些事件会按旧会话/空会话身份
  // 被丢掉，随后投影又可能早于 turn/end 落盘，界面就永远等不到助手回复。
  if (projectionSessionRef.current !== sessionId) {
    projectionSessionRef.current = sessionId;
    projectionLoadingRef.current = sessionId !== null;
  }

  const rememberEvent = useCallback((event: KernelWireEvent) => {
    const pending = pendingEventsRef.current;
    let list = pending.get(event.sessionId);
    if (!list) {
      if (pending.size >= MAX_PENDING_SESSIONS) {
        const oldest = pending.keys().next().value;
        if (oldest !== undefined) pending.delete(oldest);
      }
      list = [];
      pending.set(event.sessionId, list);
    }
    list.push(event);
    if (list.length > MAX_PENDING_EVENTS) {
      list.splice(0, list.length - MAX_PENDING_EVENTS);
    }
  }, []);

  const takePending = useCallback((sid: string): KernelWireEvent[] => {
    const pending = pendingEventsRef.current;
    const list = pending.get(sid) ?? [];
    pending.delete(sid);
    return list;
  }, []);

  /* 1. 会话装载：重置 + 投影 */
  useEffect(() => {
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    resyncInFlightRef.current = false;
    projectionLoadingRef.current = enabled && !!api && !!sessionId;

    // 切会话时只保留新会话的早期事件；别的会话缓存没有复用价值。
    const early = sessionId ? takePending(sessionId) : [];
    pendingEventsRef.current.clear();
    if (sessionId && early.length > 0) pendingEventsRef.current.set(sessionId, early);

    const blank = createMobileKernelState();
    stateRef.current = blank;
    setSnapshot(blank);
    setViewLoaded(false);
    setViewError(null);
    setResyncCount(0);

    if (!enabled || !api || !sessionId) {
      projectionLoadingRef.current = false;
      setLoading(false);
      return;
    }

    setLoading(true);
    let cancelled = false;
    const isCancelled = () => cancelled || generationRef.current !== generation;

    void (async () => {
      const loaded = await loadProjection(api, sessionId, isCancelled);
      if (isCancelled()) return;
      // 投影只代表"取到它的那一刻"。装载期间到达的事件必须重放在投影之后，
      // 否则会被这次 commit 覆盖，而后续 subscribe 从投影 cursor 续读时又
      // 已经越过了这些事件（新会话首轮尤其容易中）。
      commit(mergeProjectionWithEvents(loaded.view, takePending(sessionId), loaded.turns ?? []));
      if (loaded.view) {
        setViewError(null);
      } else {
        // 新会话的首轮事件可能已开跑：空态订阅，靠附加重放补齐。
        setViewError(loaded.reason && loaded.reason !== "会话尚未在内核中创建" ? loaded.reason : null);
      }
      projectionLoadingRef.current = false;
      setViewLoaded(true);
      setLoading(false);
    })();

    return () => {
      cancelled = true;
      if (generationRef.current === generation) projectionLoadingRef.current = false;
    };
    // reloadToken：回滚/分叉后历史被改写，需要"重拉一次投影"。
    // 用 token 而不是暴露一个 reload() 方法：effect 的清理逻辑（cancelled / generation）
    // 已经处理好了并发，再手写一份必然漏掉某条路径。
  }, [api, sessionId, enabled, commit, takePending, options.reloadToken ?? 0]);

  /* 2. 整表重拉（hello.needsResync）：单飞，替换状态后从新 cursor 重订阅 */
  const resync = useCallback(async () => {
    const currentApi = apiRef.current;
    const sid = sessionIdRef.current;
    if (!currentApi || !sid || !enabledRef.current || resyncInFlightRef.current) return;
    resyncInFlightRef.current = true;
    projectionLoadingRef.current = true;
    try {
      const result = await currentApi.view(sid);
      if (sessionIdRef.current !== sid || !enabledRef.current) return;
      if (result.ok && result.view) {
        // 与首次装载同样的合并规则：重拉期间的事件不能丢。
        commit(mergeProjectionWithEvents(result.view, takePending(sid), result.turns ?? []));
        setViewLoaded(true);
        setViewError(null);
        setResyncCount((count) => count + 1);
        sendRawRef.current(
          JSON.stringify({ type: "subscribe", sessionId: sid, cursor: stateRef.current.cursor }),
        );
      } else {
        const late = takePending(sid);
        if (late.length > 0) commit(applyKernelEventsFrame(stateRef.current, late).state);
        setViewError(result.reason ?? "整表重拉失败，等待下一批事件");
      }
    } catch (err) {
      const late = takePending(sid);
      if (late.length > 0) commit(applyKernelEventsFrame(stateRef.current, late).state);
      setViewError(err instanceof Error ? err.message : String(err));
    } finally {
      resyncInFlightRef.current = false;
      if (sessionIdRef.current === sid) projectionLoadingRef.current = false;
    }
  }, [commit, takePending]);

  /* 3. 帧处理：hello 触发重拉，events 增量应用 */
  useEffect(() => {
    if (!enabled) return;
    const unsubscribe = subscribeFrames((frame) => {
      if (frame.type === "hello") {
        const sid = sessionIdRef.current;
        if (!sid || frame.sessionId !== sid) return;
        if (frame.needsResync) void resync();
        return;
      }
      if (frame.type === "events") {
        const sid = sessionIdRef.current;
        // 新会话事件可能早于 activeId 渲染完成；装载/投影期间先缓存，事后重放。
        if (!sid || projectionLoadingRef.current) {
          for (const event of frame.events) rememberEvent(event);
          return;
        }
        const events: KernelWireEvent[] = [];
        for (const event of frame.events) {
          if (event.sessionId === sid) events.push(event);
          else rememberEvent(event);
        }
        if (events.length === 0) return;
        const previous = stateRef.current;
        const applied = applyKernelEventsFrame(previous, events);
        stateRef.current = applied.state;
        const stream = applied.state.stream;
        if (
          stream.cursor !== previous.stream.cursor ||
          stream.messages !== previous.stream.messages ||
          stream.running !== previous.stream.running
        ) {
          setSnapshot(applied.state);
        }
        return;
      }
      if (frame.type === "error") {
        setViewError(frame.message);
      }
    });
    return unsubscribe;
  }, [enabled, resync, subscribeFrames, rememberEvent]);

  /* 4. 订阅：投影就绪 / 重连成功后从当前 cursor 续读 */
  useEffect(() => {
    if (!enabled || !sessionId || !viewLoaded || !connected) return;
    sendRaw(JSON.stringify({ type: "subscribe", sessionId, cursor: stateRef.current.cursor }));
  }, [enabled, sessionId, viewLoaded, connected, sendRaw]);

  const phase: KernelSessionPhase = !enabled || !sessionId
    ? "idle"
    : !connected
      ? "reconnecting"
      : loading || !viewLoaded
        ? "loading"
        : "ready";

  return {
    stream: snapshot.stream,
    cursor: snapshot.cursor,
    phase,
    viewLoaded,
    viewError,
    resyncCount,
  };
}
