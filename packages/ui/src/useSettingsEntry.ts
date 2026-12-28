/**
 * 设置入口与主进程界面事件的接线（从 App 抽出，避免组合根继续膨胀）。
 */
import * as React from "react";
import { dismissAllPopovers } from "./popover.js";
import { useShellUiEvents } from "./useShellUiEvents.js";
import type { LoopsoarAPI } from "./types.js";

export function useSettingsEntry(options: {
  api: LoopsoarAPI | null;
  /** 常规入口：在管理标签中打开【设置】并定位分区。 */
  openPage: (kind: "settings", section?: string) => void;
  /** E2E `?e2e=settings` 深链仍走整页模态兜底。 */
  legacySettings?: boolean;
  setSection: (section: string) => void;
  setOpen: (open: boolean) => void;
  setInput: React.Dispatch<React.SetStateAction<string>>;
}): (section?: string) => void {
  const { api, openPage, legacySettings = false, setSection, setOpen, setInput } = options;
  const openSettings = React.useCallback(
    (section?: string): void => {
      // 进入设置属于「切换界面」：任何展开中的列表/浮层（含 Composer 权限菜单）先收起。
      dismissAllPopovers();
      if (legacySettings) {
        setSection(section ?? "general");
        setOpen(true);
        return;
      }
      // 常规设置是新标签页里的管理页（与历史/下载/收藏一致），不再用整窗模态压住网页。
      openPage("settings", section ?? "general");
    },
    [legacySettings, openPage, setOpen, setSection],
  );
  const appendComposer = React.useCallback(
    (text: string): void => {
      setInput((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${text}` : text));
    },
    [setInput],
  );
  useShellUiEvents({ api, openSettings, appendComposer });
  return openSettings;
}
