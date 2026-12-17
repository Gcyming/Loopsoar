/**
 * 会话标签名接线（App.tsx 体量棘轮：组合根只留一行调用）。
 *
 * 为什么需要：主进程建的空白标签 title 恒为「新标签页」，而产品规则里空白标签就是
 * 一条会话的入口；不注入会话名，标签条永远看不出是哪条对话。
 */
import * as React from "react";
import { withSessionTabTitles } from "./sessionTabTitles.js";
import { useSessionTabBinding } from "./useSessionTabBinding.js";
import type { SessionMeta, TabState } from "./types.js";

export interface UseSessionTabTitlesOptions {
  /** 已按管理页规则覆盖过标题的用户标签。 */
  tabs: TabState[];
  /** tabId → sessionId（App 的 tabSessionRef）。 */
  tabSessionRef: { current: Map<string, string> };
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
 * 绑定表由本 hook 顺带维护（用户 m04134：「标签页名要得是会话名，现在一直是新建标签页」）。
 * 为什么绑定必须在这里写：`tabSessionRef` 是 ref，`map.set()` 不会触发重渲染，而组合根
 * 也不会因为「映射变了」重渲染——所以写入方与读取方必须待在同一个 hook 里，靠它返回的
 * 自增计数做记忆化失效，标签条才会真的换名字。
 */
export function useSessionTabTitles(options: UseSessionTabTitlesOptions): TabState[] {
  const { tabs, tabSessionRef, sessions } = options;
  const tick = useSessionTabBinding({
    currentSession: options.currentSession ?? null,
    activeTabId: options.activeTabId ?? null,
    tabSessionRef,
  });
  return React.useMemo(
    () =>
      withSessionTabTitles(
        tabs,
        (tabId) => tabSessionRef.current.get(tabId),
        (sessionId) => sessions.find((item) => item.id === sessionId)?.title,
      ),
    // tick 故意放进依赖：它唯一的作用就是让 ref 的变更参与记忆化失效判定。
    [tabs, tabSessionRef, sessions, tick],
  );
}
