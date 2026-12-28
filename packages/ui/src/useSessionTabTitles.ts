/**
 * 会话标签名接线（App.tsx 体量棘轮：组合根只留一行调用）。
 *
 * 为什么需要：主进程建的空白标签 title 恒为「新标签页」，而产品规则里空白标签就是
 * 一条会话的入口；不注入会话名，标签条永远看不出是哪条对话。
 */
import * as React from "react";
import { withSessionTabTitles } from "./sessionTabTitles.js";
import type { SessionMeta, TabState } from "./types.js";

export interface UseSessionTabTitlesOptions {
  /** 已按管理页规则覆盖过标题的用户标签。 */
  tabs: TabState[];
  /** 会话列表：首条消息生成标题、重命名后它变化 → 标签名自动重算。 */
  sessions: SessionMeta[];
  /** 当前会话 id（交给 useSessionTabBinding 维护绑定表）。 */
  currentSession?: string | null;
  /** 当前活动标签 id（同上）。 */
  activeTabId?: string | null;
}

/**
 * 给空白会话标签注入会话名；切会话/生成标题/重命名/绑定变更后自动重算。
 *
 * 绑定事实由 BrowserHost 持久化在 `TabState.sessionId`；本 hook 只在会话归属变化时触发
 * 主进程写回，标题直接读取同一份持久状态，不再维护一层会丢失的 React Map。
 */
export function useSessionTabTitles(options: UseSessionTabTitlesOptions): TabState[] {
  const { tabs, sessions, activeTabId } = options;
  return React.useMemo(
    () =>
      withSessionTabTitles(
        tabs,
        // 主进程 push 到 UI 前，当前活动标签可用 currentSession 兜底避免一帧闪回旧标题。
        (tab) => tab.sessionId ?? (tab.id === activeTabId && options.currentSession ? options.currentSession : undefined),
        (sessionId) => sessions.find((item) => item.id === sessionId)?.title,
      ),
    [tabs, activeTabId, options.currentSession, sessions],
  );
}
