/**
 * 内核事件订阅（渲染层）：按 seq 续读 + 缺口整表重拉。
 *
 * 与 `useChatStreamEvents` 的关系：两者可以并存（灰度期），但**状态以这里为准**——
 * 因为内核事件可续读、可重放；`chat:stream:*` 只是瞬时加速。
 *
 * 行为：
 *   · 挂载时用 `kernel.events({ cursor: 0 })` 拉一次历史窗口，之后靠 `kernel:push` 增量；
 *   · 收到 gap（日志被裁）→ 自动整表重拉一次（只重拉一次，避免抖动时反复重放）；
 *   · 卸载时注销订阅（StrictMode 双挂载安全）。
 */
import * as React from "react";
import type { ChatMessage } from "./chatStreamState.js";
import {
  applyKernelEvents,
  createKernelStreamState,
  materializeFromProjection,
  type KernelStreamState,
  type KernelWireEvent,
} from "./kernelStreamState.js";

/** 只依赖用到的方法（不 import 整个 LoopsoarAPI 形状，便于单测注入替身）。 */
export interface KernelStreamApi {
  kernel: {
    events(payload: { cursor?: number; sessionId?: string; limit?: number }): Promise<{
      events?: KernelWireEvent[];
      lastSeq?: number;
      needsResync?: boolean;
    }>;
    view(payload: { sessionId: string }): Promise<{ ok?: boolean; view?: unknown }>;
  };
  on(event: string, cb: (payload: unknown) => void): () => void;
}

export interface UseKernelStreamOptions {
  api: KernelStreamApi | null;
  sessionId: string;
  /** 每次状态变化回调（父组件据此 setMessages）。 */
  onMessages: (messages: ChatMessage[]) => void;
  /** 关闭订阅（灰度开关/调试）。 */
  enabled?: boolean;
}

export interface UseKernelStreamResult {
  cursor: number;
  running: boolean;
}

export function useKernelStream(options: UseKernelStreamOptions): UseKernelStreamResult {
  const { api, sessionId, onMessages, enabled = true } = options;
  const stateRef = React.useRef<KernelStreamState>(createKernelStreamState());
  const [cursor, setCursor] = React.useState(0);
  const [running, setRunning] = React.useState(false);

  React.useEffect(() => {
    if (!api || !sessionId || !enabled) return;
    let disposed = false;
    const state = createKernelStreamState();
    stateRef.current = state;

    const commit = (next: KernelStreamState): void => {
      stateRef.current = next;
      if (disposed) return;
      setCursor(next.cursor);
      setRunning(next.running);
      if (next.messages.length > 0) onMessages(next.messages);
    };

    const apply = (events: KernelWireEvent[]): void => {
      const result = applyKernelEvents(stateRef.current, events);
      commit(result.state);
      if (result.gap) void resync();
    };

    /** 整表重拉：清空本地增量，用投影重建（只重拉一次，避免抖动循环）。 */
    const resync = async (): Promise<void> => {
      try {
        const view = await api.kernel.view({ sessionId });
        if (disposed) return;
        const projection = (view?.ok ? view.view : null) as Parameters<typeof materializeFromProjection>[0] | null;
        if (!projection) return;
        commit(materializeFromProjection(projection));
      } catch {
        // 重拉失败：保留现有增量，等下一次 gap 或用户刷新。
      }
    };

    void (async () => {
      try {
        const initial = await api.kernel.events({ cursor: 0, sessionId, limit: 500 });
        if (disposed) return;
        if (initial?.needsResync) {
          await resync();
        } else if (Array.isArray(initial?.events) && initial.events.length > 0) {
          apply(initial.events);
        }
        // 游标推到服务端最新：订阅从"现在"开始接增量，不必重放刚拉过的部分。
        const latest = typeof initial?.lastSeq === "number" ? initial.lastSeq : stateRef.current.cursor;
        stateRef.current = { ...stateRef.current, cursor: Math.max(stateRef.current.cursor, latest) };
        setCursor(stateRef.current.cursor);
      } catch {
        // 初次拉取失败（内核未装配/会话不存在）：保持空态，等待推送。
      }
    })();

    const off = api.on("kernel:push", (payload) => {
      if (disposed) return;
      const batch = (payload ?? {}) as { events?: unknown };
      if (!Array.isArray(batch.events)) return;
      const events = (batch.events as KernelWireEvent[]).filter((event) => event?.sessionId === sessionId);
      if (events.length > 0) apply(events);
    });

    return () => {
      disposed = true;
      try {
        off();
      } catch {
        // 注销失败不影响卸载
      }
    };
  }, [api, sessionId, enabled, onMessages]);

  return { cursor, running };
}
