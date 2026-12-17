/**
 * 重进续读接线：把内核事件重放成「进行中的那一轮」，并继续逐字流入。
 *
 * 为什么单独成 hook：App.tsx 有体量棘轮（只降不升），接线细节留在这里，组合根只保留一行调用。
 *
 * 行为：
 *   · 挂载（或切到某会话）时从 cursor 0 拉一次事件窗口，规划出最后一轮：
 *     用户原文 + 已生成的助手正文 + 是否仍在跑；合并进 per-session 缓存（不整表覆盖）；
 *   · 之后订阅 kernel:push：assistant/delta 增量追加到同一条助手消息，
 *     turn/end 用权威全文收尾；
 *   · seq 跳号（日志被裁）→ 用 kernel.view 投影重建一次（只在必要时）。
 * 所有合并规则都在 kernelReplayMerge.ts（纯函数、可单测）。
 */
import * as React from "react";
import type { ChatMessage } from "./chatStreamState.js";
import {
  appendKernelDelta,
  mergeKernelReplay,
  planKernelReplay,
  type KernelReplay,
} from "./kernelReplayMerge.js";
import { applyFinalTextToMessages, materializeFromProjection, type KernelWireEvent } from "./kernelStreamState.js";

/** 只依赖用到的方法（不 import 整个 LoopsoarAPI 形状，便于单测注入替身）。 */
export interface KernelResumeApi {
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

export interface UseKernelResumeOptions {
  api: KernelResumeApi | null;
  sessionId: string;
  updateSessionMessages: (sessionId: string, updater: (prev: ChatMessage[]) => ChatMessage[]) => void;
  /** 打字机序号来源（与 chat:stream 共用，App 传 tailSeqRef）。 */
  tailSeqRef?: { current: number };
  enabled?: boolean;
}

export function useKernelResume(options: UseKernelResumeOptions): void {
  const { api, sessionId, updateSessionMessages, tailSeqRef, enabled = true } = options;
  // 回调可能每次渲染都变：放 ref，避免反复重订阅（重订阅会丢掉中间事件）。
  const handlers = React.useRef({ updateSessionMessages, tailSeqRef });
  handlers.current = { updateSessionMessages, tailSeqRef };

  React.useEffect(() => {
    if (!api || !sessionId || !enabled) return;
    let disposed = false;
    /** 已消费的最大 seq；缺口判定以此为准。 */
    let cursor = 0;
    let resynced = false;
    /**
     * 本轮内核累计正文（turn/start 清零，每个 delta 累加）。
     * 用于与 chat:stream 去重：两条通道合批粒度不同，只比「尾部」会漏判。
     */
    let kernelText = "";

    const write = (updater: (prev: ChatMessage[]) => ChatMessage[]): void => {
      handlers.current.updateSessionMessages(sessionId, updater);
    };

    /** 缺口的唯一补救：投影重建（只做一次，避免抖动时反复重放）。 */
    const resync = async (): Promise<void> => {
      if (resynced) return;
      resynced = true;
      try {
        const view = await api.kernel.view({ sessionId });
        if (disposed) return;
        const projection = (view?.ok ? view.view : null) as Parameters<typeof materializeFromProjection>[0] | null;
        if (!projection) return;
        const rebuilt = materializeFromProjection(projection);
        const replay: KernelReplay = {
          userText: "",
          text: rebuilt.messages[0]?.text ?? "",
          running: rebuilt.running,
          startedAt: 0,
          lastSeq: rebuilt.cursor,
        };
        cursor = Math.max(cursor, rebuilt.cursor);
        kernelText = replay.text;
        write((prev) => mergeKernelReplay(prev, replay));
      } catch {
        // 重拉失败：保留现有增量，等下一次 gap 或用户刷新。
      }
    };

    const handle = (event: KernelWireEvent): void => {
      if (typeof event.seq !== "number") return;
      if (event.seq <= cursor) return; // 重复投递：幂等跳过
      const gap = cursor > 0 && event.seq > cursor + 1;
      cursor = event.seq;
      if (gap) void resync();
      if (event.type === "turn/start") {
        kernelText = "";
        return;
      }
      if (event.type === "assistant/delta") {
        const text = (event.data as { text?: unknown } | null)?.text;
        if (typeof text === "string" && text) {
          kernelText += text;
          const ref = handlers.current.tailSeqRef;
          const tailSeq = ref ? ++ref.current : undefined;
          write((prev) =>
            appendKernelDelta(prev, text, { known: kernelText, ...(tailSeq !== undefined ? { tailSeq } : {}) }),
          );
        }
        return;
      }
      if (event.type === "turn/end") {
        const data = (event.data ?? {}) as { status?: unknown; finalText?: unknown; reason?: unknown };
        const finalText = typeof data.finalText === "string" ? data.finalText : "";
        if (!finalText) return;
        write((prev) =>
          applyFinalTextToMessages(prev, finalText, {
            status: typeof data.status === "string" ? data.status : "done",
            reason: typeof data.reason === "string" ? data.reason : "",
            id: `k-resume-final-${event.seq}`,
            createdAt: event.ts,
          }),
        );
      }
    };

    void (async () => {
      try {
        const initial = await api.kernel.events({ cursor: 0, sessionId, limit: 2000 });
        if (disposed) return;
        if (initial?.needsResync) {
          await resync();
          return;
        }
        const events = Array.isArray(initial?.events) ? initial.events : [];
        const replay = planKernelReplay(events);
        if (replay) {
          kernelText = replay.text;
          write((prev) => mergeKernelReplay(prev, replay));
        }
        // 游标推到服务端最新：之后只接增量，不重复重放刚拉过的部分。
        const latest = typeof initial?.lastSeq === "number" ? initial.lastSeq : 0;
        cursor = Math.max(cursor, latest, replay?.lastSeq ?? 0);
      } catch {
        // 内核未装配/会话不存在：保持纯 chat:stream 行为。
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
}
