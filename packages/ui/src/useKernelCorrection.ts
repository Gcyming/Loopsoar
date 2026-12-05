/**
 * 桌面接线：把"内核权威收敛"接进 per-session 消息缓存，并在需要时重拉历史。
 *
 * 为什么单独成 hook：App.tsx 有体量棘轮（只降不升），接线细节留在这里，
 * 组合根只保留一行调用。行为等价于：
 *   useKernelAuthority({ ..., onResync: () => chat.history() → restoreMessages });
 */
import * as React from "react";
import type { ChatMessage } from "./chatStreamState.js";
import { restoreMessages } from "./chatStreamState.js";
import { nextId } from "./ids.js";
import { useKernelAuthority, type KernelAuthorityApi } from "./useKernelAuthority.js";

export interface UseKernelCorrectionOptions {
  api: KernelAuthorityApi | null;
  sessionId: string;
  updateSessionMessages: (sessionId: string, updater: (prev: ChatMessage[]) => ChatMessage[]) => void;
  /** 当前会话 id 的实时引用（重拉回来时可能已经切走了）。 */
  sessionIdRef: { current: string };
  /** 拉历史的实现（默认 api.chat.history；测试可注入）。 */
  fetchHistory?: () => Promise<{ session: { messages: import("./types.js").ChatHistoryMessage[] } | null } | null>;
  enabled?: boolean;
}

export function useKernelCorrection(options: UseKernelCorrectionOptions): void {
  const { api, sessionId, updateSessionMessages, sessionIdRef, fetchHistory, enabled = true } = options;
  // fetchHistory 每次渲染可能是新函数：放 ref，避免重订阅。
  const fetchRef = React.useRef(fetchHistory);
  fetchRef.current = fetchHistory;

  useKernelAuthority({
    api,
    sessionId,
    updateSessionMessages,
    enabled,
    onResync: () => {
      const load = fetchRef.current ?? (() => api!.chat.history());
      void load()
        .then((history) => {
          const session = history?.session;
          if (!session) return;
          const sid = sessionIdRef.current;
          if (!sid) return;
          // 提到局部常量：闭包里再读 history.session 会丢收窄。
          updateSessionMessages(sid, () => restoreMessages(session.messages, nextId));
        })
        .catch(() => undefined);
    },
  });
}
