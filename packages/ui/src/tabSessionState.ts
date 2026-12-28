/**
 * 当前活动标签应显示的会话状态。
 *
 * 标签与会话的关系由 BrowserHost 持久化在 TabState.sessionId 上；UI 不再维护第二份 Map。
 */
import type { TabState } from "./types.js";

export type ActiveTabSessionResolution =
  | { kind: "unknown" }
  | { kind: "draft" }
  | { kind: "session"; sessionId: string };

export function resolveActiveTabSession(tab: TabState | null | undefined): ActiveTabSessionResolution {
  // tabs 快照还没到：保持现状，不能把当前会话误判成草稿。
  if (!tab) return { kind: "unknown" };
  const sessionId = typeof tab.sessionId === "string" ? tab.sessionId.trim() : "";
  if (sessionId) return { kind: "session", sessionId };
  // 已知标签但没有会话归属（空白页或用户自己导航过的网页）就是独立草稿：
  // 不能沿用上一个标签的当前会话，否则页面与对话会交叉污染。
  return { kind: "draft" };
}

/** 尚未建会话的草稿标签按标签 id 隔离输入框内容；tabId 由宿主单调递增、不复用。 */
export function tabInputDraftKey(tabId: string): string {
  return `tab:${tabId}`;
}

/** 输入草稿键：已有会话跟会话走；未建会话的草稿跟标签走。 */
export function inputDraftKey(sessionId: string | null | undefined, tabId: string | null | undefined): string | null {
  const sid = typeof sessionId === "string" ? sessionId.trim() : "";
  if (sid) return sid;
  const tid = typeof tabId === "string" ? tabId.trim() : "";
  return tid ? tabInputDraftKey(tid) : null;
}
