/**
 * 浏览器标签快照推送（从 index.ts 抽出）。
 *
 * switchSession 的返回值是「该会话自己的标签」：普通会话这组是空的，界面实际显示的是
 * 全局用户标签组（switchSession 内部已 showUserTabs()）。必须按当前可见组推快照，
 * 否则会先推一份空标签把界面清成搜索主页、等下一拍 listTabs 才恢复（Vibecoding 切会话闪搜索页）。
 * listTabs() 无参拿的是 activeSession 自己的组，普通会话为空会把标签栏清掉。
 */
import type { BrowserHost } from "./browserHost.js";

export function pushVisibleTabsSnapshot(
  browserHost: BrowserHost | null,
  push: (channel: string, payload: unknown) => void,
): void {
  if (!browserHost) return;
  const visibleSession = browserHost.visibleSessionId();
  push("browser:tabs", { tabs: browserHost.listTabs(visibleSession), visibleSession });
}
