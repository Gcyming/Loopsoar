/**
 * 桌面增量收敛：用内核事件**校正** chat:stream 的实时增量。
 *
 * 为什么不是直接替换：`chat:stream:*` 低延迟、逐字渐入已经打磨过；
 * 内核事件的价值在**权威性**（一轮结束有 finalText、工具结果有确定 id、日志可续读）。
 * 因此这里只做三件事：
 *   1. `turn/end` → 用权威全文覆盖最后一条助手消息（丢帧/刷新后正文仍然完整）；
 *   2. `tool/result` → 结算对应工具卡（id 对齐，不靠文本匹配）；
 *   3. 订阅起点之后的 seq 跳号 → 通知上层整表重拉（不能把"读不到"当"没发生"）。
 *
 * 未来移动端/Web 客户端没有 chat:stream，用 `useKernelStream` 全量重放即可。
 */
import * as React from "react";
import type { ChatMessage } from "./chatStreamState.js";
import { applyFinalTextToMessages, planKernelAuthority, type KernelWireEvent } from "./kernelStreamState.js";

export interface KernelAuthorityApi {
  /** 日志缺口时的重拉来源（history 只取当前会话，不接受参数）。 */
  chat: { history(): Promise<{ session: { sessionId: string; messages: import("./types.js").ChatHistoryMessage[] } | null }> };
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

export interface UseKernelAuthorityOptions {
  api: KernelAuthorityApi | null;
  sessionId: string;
  /** 该会话的消息读/写（沿用 App 的 per-session 缓存，避免第二套数据源）。 */
  updateSessionMessages: (sessionId: string, updater: (prev: ChatMessage[]) => ChatMessage[]) => void;
  /** 工具卡结算（可选；不传则只做正文收敛）。 */
  onToolOutcome?: (outcome: {
    sessionId: string;
    toolCallId: string;
    toolName: string;
    ok: boolean;
    content?: string;
    error?: string;
  }) => void;
  /** 需要整表重拉（日志缺口/投影显示仍在跑但本地为空）。 */
  onResync?: (sessionId: string, why: string) => void;
  enabled?: boolean;
}

export interface UseKernelAuthorityResult {
  /** 已收敛到的内核 seq（0 = 尚未接通）。 */
  cursor: number;
}

export function useKernelAuthority(options: UseKernelAuthorityOptions): UseKernelAuthorityResult {
  const { api, sessionId, updateSessionMessages, onToolOutcome, onResync, enabled = true } = options;
  const [cursor, setCursor] = React.useState(0);
  // 回调可能每次渲染都变：放 ref，避免反复重订阅（重订阅会丢掉中间事件）。
  const handlers = React.useRef({ updateSessionMessages, onToolOutcome, onResync });
  handlers.current = { updateSessionMessages, onToolOutcome, onResync };

  React.useEffect(() => {
    if (!api || !sessionId || !enabled) return;
    let disposed = false;
    /** 已消费的最大 seq；缺口判定以此为准（先基线，再逐条比对）。 */
    let seq = 0;

    const handle = (event: KernelWireEvent): void => {
      if (typeof event.seq !== "number") return;
      if (event.seq <= seq) return; // 重复投递：幂等跳过
      if (seq > 0 && event.seq > seq + 1) handlers.current.onResync?.(sessionId, "seq-gap");
      seq = event.seq;
      setCursor(seq);
      const action = planKernelAuthority(event);
      if (action.kind === "final-text") {
        handlers.current.updateSessionMessages(action.sessionId, (prev) =>
          applyFinalTextToMessages(prev, action.finalText, {
            status: action.status,
            reason: action.reason,
            id: `k-final-${event.seq}`,
            createdAt: event.ts,
          }),
        );
        return;
      }
      if (action.kind === "tool-outcome") {
        handlers.current.onToolOutcome?.({
          sessionId: action.sessionId,
          toolCallId: action.toolCallId,
          toolName: action.toolName,
          ok: action.ok,
          ...(action.content !== undefined ? { content: action.content } : {}),
          ...(action.error !== undefined ? { error: action.error } : {}),
        });
        return;
      }
    };

    void (async () => {
      try {
        // 只取最新一条建立基线：历史正文由 chat.history 负责，重复重放会与本地消息打架。
        const head = await api.kernel.events({ cursor: 0, sessionId, limit: 1 });
        if (disposed) return;
        if (head?.needsResync) handlers.current.onResync?.(sessionId, "log-trimmed");
        const lastSeq = typeof head?.lastSeq === "number" ? head.lastSeq : 0;
        const first = Array.isArray(head?.events) ? head.events[0] : undefined;
        seq = Math.max(lastSeq, first?.seq ?? 0);
        setCursor(seq);
        // 渲染器中途重载：内核仍在跑（或已跑完）而本地没有正文 → 用投影补齐。
        const view = await api.kernel.view({ sessionId });
        if (disposed) return;
        const projection = (view?.ok ? view.view : null) as { finalText?: unknown; status?: unknown } | null;
        const finalText = typeof projection?.finalText === "string" ? projection.finalText : "";
        if (finalText) {
          handlers.current.updateSessionMessages(sessionId, (prev) =>
            applyFinalTextToMessages(prev, finalText, {
              status: typeof projection?.status === "string" ? projection.status : "done",
              id: `k-view-${seq}`,
            }),
          );
        }
      } catch {
        // 内核未装配/会话不存在：保持纯 chat:stream 行为（等价于关闭收敛）。
      }
    })();

    const off = api.on("kernel:push", (payload) => {
      if (disposed) return;
      const batch = (payload ?? {}) as { events?: unknown };
      if (!Array.isArray(batch.events)) return;
      for (const event of batch.events as KernelWireEvent[]) {
        if (event?.sessionId === sessionId) handle(event);
      }
    });

    return () => {
      disposed = true;
      try {
        off();
      } catch {
        // 注销失败不影响卸载
      }
    };
  }, [api, sessionId, enabled]);

  return { cursor };
}
