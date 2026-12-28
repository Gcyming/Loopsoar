import {
  sanitizeBrowserState,
  type PersistedBrowserState,
} from "./browserSessionState.js";

export interface RestorableBrowserEntry {
  url: string;
  title: string;
  history: string[];
  index: number;
  navigating?: boolean;
  agentBound: boolean;
  pinned?: boolean;
  sessionId?: string;
  adapter: {
    navigate(url: string): Promise<{ url: string }>;
  };
}

export interface RestoreBrowserSessionOptions {
  restore: PersistedBrowserState;
  sessionId: string;
  userTabsSession: string;
  create(sessionId: string): { id: string; entry: RestorableBrowserEntry };
  defaultTitle(url: string, blank: boolean): string;
  setActive(id: string): void;
  applyOrder(): void;
  publish(): void;
}

/**
 * 恢复一个会话的标签骨架，再并行导航全部真实页面。
 *
 * 骨架和 activeId 必须在任何导航完成前一次定好；否则恢复期间每个 load/title 事件都会
 * 按「最后创建的标签」短暂落盘，用户会看到页面启动后突然跳回最左侧。
 */
export async function restoreBrowserSession(options: RestoreBrowserSessionOptions): Promise<void> {
  const safe = sanitizeBrowserState(options.restore);
  if (!safe) return;

  const ids: string[] = [];
  const pending: { entry: RestorableBrowserEntry; url: string }[] = [];
  for (const tab of safe.tabs) {
    const { id, entry } = options.create(options.sessionId);
    ids.push(id);
    const blank = tab.blank === true && tab.url === "";
    entry.title = tab.title ?? options.defaultTitle(tab.url, blank);
    entry.agentBound = tab.agentBound === true;
    entry.pinned = tab.pinned === true;
    if (options.sessionId !== options.userTabsSession) entry.sessionId = options.sessionId;
    else if (tab.sessionId) entry.sessionId = tab.sessionId;
    if (blank) {
      entry.history = [];
      entry.index = -1;
      continue;
    }
    entry.history = Array.isArray(tab.history) && tab.history.length > 0 ? tab.history.slice() : [tab.url];
    entry.index =
      typeof tab.index === "number"
        ? Math.max(0, Math.min(tab.index, entry.history.length - 1))
        : entry.history.length - 1;
    entry.navigating = true;
    pending.push({ entry, url: tab.url });
  }

  for (const { entry, url } of pending) entry.url = url;
  const active = ids[Math.max(0, Math.min(safe.activeIndex, ids.length - 1))];
  if (active) options.setActive(active);
  options.applyOrder();
  options.publish();

  await Promise.all(
    pending.map(async ({ entry, url }) => {
      try {
        const result = await entry.adapter.navigate(url);
        entry.url = result.url;
      } catch (err) {
        entry.url = url;
        console.warn(
          "[browser] 恢复页面失败，保留 URL 供刷新重试",
          url,
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        entry.navigating = false;
      }
    }),
  );
}
