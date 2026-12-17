/**
 * vibecoding 会话标签标题：把「会话名」注入空白标签页的显示名。
 *
 * 为什么需要这层纯函数：主进程建的空白标签 title 恒为「新标签页」（browserHost 的
 * TabEntry 初值），它是**会话入口**而不是网页；标签条若只按 url/pageKind 判断，
 * 会话进行中始终显示默认名，用户无法从标签条分辨是哪条对话。
 * 抽成纯函数是为了能单测（App.tsx 有体量棘轮，不适合在这里堆逻辑）。
 */
import type { TabState } from "./types.js";

/** 标签页 → 所属会话 id 的查询（App 用 tabSessionRef 提供）。 */
export type TabSessionLookup = (tabId: string) => string | undefined;
/** 会话 id → 显示名（App 用 sessions 列表提供；空串/undefined 视为没有名字）。 */
export type SessionTitleLookup = (sessionId: string) => string | undefined;

/**
 * 只改写「空白会话标签」：无 URL、无管理页类型、非 Agent 绑定。
 *
 * 为什么排除 agentBound：Agent 工作区标签由折叠 chip 展示，标题语义是页面而非会话，
 * 覆盖成会话名会让「Agent 打开的网页」看起来像对话。
 * 为什么排除有 url / pageKind 的标签：网页标题与管理页名是权威显示名，不能被会话名顶掉。
 * 其余（含没有绑定会话的纯空白页）原样返回，标签条继续显示「新建标签页」。
 */
export function withSessionTabTitles(
  tabs: readonly TabState[],
  lookupSession: TabSessionLookup,
  lookupTitle: SessionTitleLookup,
): TabState[] {
  let changed = false;
  const next = tabs.map((tab) => {
    if (tab.url || tab.pageKind || tab.agentBound) return tab;
    const sessionId = lookupSession(tab.id);
    if (!sessionId) return tab;
    const title = (lookupTitle(sessionId) ?? "").trim();
    if (!title) return tab;
    // 已是同一个会话名：保持引用不变，避免每帧重渲染标签条。
    if (tab.sessionTitle === title && tab.title === title) return tab;
    changed = true;
    return { ...tab, sessionTitle: title, title };
  });
  return changed ? next : (tabs as TabState[]);
}
