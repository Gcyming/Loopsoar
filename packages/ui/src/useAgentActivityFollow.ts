/**
 * Agent 浏览器活动跟随（从 App 抽出）。
 *
 * 主进程在每个 browser_* 工具执行前后 push "chrome:agentActivity"；这里按会话计数
 * （只为当前会话亮灯），并在当前会话开始操作时把可见标签切回主进程的活动标签——
 * 用户手动切走了标签，Agent 仍能操作到正确页面上。
 */
import { useEffect, useRef } from "react";
import type { LoopsoarAPI } from "./types.js";

export interface AgentActivityFollowOptions {
  api: LoopsoarAPI | null;
  miniWindow: boolean;
  sessionIdRef: { current: string };
  activeTabIdRef: { current: string | null };
}

export function useAgentActivityFollow({
  api,
  miniWindow,
  sessionIdRef,
  activeTabIdRef,
}: AgentActivityFollowOptions): void {
  const agentActivityRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (!api || miniWindow) return;
    return api.on("chrome:agentActivity", (payload) => {
      const p = payload as { sessionId?: string; tool?: string; phase?: string };
      const sid = p.sessionId;
      if (!sid) return;
      const counts = agentActivityRef.current;
      const next = Math.max(0, (counts.get(sid) ?? 0) + (p.phase === "start" ? 1 : -1));
      if (next === 0) counts.delete(sid);
      else counts.set(sid, next);
      const mine = sid === (sessionIdRef.current || null);
      if (mine && p.phase === "start") {
        // 跟随宿主的活动标签：用户手动切走了标签时，把它切回 Agent 正在操作的那一个
        void api.browser
          .listTabs()
          .then((result) => {
            const active = (result.tabs ?? []).find((tab) => tab.active);
            if (active && active.id !== activeTabIdRef.current) {
              return api.browser.selectTab({ tabId: active.id });
            }
            return null;
          })
          .catch(() => undefined);
      }
    });
  }, [api, miniWindow, sessionIdRef, activeTabIdRef]);
}
