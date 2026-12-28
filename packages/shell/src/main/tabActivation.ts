/** 标签激活：记录「上一个活动标签」，供下载空白页关闭后精确回到原标签。 */
export interface TabActivationGroup {
  activeId: string | null;
  previousActiveId: string | null;
}

export function activateTab(group: TabActivationGroup, id: string | null): void {
  if (group.activeId === id) return;
  group.previousActiveId = group.activeId;
  group.activeId = id;
}

/**
 * 关闭活动标签后该激活谁：
 *   1. 有 opener（从某个标签页里的链接打开）→ 回到原标签页；
 *   2. 否则取左侧相邻标签（用户 m02188：非母页跳转的网页关掉后统一回左边）；
 *   3. 没有左侧再取右侧；
 *   4. 都没有 → null（最后一个标签，交给起始页）。
 */
export function activeAfterClose(
  group: { tabs: Map<string, unknown>; activeId: string | null },
  tabId: string,
  openerId?: string,
  /** 关闭前的标签顺序快照（closingTab 已从 tabs 删除后仍能定位它原来的位置）。 */
  order?: readonly string[],
): string | null {
  if (openerId && openerId !== tabId && group.tabs.has(openerId)) return openerId;
  const ids = order ? [...order] : [...group.tabs.keys()];
  const index = ids.indexOf(tabId);
  if (index >= 0) {
    // 在关闭前的位置上：先向左找最近的存活标签，再向右找（跳过关闭期间一并消失的标签）。
    for (let i = index - 1; i >= 0; i--) {
      if (ids[i] !== tabId && group.tabs.has(ids[i])) return ids[i];
    }
    for (let i = index + 1; i < ids.length; i++) {
      if (ids[i] !== tabId && group.tabs.has(ids[i])) return ids[i];
    }
    return null;
  }
  // 没有顺序快照（旧调用方在删除后才算）：退回剩余标签里的第一个。
  return [...group.tabs.keys()][0] ?? null;
}
