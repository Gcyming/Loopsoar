/**
 * 「当前活动标签 ↔ 当前会话」绑定接线（App.tsx 有体量棘轮：组合根只留一行调用）。
 *
 * 为什么需要（用户 m04134）：
 *   「vibecoding 模式下，顶部的标签页名要得是会话名，现在一直是"新建标签页"这个默认名字。」
 *
 * 根因不是标签条不会算，而是**绑定关系从来没被写过**：tabSessionRef 只在
 * `ensureSessionForSend`（发送首条消息）里写一次，而「打开已有会话」这条最常见的路径
 * 根本不经过那里；再加上 ref 的写入不会触发重渲染，标签条读到的永远是旧映射。
 *
 * 这里补上两件事：
 *   ① 用**响应式**的事实（当前会话 + 活动标签）反推绑定，不再依赖某条散落的分支去写；
 *   ② 把 ref 的变更翻译成一个自增计数，否则 React 完全看不见 ref 变了。
 */
import * as React from "react";

/**
 * 纯函数版绑定：只有在两个 id 都存在、且映射确实不同时才写。
 *
 * 返回 true = **调用方需要重渲染**（React 看不见 Map 的变化，必须由调用方制造一次状态更新）；
 * 返回 false = 无需动作。
 *
 * 语义刻意保守：草稿态（sessionId 为空）**不清除**旧绑定 ——
 * 否则「新建标签页 → 还没发消息」的空档会把上一个会话的标签名抹掉。
 */
export function bindTabSession(map: Map<string, string>, tabId: string, sessionId: string): boolean {
  if (!tabId || !sessionId) return false;
  if (map.get(tabId) === sessionId) return false;
  map.set(tabId, sessionId);
  return true;
}

export interface UseSessionTabBindingOptions {
  /** 当前会话 id（空串 / null = 草稿态）。 */
  currentSession: string | null;
  /** 当前活动标签 id。 */
  activeTabId: string | null;
  /** tabId → sessionId 映射表（App 的 tabSessionRef）。 */
  tabSessionRef: { current: Map<string, string> };
}

/** 维护绑定并返回「绑定变更计数」（喂给 useSessionTabTitles 的记忆化依赖）。 */
export function useSessionTabBinding(options: UseSessionTabBindingOptions): number {
  const { currentSession, activeTabId, tabSessionRef } = options;
  const [tick, setTick] = React.useState(0);
  React.useEffect(() => {
    const changed = bindTabSession(tabSessionRef.current, activeTabId ?? "", currentSession ?? "");
    if (changed) setTick((value) => value + 1);
  }, [currentSession, activeTabId, tabSessionRef]);
  return tick;
}
