/**
 * 浏览器工具栏浮层渲染层（独立子窗口）。
 *
 * 为什么需要独立窗口：主窗口里的 DOM 永远在原生 WebContentsView 之下，任何浮层都会被网页遮挡；
 * 主进程用 `ui:openPopover` 起一个跟随主窗口的透明子 BrowserWindow，加载本文件
 * （`index.html?popover=<kind>&lang=<lang>`），浮层因此天然浮在网页之上。
 *
 * 职责边界：
 *   · 只负责「渲染预览 + 采集用户动作」：数据自己经 preload 现有域拉取
 *     （bookmarks.list / browser.history / browser.downloads），不订阅事件、不碰 Node；
 *   · 动作统一走 `api.ui.popoverAction({action,payload})`；主进程 domain 会**先转发给主窗口、
 *     再关闭浮层**（见 shell/src/main/domains/chromePopover.ts）。因此这里不能先 await closePopover：
 *     主进程 close() 会直接 win.close() 销毁本渲染进程，动作就发不出去了；改为「先发动作消息，
 *     紧接着补一次 closePopover（幂等）兜底旧实现」。
 *     动作名：navigate=主窗口导航；openPage=打开整页管理 ChromePage；savePage=保存当前页；
 *   · 下载条目操作沿用 api.browser.downloadAction（与主窗口下载面板同一套动作）。
 *
 * 窗口尺寸/位置/悬停进出/失焦关闭由主进程 chromePopover.ts 负责；本层只铺满窗口。
 */
import * as React from "react";
import { Icon } from "./Icon.js";
import DownloadIcon from "./DownloadIcon.js";
import HoverMarquee from "./HoverMarquee.js";
import RowContextMenu, { type RowMenuItem } from "./RowContextMenu.js";
import { useLoopsoarApi } from "./useLoopsoarApi.js";
import { getLanguage, setLanguage, useT } from "./i18n.js";
import TranslationPopover from "./TranslationPopover.js";
import { usePopoverAutoHeight } from "./usePopoverAutoHeight.js";
import { isVisibleTaskSession } from "./agentWorkspace.js";
import type { BookmarkItem, ChromePopoverKind, DownloadItem, HistoryEntry, TabState } from "./types.js";

export interface PopoverAppProps {
  kind: ChromePopoverKind;
}

/**
 * 浮层窗口是独立文档：语言由主进程通过 URL `?lang=` 直接传入（不必等 App 的偏好异步加载），
 * 在模块加载阶段同步设置，避免首帧中文闪烁。
 */
const SEARCH_PARAMS = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const LANG_PARAM = SEARCH_PARAMS.get("lang");
if (LANG_PARAM === "zh-CN" || LANG_PARAM === "en-US") setLanguage(LANG_PARAM);

/** tabmenu：主进程把被右键的标签 id 写进 URL（浮层是独立文档，不能读主窗口 state）。 */
const TAB_MENU_TARGET = SEARCH_PARAMS.get("tabId");
/** translation：主窗口打开浮层时传入的待翻译页面（含 tabId），浮层自己确认检测并发起翻译。 */
const TRANSLATION_TARGET_URL = SEARCH_PARAMS.get("url") ?? "";

/**
 * 浮层窗口透明背景（CSS 里 html[data-popover] 兜底，这里同步打标避免首帧白底闪烁）。
 *
 * 必须只在浮层窗口（?popover=）打标：主窗口也会 import 本模块（main.tsx 静态引入），
 * 若无条件给 <html> 打上 data-popover，主窗口整页都会命中 `[data-popover]` 选择器，
 * usePopover 的「点击列表外收起」会把**任何点击**都当成点在浮层内部 → 所有菜单都收不起来
 * （用户 2026-11-10 报障「一个都收不起来」的根因）。
 */
if (typeof document !== "undefined" && SEARCH_PARAMS.has("popover")) {
  document.documentElement.dataset.popover = "1";
}

/** 预览条数上限（限条数 + 底部「查看更多」）。 */
const BOOKMARK_PREVIEW = 8;
const HISTORY_PREVIEW = 8;
const DOWNLOAD_PREVIEW = 5;

const POPOVER_KINDS: ChromePopoverKind[] = ["more", "bookmarks", "history", "downloads", "workspaces", "workspace", "tabmenu", "translation"];

/**
 * 一个 Agent 工作区的多个网页合并成**单独一项**（用户要求）：点它进入该工作区并落到组内当前页，
 * 不再把每个网页铺成一堆「Agent 工作区 · url」。
 */
interface SwitcherWorkspace {
  sessionId: string;
  /** 组内全部网页（用来搜索与计数）。 */
  tabs: TabState[];
  /** 组内当前活动页（没有 active 标记时取第一条）。 */
  current: TabState;
  /** 这一组是否正显示在屏幕上。 */
  isVisible: boolean;
}

/** 统一任务工作区：每个已绑定浏览器的 Agent 会话是一个任务，页面折叠在任务下面。 */
interface AgentWorkspaceTask {
  sessionId: string;
  tabs: TabState[];
  title: string;
  isVisible: boolean;
}

/** 「最近关闭」条目（主进程内存栈，最多 20 条）。 */
interface ClosedTabItem {
  url: string;
  title: string;
  sessionId: string;
  closedAt: number;
  agentBound: boolean;
}

function isPopoverKind(value: unknown): value is ChromePopoverKind {
  return typeof value === "string" && POPOVER_KINDS.includes(value as ChromePopoverKind);
}

/** 下载状态文案：文件被删除 > 异常原因 > 基础状态。 */
function downloadStatusText(item: DownloadItem, tr: (key: string, vars?: Record<string, string | number>) => string): string {
  if (item.missing) return tr("chromePage.downloads.deleted");
  if (item.reason === "cancelled") return tr("chromePage.downloads.cancelledByUser");
  if (item.reason === "permission") return tr("chromePage.downloads.permission");
  if (item.reason === "app-closed") return tr("chromePage.downloads.appClosed");
  if (item.reason === "stale") return tr("chromePage.downloads.stale");
  if (item.state === "interrupted") return tr("chromePage.downloads.failedReason");
  return tr(downloadStateKey(item.state));
}

/** 下载状态文案 key（interrupted = 中断/失败）。 */
function downloadStateKey(state: DownloadItem["state"]): string {
  if (state === "completed") return "browser.downloadCompleted";
  if (state === "cancelled") return "browser.downloadCancelled";
  if (state === "interrupted") return "browser.popover.downloadInterrupted";
  return "browser.downloadFailed";
}

function formatTime(at: number | undefined, lang: "zh-CN" | "en-US"): string {
  if (!at) return "";
  try {
    return new Date(at).toLocaleTimeString(lang === "en-US" ? "en-US" : "zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

/**
 * 长文本单元格：实现已抽到 HoverMarquee（模型菜单也用它，避免两份行为漂移）。
 * 这里保留薄包装只为让调用点继续写 `<MarqueeText className="chrome-pop-label" …/>`。
 */
function MarqueeText(props: {
  text: string;
  className?: string;
  title?: string;
  style?: React.CSSProperties;
}): React.ReactElement {
  return <HoverMarquee {...props} triggerSelector=".chrome-pop-item" />;
}

export default function PopoverApp({ kind: kindProp }: PopoverAppProps): React.ReactElement {
  // 兜底：浮层窗口不显示启动面板（入口已移除，这里防止未来入口调整后回归）。
  React.useEffect(() => {
    document.getElementById("boot-splash")?.remove();
    // 首帧骨架只负责「点开立即有反馈」：React 挂载后交给真实内容。
    document.getElementById("popover-skeleton")?.remove();
    delete document.documentElement.dataset.popoverLoading;
  }, []);
  const tr = useT();
  const api = useLoopsoarApi();
  // 主进程通过 props 传 kind；也兼容直接读 URL（便于手搓调试）
  const kindFromUrl = SEARCH_PARAMS.get("popover");
  const kind: ChromePopoverKind = isPopoverKind(kindProp)
    ? kindProp
    : isPopoverKind(kindFromUrl)
      ? kindFromUrl
      : "more";
  const lang = getLanguage();

  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const cardRef = React.useRef<HTMLDivElement | null>(null);
  const [bookmarks, setBookmarks] = React.useState<BookmarkItem[] | null>(null);
  const [history, setHistory] = React.useState<HistoryEntry[] | null>(null);
  const [downloads, setDownloads] = React.useState<DownloadItem[] | null>(null);
  const [workspaceTasks, setWorkspaceTasks] = React.useState<AgentWorkspaceTask[] | null>(null);
  const [workspaceVisibleSession, setWorkspaceVisibleSession] = React.useState("");
  const [expandedWorkspaces, setExpandedWorkspaces] = React.useState<Set<string>>(() => new Set());
  const [switcherUserTabs, setSwitcherUserTabs] = React.useState<TabState[] | null>(null);
  const [switcherWorkspaces, setSwitcherWorkspaces] = React.useState<SwitcherWorkspace[] | null>(null);
  const [switcherClosed, setSwitcherClosed] = React.useState<ClosedTabItem[] | null>(null);
  const [switcherVisibleSession, setSwitcherVisibleSession] = React.useState<string | null>(null);
  const [switcherUserSession, setSwitcherUserSession] = React.useState<string | null>(null);
  const [switcherQuery, setSwitcherQuery] = React.useState("");
  const switcherSearchRef = React.useRef<HTMLInputElement | null>(null);
  const [tabMenuTabs, setTabMenuTabs] = React.useState<TabState[] | null>(null);
  const [error, setError] = React.useState("");
  const [rowMenu, setRowMenu] = React.useState<
    | { kind: "download"; x: number; y: number; item: DownloadItem }
    | { kind: "history"; x: number; y: number; item: HistoryEntry }
    | { kind: "bookmark"; x: number; y: number; item: BookmarkItem }
    | null
  >(null);

  const contentReady = Boolean(error)
    || kind === "more"
    || kind === "translation"
    || (kind === "tabmenu" && tabMenuTabs !== null)
    || (kind === "bookmarks" && bookmarks !== null)
    || (kind === "history" && history !== null)
    || (kind === "downloads" && downloads !== null)
    || (kind === "workspace" && workspaceTasks !== null)
    || (kind === "workspaces" && switcherUserTabs !== null && switcherClosed !== null);
  usePopoverAutoHeight(cardRef, api, contentReady && kind !== "translation");

  /* ------------------------------ 数据拉取 ------------------------------ */

  /** 下载列表刷新（条目操作后保持浮层不关，直接刷新数据）。 */
  const refreshDownloads = React.useCallback(async (): Promise<void> => {
    try {
      const result = await api?.browser.downloads();
      setDownloads(result?.downloads ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api]);

  /** 下载列表实时刷新：小窗打开期间进度条要跟着动（否则只能重开才更新）。 */
  React.useEffect(() => {
    if (kind !== "downloads") return;
    try {
      return api?.on("browser:downloads", () => {
        void refreshDownloads();
      });
    } catch {
      return undefined;
    }
  }, [api, kind, refreshDownloads]);

  /** 拉取当前浮层数据：首次挂载 + 窗口被复用后重新显示都会调用。 */
  const loadData = React.useCallback(async (): Promise<void> => {
    setError("");
    try {
      if (kind === "bookmarks") {
        const result = await api?.bookmarks.list();
        setBookmarks(result?.bookmarks ?? []);
      } else if (kind === "history") {
        const result = await api?.browser.history({});
        setHistory(result?.entries ?? []);
      } else if (kind === "downloads") {
        const result = await api?.browser.downloads();
        setDownloads(result?.downloads ?? []);
      } else if (kind === "workspace") {
        const [tasksResult, sessionsResult] = await Promise.all([
          api?.browser.listTasks(),
          api?.chat.sessions(),
        ]);
        const titles = new Map((sessionsResult?.sessions ?? []).map((session) => [session.id, session.title]));
        const visible = tasksResult?.visibleSession ?? "";
        const tasks: AgentWorkspaceTask[] = (tasksResult?.tasks ?? [])
          .map((task) => {
            const tabs = task.tabs.filter((tab) => tab.agentBound === true);
            const current = tabs.find((tab) => tab.active) ?? tabs[0];
            return {
              sessionId: task.sessionId,
              tabs,
              title: titles.get(task.sessionId)?.trim() || current?.sessionTitle || current?.title || (getLanguage() === "en-US" ? "Task workspace" : "任务工作区"),
              isVisible: task.sessionId === visible,
            };
          })
          .filter((task) => task.tabs.length > 0);
        setWorkspaceVisibleSession(visible);
        setWorkspaceTasks(tasks);
        // 默认展开正在使用的任务，否则展开第一个；刷新时保留用户此前的手动展开状态。
        setExpandedWorkspaces((previous) => {
          if (previous.size > 0) return previous;
          const initial = tasks.find((task) => task.isVisible)?.sessionId ?? tasks[0]?.sessionId;
          return initial ? new Set([initial]) : new Set();
        });
      } else if (kind === "tabmenu") {
        // 标签右键菜单独立渲染：不隐藏网页、不截图，所以不会造成页面冻结/闪烁。
        const result = await api?.browser.listTabs();
        setTabMenuTabs(result?.tabs ?? []);
      } else if (kind === "workspaces") {
        const [tabsResult, tasksResult, closedResult] = await Promise.all([
          api?.browser.listTabs(),
          api?.browser.listTasks(),
          api?.browser.listClosedTabs(),
        ]);
        const visibleSession = tasksResult?.visibleSession ?? tabsResult?.visibleSession ?? null;
        setSwitcherVisibleSession(visibleSession);
        setSwitcherUserSession(tasksResult?.userSession ?? null);
        // 普通标签：优先取「全局用户标签组」的完整列表（当前正看着 Agent 工作区时 listTabs 只有那几页）。
        const userTabs = tasksResult?.userTabs ?? (tabsResult?.tabs ?? []).filter((tab) => tab.agentBound !== true);
        setSwitcherUserTabs(userTabs);
        // 每个任务合并成一项：组内 active 页作为代表，整组参与搜索。
        setSwitcherWorkspaces(
          (tasksResult?.tasks ?? []).map((task) => ({
            sessionId: task.sessionId,
            tabs: task.tabs,
            current: task.tabs.find((tab) => tab.active) ?? task.tabs[0],
            isVisible: task.sessionId === visibleSession,
          })),
        );
        setSwitcherClosed(closedResult?.tabs ?? []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api, kind]);

  React.useEffect(() => {
    void loadData();
  }, [loadData]);

  // 浮层窗口按 kind 复用（关闭只 hide）：再次显示时从 hidden 变 visible，刷新一次数据，
  // 避免看到上一次打开时的旧列表/旧进度。
  React.useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState === "visible") void loadData();
    };
    document.addEventListener("visibilitychange", onVisibility);
    // 隐藏窗口被 show 时 Chromium 不一定派发 visibilitychange（取决于窗口状态），
    // focus 是更稳的兜底：显示即刷新，点进菜单再刷新一次也无副作用。
    window.addEventListener("focus", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onVisibility);
    };
  }, [loadData]);

  /* ------------------------------ 动作协议 ------------------------------ */

  /**
   * 发动作：主进程 ui:popoverAction 会「先 push 给主窗口、再关闭浮层」，所以先发动作；
   * closePopover 紧跟着发（幂等兜底：旧主进程若没在动作里关窗口，这里补一刀）。
   * 注意不要 await closePopover —— 它会销毁本渲染进程，后续动作就丢了。
   */
  const dispatch = React.useCallback(
    (action: string, payload?: unknown): void => {
      const ui = api?.ui;
      if (!ui) return;
      void ui
        .popoverAction({ action, ...(payload === undefined ? {} : { payload }) })
        .catch(() => {
          // 主进程未接线/窗口随即销毁：静默
        });
      void ui.closePopover().catch(() => {});
    },
    [api],
  );

  const navigate = (url: string): void => {
    void dispatch("navigate", { url });
  };
  const openPage = (pageKind: "history" | "downloads" | "bookmarks" | "settings" | "passwords"): void => {
    void dispatch("openPage", { kind: pageKind });
  };
  /** 更多菜单里的列表项：原地把小浮层切换成对应列表（整页由列表底部「查看更多」进入）。 */
  const switchTo = (next: ChromePopoverKind): void => {
    void api?.ui?.popoverAction({ action: "switchPopover", payload: { kind: next } }).catch(() => {});
  };

  const copyText = (text: string): void => {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  };

  const openInNewTab = (url: string): void => {
    void api?.browser.newTab({ url }).then(() => void api?.ui?.closePopover()).catch(() => undefined);
  };

  const openInNewWindow = (url: string): void => {
    const open = api?.ui?.openBrowserWindow;
    if (typeof open !== "function") {
      navigate(url);
      return;
    }
    void open({ url }).catch(() => undefined);
    void api?.ui?.closePopover().catch(() => undefined);
  };

  const removeHistoryEntry = (entry: HistoryEntry): void => {
    void api?.browser.historyRemove({ urls: [entry.url] }).then(() => void loadData()).catch(() => undefined);
  };

  const removeBookmarkEntry = (item: BookmarkItem): void => {
    void api?.bookmarks.remove({ id: item.id }).then(() => void loadData()).catch(() => undefined);
  };

  const runDownloadAction = (
    item: DownloadItem,
    action: "cancel" | "open" | "showInFolder" | "remove" | "deleteFile" | "start" | "alwaysOpen" | "retry",
  ): void => {
    void api?.browser.downloadAction({ id: item.id, action }).then(() => void refreshDownloads()).catch(() => undefined);
  };

  const menuItems: RowMenuItem[] = (() => {
    if (!rowMenu) return [];
    if (rowMenu.kind === "download") {
      const item = rowMenu.item;
      const items: RowMenuItem[] = [];
      if (item.state === "completed" && !item.missing) {
        items.push({ id: "open", label: tr("chromePage.downloads.openFile"), icon: "arrow-go", onClick: () => runDownloadAction(item, "open") });
      }
      if (item.state === "progressing" && item.queued) {
        items.push({ id: "start", label: tr("browser.downloadStart"), icon: "play", onClick: () => runDownloadAction(item, "start") });
      }
      if (item.state === "progressing") {
        items.push({ id: "cancel", label: tr("chromePage.downloads.cancel"), icon: "close", onClick: () => runDownloadAction(item, "cancel") });
      }
      if (item.state === "interrupted" || item.state === "cancelled") {
        items.push({ id: "retry", label: tr("chromePage.downloads.retry"), icon: "refresh", onClick: () => runDownloadAction(item, "retry") });
      }
      if (item.state === "completed" && !item.missing) {
        items.push({ id: "always", label: tr("chromePage.downloads.alwaysOpen"), icon: "check", onClick: () => runDownloadAction(item, "alwaysOpen") });
      }
      if (item.state === "completed" && !item.missing) {
        items.push({ id: "show", label: tr("chromePage.downloads.showInFolder"), icon: "folder", onClick: () => runDownloadAction(item, "showInFolder") });
      }
      items.push({ id: "copy", label: tr("chromePage.downloads.copyLink"), icon: "copy", onClick: () => copyText(item.url) });
      if (item.state === "completed" && !item.missing) {
        items.push({ id: "deleteFile", label: tr("chromePage.downloads.deleteFile"), icon: "delete", danger: true, separatorBefore: true, onClick: () => runDownloadAction(item, "deleteFile") });
      }
      items.push({ id: "remove", label: tr("chromePage.downloads.remove"), icon: "delete-record", danger: true, separatorBefore: item.state !== "completed", onClick: () => runDownloadAction(item, "remove") });
      return items;
    }
    if (rowMenu.kind === "history") {
      const item = rowMenu.item;
      return [
        { id: "open", label: tr("chromePage.history.openInNewTab"), icon: "arrow-go", onClick: () => openInNewTab(item.url) },
        { id: "window", label: tr("chromePage.history.openInNewWindow"), icon: "float", onClick: () => openInNewWindow(item.url) },
        { id: "copy", label: tr("chromePage.history.copyLink"), icon: "copy", separatorBefore: true, onClick: () => copyText(item.url) },
        { id: "delete", label: tr("chromePage.history.deleteItem"), icon: "delete", danger: true, separatorBefore: true, onClick: () => removeHistoryEntry(item) },
      ];
    }
    const item = rowMenu.item;
    return [
      { id: "open", label: tr("chromePage.bookmarks.openInNewTab"), icon: "arrow-go", onClick: () => openInNewTab(item.url) },
      { id: "window", label: tr("chromePage.bookmarks.openInNewWindow"), icon: "float", onClick: () => openInNewWindow(item.url) },
      { id: "copy", label: tr("chromePage.bookmarks.copyLink"), icon: "copy", separatorBefore: true, onClick: () => copyText(item.url) },
      { id: "delete", label: tr("chromePage.bookmarks.delete"), icon: "delete", danger: true, separatorBefore: true, onClick: () => removeBookmarkEntry(item) },
    ];
  })();

  /* ------------------------------ 窗口行为 ------------------------------ */

  // 打开聚焦容器（键盘可达）；Esc 关闭浮层窗口
  React.useEffect(() => {
    rootRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      void api?.ui?.closePopover().catch(() => {});
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [api]);

  /** ↑↓/Home·End 在可点条目间移动（窗口级焦点由主进程管理，这里只做列表内导航）。 */
  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const items = Array.from(
      rootRef.current?.querySelectorAll<HTMLButtonElement>(".chrome-pop-item:not(:disabled), .chrome-pop-viewmore:not(:disabled)") ?? [],
    );
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.findIndex((item) => item === document.activeElement);
    let next = current;
    if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
    else next = current <= 0 ? items.length - 1 : current - 1;
    items[next]?.focus();
  };

  /* ------------------------------ 渲染 ------------------------------ */

  const header = (title: string, count: number): React.ReactElement => (
    <div className="chrome-pop-head">
      <span className="chrome-pop-title">{title}</span>
      <span className="chrome-pop-count">{tr("browser.popover.count", { count })}</span>
    </div>
  );

  const viewMore = (pageKind: "history" | "downloads" | "bookmarks"): React.ReactElement => (
    <div className="chrome-pop-footer">
      <button type="button" className="chrome-pop-viewmore" onClick={() => openPage(pageKind)}>
        {tr("browser.popover.viewMore")}
      </button>
    </div>
  );

  const loadingView = (): React.ReactElement => <div className="chrome-pop-empty">{tr("browser.popover.loading")}</div>;
  const errorView = (message: string): React.ReactElement => (
    <div className="chrome-pop-error">{tr("browser.popover.loadFailed", { error: message })}</div>
  );
  const emptyView = (label: string): React.ReactElement => <div className="chrome-pop-empty">{label}</div>;

  const switcherSearch = switcherQuery.trim().toLowerCase();
  const filteredUserTabs = React.useMemo(() => {
    const list = switcherUserTabs ?? [];
    if (!switcherSearch) return list;
    return list.filter((tab) => `${tab.title ?? ""} ${tab.url ?? ""}`.toLowerCase().includes(switcherSearch));
  }, [switcherUserTabs, switcherSearch]);
  const filteredAgentWorkspaces = React.useMemo(() => {
    const list = (switcherWorkspaces ?? []).filter((group) => group.current);
    if (!switcherSearch) return list;
    // 合并成一项后，整组里的任一网页命中都算这一项命中。
    return list.filter((group) =>
      group.tabs.some((tab) => `${tab.title ?? ""} ${tab.url ?? ""}`.toLowerCase().includes(switcherSearch)),
    );
  }, [switcherWorkspaces, switcherSearch]);
  /** 关闭栈下标必须来自完整列表：搜索过滤后仍要能打开「第 index 条」。 */
  const filteredClosed = React.useMemo(() => {
    const list = (switcherClosed ?? []).map((item, index) => ({ item, index }));
    if (!switcherSearch) return list;
    return list.filter(({ item }) => `${item.title ?? ""} ${item.url ?? ""}`.toLowerCase().includes(switcherSearch));
  }, [switcherClosed, switcherSearch]);
  const switcherTabCount = filteredUserTabs.length + filteredAgentWorkspaces.length;
  const switcherTotal = switcherTabCount + filteredClosed.length;

  // 打开面板后直接可输入（类似 Arc 的标签搜索）；窗口本身已聚焦，这里抢输入框焦点。
  React.useEffect(() => {
    if (kind !== "workspaces") return;
    const focusSearch = (): void => {
      if (document.visibilityState !== "visible") return;
      window.setTimeout(() => switcherSearchRef.current?.focus(), 0);
    };
    focusSearch();
    window.addEventListener("focus", focusSearch);
    document.addEventListener("visibilitychange", focusSearch);
    return () => {
      window.removeEventListener("focus", focusSearch);
      document.removeEventListener("visibilitychange", focusSearch);
    };
  }, [kind]);

  /** 普通标签（用户自己的网页）：一行一个。 */
  const renderUserTab = (tab: TabState): React.ReactElement => {
    const label = tab.title || tab.url || tr("browser.startNewTabTitle");
    const isCurrent = tab.active === true && switcherVisibleSession === switcherUserSession;
    return (
      <button
        key={tab.id}
        type="button"
        role="menuitemradio"
        aria-checked={isCurrent}
        className={`chrome-pop-item chrome-pop-item-two-line${isCurrent ? " is-current" : ""}`}
        title={tab.url || label}
        onClick={() => void dispatch("selectTab", { tabId: tab.id, scope: "user" })}
      >
        {isCurrent ? (
          <Icon name="check" size={14} className="chrome-pop-icon" />
        ) : tab.favicon ? (
          <img src={tab.favicon} alt="" width={14} height={14} style={{ flex: "none", borderRadius: 3, objectFit: "cover" }} />
        ) : (
          <Icon name="globe" size={14} className="chrome-pop-icon" />
        )}
        <span className="chrome-pop-main">
          <MarqueeText className="chrome-pop-label" text={label} title={tab.url || label} />
          {tab.url ? <MarqueeText className="chrome-pop-sub" text={tab.url} title={tab.url} /> : null}
        </span>
      </button>
    );
  };

  /**
   * 一个 Agent 工作区 = 一项（用户要求「所有工作标签页都单独看成一个标签页」）。
   * 副标题给出组内页数与代表网址；点它进入该工作区并落到组内当前页。
   */
  const renderAgentWorkspace = (group: SwitcherWorkspace): React.ReactElement => {
    const label = group.current.title || group.current.url || tr("browser.agentWorkspace");
    const pages = tr("browser.switcherPageCount", { count: group.tabs.length });
    return (
      <button
        key={group.sessionId}
        type="button"
        role="menuitemradio"
        aria-checked={group.isVisible}
        className={`chrome-pop-item chrome-pop-item-two-line${group.isVisible ? " is-current" : ""}`}
        title={group.current.url || label}
        onClick={() =>
          void dispatch("selectTab", { tabId: group.current.id, scope: "task", sessionId: group.sessionId })
        }
      >
        {group.isVisible ? (
          <Icon name="check" size={14} className="chrome-pop-icon" />
        ) : (
          <Icon name="layers-linked" size={14} className="chrome-pop-icon" />
        )}
        <span className="chrome-pop-main">
          <MarqueeText className="chrome-pop-label" text={label} title={group.current.url || label} />
          <MarqueeText
            className="chrome-pop-sub"
            text={`${tr("browser.switcherAgentGroup")} · ${pages}`}
            title={group.current.url}
          />
        </span>
      </button>
    );
  };

  /** 关闭时间的相对描述（Chrome 式「10 分钟前」），比裸网址更容易扫读。 */
  const closedAgo = (at: number): string => {
    if (!at) return "";
    const diff = Date.now() - at;
    if (diff < 60_000) return tr("browser.switcherAgoJustNow");
    const minutes = Math.floor(diff / 60_000);
    if (minutes < 60) return tr("browser.switcherAgoMinutes", { count: minutes });
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return tr("browser.switcherAgoHours", { count: hours });
    return tr("browser.switcherAgoDays", { count: Math.floor(hours / 24) });
  };

  /** 「最近关闭」一行：点一下按原标签组重开并切过去。 */
  const renderClosedTab = (item: ClosedTabItem, index: number): React.ReactElement => {
    const label = item.title || item.url;
    const ago = closedAgo(item.closedAt);
    return (
      <button
        key={`${item.url}-${item.closedAt}-${index}`}
        type="button"
        role="menuitem"
        className="chrome-pop-item chrome-pop-item-two-line"
        title={tr("browser.switcherReopenTitle", { url: item.url })}
        onClick={() => void dispatch("reopenClosedTab", { index })}
      >
        <Icon name="restore" size={14} className="chrome-pop-icon" />
        <span className="chrome-pop-main">
          <MarqueeText className="chrome-pop-label" text={label} title={item.url} />
          <MarqueeText
            className="chrome-pop-sub"
            text={ago ? `${ago} · ${item.url}` : item.url}
            title={item.url}
          />
        </span>
      </button>
    );
  };

  const renderWorkspaces = (): React.ReactElement => {
    if (error) return errorView(error);
    if (switcherUserTabs === null || switcherClosed === null) return loadingView();
    const noTabs = switcherSearch ? "" : tr("browser.switcherNoTabs");
    const noClosed = switcherSearch ? "" : tr("browser.switcherNoClosed");
    return (
      <div className="chrome-pop-menu chrome-pop-switcher" role="menu" aria-label={tr("browser.workspaceMenuTitle")} onKeyDown={onListKeyDown}>
        <div className="chrome-pop-head">
          <span className="chrome-pop-title">{tr("browser.workspaceMenuTitle")}</span>
          <span className="chrome-pop-count">{tr("browser.popover.count", { count: switcherTotal })}</span>
        </div>
        <div className="chrome-pop-switcher-search">
          <Icon name="search" size={13} className="chrome-pop-icon" />
          <input
            ref={switcherSearchRef}
            value={switcherQuery}
            onChange={(event) => setSwitcherQuery(event.target.value)}
            placeholder={tr("browser.switcherSearchPlaceholder")}
            aria-label={tr("browser.switcherSearchPlaceholder")}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.stopPropagation();
                const first = rootRef.current?.querySelector<HTMLButtonElement>(".chrome-pop-list .chrome-pop-item");
                if (!first) return;
                event.preventDefault();
                first.focus();
                return;
              }
              // 输入框里的 Home/End/↑ 属于文本编辑，不交给列表导航。
              if (event.key === "ArrowUp" || event.key === "Home" || event.key === "End") event.stopPropagation();
            }}
          />
          {switcherQuery ? (
            <button
              type="button"
              className="chrome-pop-switcher-clear"
              title={tr("browser.switcherClear")}
              aria-label={tr("browser.switcherClear")}
              onClick={() => {
                setSwitcherQuery("");
                switcherSearchRef.current?.focus();
              }}
            >
              <Icon name="close" size={12} />
            </button>
          ) : null}
        </div>
        <div className="chrome-pop-list chrome-pop-switcher-list">
          <div className="chrome-pop-section">
            <span>{tr("browser.switcherTabs")}</span>
            <span className="chrome-pop-section-count">{switcherTabCount}</span>
          </div>
          {switcherTabCount === 0
            ? noTabs
              ? emptyView(noTabs)
              : null
            : [
                ...filteredUserTabs.map((tab) => renderUserTab(tab)),
                ...filteredAgentWorkspaces.map((group) => renderAgentWorkspace(group)),
              ]}
          <div className="chrome-pop-section">
            <span>{tr("browser.switcherRecentlyClosed")}</span>
            <span className="chrome-pop-section-count">{filteredClosed.length}</span>
          </div>
          {filteredClosed.length === 0
            ? noClosed
              ? emptyView(noClosed)
              : null
            : filteredClosed.map(({ item, index }) => renderClosedTab(item, index))}
          {switcherSearch && switcherTotal === 0 ? emptyView(tr("browser.switcherNoMatches")) : null}
        </div>
      </div>
    );
  };

  /**
   * Agent 工作区（折叠标签组）：只列 `agentBound` 的网页，点一项切过去。
   * 浮层是独立窗口，所以展开时网页既不消失也不被往下挤（用户 m02333 的诉求）。
   */
  const renderWorkspaceTabs = (): React.ReactElement => {
    if (workspaceTasks === null) return loadingView();
    const activeTask = workspaceTasks.find((task) => task.isVisible);
    const visibleInTaskWorkspace = isVisibleTaskSession(workspaceVisibleSession);
    const toggleTask = (sessionId: string): void => {
      setExpandedWorkspaces((previous) => {
        const next = new Set(previous);
        if (next.has(sessionId)) next.delete(sessionId);
        else next.add(sessionId);
        return next;
      });
    };
    return (
      <div className="chrome-pop-menu chrome-pop-task-menu" role="menu" aria-label={tr("browser.taskWorkspace")} onKeyDown={onListKeyDown}>
        {header(tr("browser.taskWorkspace"), workspaceTasks.length)}
        {workspaceTasks.length === 0
          ? <div className="chrome-pop-empty-card">{tr("browser.agentWorkspaceEmpty")}</div>
          : (
            <div className="chrome-pop-task-list">
              {workspaceTasks.map((task) => {
                const expanded = expandedWorkspaces.has(task.sessionId);
                const current = task.tabs.find((tab) => tab.active) ?? task.tabs[0];
                return (
                  <section
                    key={task.sessionId}
                    className={`chrome-pop-task${task.isVisible ? " is-current" : ""}`}
                    data-agent-task={task.sessionId}
                  >
                    <div className="chrome-pop-task-head">
                      <button
                        type="button"
                        role="menuitem"
                        className="chrome-pop-item chrome-pop-task-main"
                        title={task.title}
                        data-agent-task-open={task.sessionId}
                        onClick={() => void dispatch("openTask", { sessionId: task.sessionId, tabId: current?.id })}
                      >
                        <span className={`chrome-pop-task-status${task.isVisible ? " is-live" : ""}`} aria-hidden="true">
                          <Icon name={task.isVisible ? "check" : "layers-linked"} size={13} />
                        </span>
                        <span className="chrome-pop-main">
                          <span className="chrome-pop-task-title-row">
                            <MarqueeText className="chrome-pop-label" text={task.title} title={task.title} />
                            {task.isVisible ? <span className="chrome-pop-task-badge">{tr("browser.taskCurrent")}</span> : null}
                          </span>
                          <span className="chrome-pop-sub">
                            {tr("browser.taskPageCount", { count: task.tabs.length })}
                            {current?.title ? ` · ${current.title}` : ""}
                          </span>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="chrome-pop-close chrome-pop-task-group-close"
                        title={tr("browser.taskCloseWorkspace", { count: task.tabs.length })}
                        aria-label={tr("browser.taskCloseWorkspace", { count: task.tabs.length })}
                        data-task-close={task.sessionId}
                        onClick={() => void dispatch("closeTaskWorkspace", { sessionId: task.sessionId })}
                      >
                        <Icon name="close" size={12} />
                      </button>
                      <button
                        type="button"
                        className={`chrome-pop-close chrome-pop-task-toggle${expanded ? " is-open" : ""}`}
                        title={tr(expanded ? "browser.taskCollapse" : "browser.taskExpand")}
                        aria-label={tr(expanded ? "browser.taskCollapse" : "browser.taskExpand")}
                        aria-expanded={expanded}
                        data-task-toggle={task.sessionId}
                        onClick={() => toggleTask(task.sessionId)}
                      >
                        <Icon name="chevron-down" size={13} />
                      </button>
                    </div>
                    {expanded ? (
                      <div className="chrome-pop-task-tabs" role="group" aria-label={task.title}>
                        {task.tabs.map((tab) => (
                          <div className="chrome-pop-row chrome-pop-task-tab" key={tab.id}>
                            <button
                              type="button"
                              role="menuitem"
                              className="chrome-pop-item chrome-pop-item-two-line"
                              title={tab.url || tab.title}
                              data-agent-task-page={tab.id}
                              onClick={() => void dispatch("openTask", { sessionId: task.sessionId, tabId: tab.id })}
                            >
                              {tab.active && task.isVisible
                                ? <Icon name="check" size={13} className="chrome-pop-icon" />
                                : <Icon name="globe" size={13} className="chrome-pop-icon" />}
                              <span className="chrome-pop-main">
                                <MarqueeText className="chrome-pop-label" text={tab.title || tab.url || tr("browser.startNewTabTitle")} title={tab.title} />
                                {tab.url ? <MarqueeText className="chrome-pop-sub" text={tab.url} title={tab.url} /> : null}
                              </span>
                            </button>
                            {task.isVisible ? (
                              <button
                                type="button"
                                className="chrome-pop-close chrome-pop-task-page-close"
                                title={tr("browser.closeTab")}
                                aria-label={tr("browser.closeTab")}
                                onClick={() => void dispatch("closeTab", { tabId: tab.id })}
                              >
                                <Icon name="close" size={11} />
                              </button>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </section>
                );
              })}
            </div>
          )}
        {workspaceTasks.length > 0 || visibleInTaskWorkspace ? (
          <div className="chrome-pop-footer chrome-pop-task-footer">
            <div className="chrome-pop-task-primary-actions">
              {activeTask ? (
                <button
                  type="button"
                  className="chrome-pop-viewmore chrome-pop-new-task is-primary"
                  data-workspace-new-tab="1"
                  onClick={() => void dispatch("newAgentTab", { sessionId: activeTask.sessionId })}
                >
                  <Icon name="plus" size={14} />
                  {tr("browser.taskNewPage")}
                </button>
              ) : null}
              <button
                type="button"
                className="chrome-pop-viewmore chrome-pop-new-task"
                data-workspace-new-task="1"
                onClick={() => void dispatch("newTaskWorkspace")}
              >
                <Icon name="plus" size={14} />
                {tr("browser.taskNewWorkspace")}
              </button>
            </div>
            {visibleInTaskWorkspace ? (
              <button
                type="button"
                className="chrome-pop-viewmore chrome-pop-exit"
                title={tr("browser.exitWorkspaceHint")}
                data-workspace-exit="2"
                onClick={() => void dispatch("exitWorkspace", { sessionId: workspaceVisibleSession })}
              >
                <Icon name="workspace-exit" size={14} />
                {tr("browser.exitWorkspace")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const renderMore = (): React.ReactElement => (
    <div className="chrome-pop-menu" role="menu" aria-label={tr("browser.more")} onKeyDown={onListKeyDown}>
      <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => switchTo("history")}>
        <Icon name="history" size={14} className="chrome-pop-icon" />
        <span className="chrome-pop-label">{tr("browser.menuHistory")}</span>
      </button>
      <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => switchTo("downloads")}>
        <Icon name="download" size={14} className="chrome-pop-icon" />
        <span className="chrome-pop-label">{tr("browser.menuDownloads")}</span>
      </button>
      <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => switchTo("bookmarks")}>
        <Icon name="star" size={14} className="chrome-pop-icon" />
        <span className="chrome-pop-label">{tr("browser.menuBookmarks")}</span>
      </button>
      <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => openPage("passwords")}>
        <Icon name="lock" size={14} className="chrome-pop-icon" />
        <span className="chrome-pop-label">{tr("browser.menuPasswords")}</span>
      </button>
      <div className="chrome-pop-sep" role="separator" />
      <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => void dispatch("savePage")}>
        <Icon name="file" size={14} className="chrome-pop-icon" />
        <span className="chrome-pop-label">{tr("browser.menuSavePage")}</span>
      </button>
      <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => openPage("settings")}>
        <Icon name="settings" size={14} className="chrome-pop-icon" />
        <span className="chrome-pop-label">{tr("browser.menuSettings")}</span>
      </button>
    </div>
  );

  const renderBookmarks = (): React.ReactElement => {
    if (error) return errorView(error);
    if (bookmarks === null) return loadingView();
    const preview = bookmarks.slice(0, BOOKMARK_PREVIEW);
    return (
      <>
        {header(tr("browser.menuBookmarks"), preview.length)}
        {preview.length === 0 ? (
          emptyView(tr("browser.bookmarkEmpty"))
        ) : (
          <div className="chrome-pop-list" onKeyDown={onListKeyDown}>
            {preview.map((item) => (
              <button
                key={item.id}
                type="button"
                className="chrome-pop-item chrome-pop-item-two-line"
                title={item.url}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setRowMenu({ kind: "bookmark", x: event.clientX, y: event.clientY, item });
                }}
                onClick={() => navigate(item.url)}
              >
                <Icon name="star-filled" size={13} className="chrome-pop-icon" />
                <span className="chrome-pop-main">
                  <MarqueeText className="chrome-pop-label" text={item.title || item.url} />
                  <MarqueeText className="chrome-pop-sub" text={item.url} />
                </span>
              </button>
            ))}
          </div>
        )}
        {viewMore("bookmarks")}
      </>
    );
  };

  const renderHistory = (): React.ReactElement => {
    if (error) return errorView(error);
    if (history === null) return loadingView();
    const preview = history.slice(0, HISTORY_PREVIEW);
    return (
      <>
        {header(tr("browser.menuHistory"), preview.length)}
        {preview.length === 0 ? (
          emptyView(tr("browser.historyEmpty"))
        ) : (
          <div className="chrome-pop-list" onKeyDown={onListKeyDown}>
            {preview.map((entry, index) => (
              <button
                key={`${entry.url}-${index}`}
                type="button"
                className="chrome-pop-item chrome-pop-item-two-line"
                title={entry.url}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setRowMenu({ kind: "history", x: event.clientX, y: event.clientY, item: entry });
                }}
                onClick={() => navigate(entry.url)}
              >
                <Icon name="history" size={13} className="chrome-pop-icon" />
                <span className="chrome-pop-main">
                  <MarqueeText className="chrome-pop-label" text={entry.title || entry.url} />
                  <MarqueeText
                    className="chrome-pop-sub"
                    text={`${formatTime(entry.visitedAt, lang)}${entry.visitedAt ? " · " : ""}${entry.url}`}
                  />
                </span>
              </button>
            ))}
          </div>
        )}
        {viewMore("history")}
      </>
    );
  };

  const renderDownloads = (): React.ReactElement => {
    if (error) return errorView(error);
    if (downloads === null) return loadingView();
    const preview = downloads.slice(0, DOWNLOAD_PREVIEW);
    return (
      <>
        {header(tr("browser.menuDownloads"), preview.length)}
        {preview.length === 0 ? (
          emptyView(tr("browser.downloadEmpty"))
        ) : (
          <div className="chrome-pop-list" onKeyDown={onListKeyDown}>
              {preview.map((item) => {
                const ratio = item.total > 0 ? Math.min(1, item.received / item.total) : 0;
                return (
                  <div
                    key={item.id}
                    className="chrome-pop-item chrome-pop-item-static"
                    onContextMenu={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      setRowMenu({ kind: "download", x: event.clientX, y: event.clientY, item });
                    }}
                  >
                    <span className="chrome-pop-icon"><DownloadIcon url={item.url} filename={item.filename} size={13} /></span>
                    <span className="chrome-pop-main">
                      <MarqueeText
                        className="chrome-pop-label"
                        text={item.filename}
                        title={item.savePath}
                        style={item.missing ? { textDecoration: "line-through", opacity: 0.55 } : undefined}
                      />
                      <span className="chrome-pop-sub">
                        {item.queued
                          ? tr("browser.downloadQueued")
                          : item.state === "progressing"
                            ? `${Math.round(ratio * 100)}% · ${tr("browser.popover.downloading")}`
                            : item.state === "completed" && !item.missing
                              ? (
                                <button type="button" className="chrome-pop-open-link" onClick={() => runDownloadAction(item, "open")}>
                                  {tr("chromePage.downloads.openFile")}
                                </button>
                              )
                              : downloadStatusText(item, tr)}
                      </span>
                      {item.state === "progressing" && !item.queued ? (
                        <span
                          aria-hidden="true"
                          style={{
                            display: "block",
                            height: 3,
                            borderRadius: 2,
                            marginTop: 4,
                            overflow: "hidden",
                            background: "rgba(255,255,255,0.08)",
                          }}
                        >
                          <span
                            style={{
                              display: "block",
                              height: "100%",
                              width: `${Math.round(ratio * 100)}%`,
                              background: "var(--ls-accent, #c8763c)",
                              transition: "width 160ms ease",
                            }}
                          />
                        </span>
                      ) : null}
                    </span>
                    <span className="chrome-pop-actions">
                      {item.state === "progressing" && item.queued ? (
                        <button
                          type="button"
                          className="chrome-pop-action"
                          title={tr("browser.downloadStart")}
                          aria-label={tr("browser.downloadStart")}
                          onClick={() => {
                            void api?.browser
                              .downloadAction({ id: item.id, action: "start" })
                              .catch(() => {})
                              .finally(() => void refreshDownloads());
                          }}
                        >
                          <Icon name="play" size={11} />
                        </button>
                      ) : null}
                      {item.state === "progressing" ? (
                        <button
                          type="button"
                          className="chrome-pop-action"
                          title={tr("browser.downloadCancel")}
                          aria-label={tr("browser.downloadCancel")}
                          onClick={() => {
                            void api?.browser
                              .downloadAction({ id: item.id, action: "cancel" })
                              .catch(() => {})
                              .finally(() => void refreshDownloads());
                          }}
                        >
                          <Icon name="close" size={11} />
                        </button>
                      ) : null}
                      {item.state === "completed" && !item.missing ? (
                        <button
                          type="button"
                          className="chrome-pop-action"
                          title={tr("browser.downloadShowInFolder")}
                          aria-label={tr("browser.downloadShowInFolder")}
                          onClick={() => {
                            void api?.browser.downloadAction({ id: item.id, action: "showInFolder" }).catch(() => {});
                          }}
                        >
                          <Icon name="folder" size={11} />
                        </button>
                      ) : null}
                      {item.state === "interrupted" || item.state === "cancelled" ? (
                        <button
                          type="button"
                          className="chrome-pop-action"
                          title={tr("chromePage.downloads.retry")}
                          aria-label={tr("chromePage.downloads.retry")}
                          onClick={() => runDownloadAction(item, "retry")}
                        >
                          <Icon name="refresh" size={11} />
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="chrome-pop-action"
                        title={tr("browser.downloadRemove")}
                        aria-label={tr("browser.downloadRemove")}
                        onClick={() => {
                          void api?.browser
                            .downloadAction({ id: item.id, action: "remove" })
                            .catch(() => {})
                            .finally(() => void refreshDownloads());
                        }}
                      >
                        <Icon name="delete-record" size={12} />
                      </button>
                    </span>
                  </div>
                );
              })}
          </div>
        )}
        {viewMore("downloads")}
      </>
    );
  };

  const renderTabMenu = (): React.ReactElement => {
    const tabs = tabMenuTabs;
    const tab = tabs?.find((item) => item.id === TAB_MENU_TARGET);
    if (!tabs) return <div className="chrome-pop-empty">{tr("browser.loading")}</div>;
    if (!tab) return <div className="chrome-pop-error">{tr("browser.tabMenuUnavailable")}</div>;
    const index = tabs.findIndex((item) => item.id === tab.id);
    const hasOthers = tabs.some((item) => item.id !== tab.id && item.pinned !== true);
    const hasRight = index >= 0 && tabs.slice(index + 1).some((item) => item.pinned !== true);
    const run = (tabAction: string, payload: Record<string, unknown> = {}): void => {
      void dispatch("tabAction", { tabAction, tabId: tab.id, ...payload });
    };
    return (
      <div className="chrome-pop-menu" role="menu" aria-label={tr("browser.tabsAria")}>
        <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => run("new-right")}>
          <Icon name="plus" size={16} className="chrome-pop-icon" />
          <span className="chrome-pop-label">{tr("browser.tabMenuNewRight")}</span>
        </button>
        <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => run("reload")}>
          <Icon name="refresh" size={16} className="chrome-pop-icon" />
          <span className="chrome-pop-label">{tr("browser.tabMenuReload")}</span>
          <span className="chrome-pop-shortcut">Ctrl+R</span>
        </button>
        <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => run("duplicate")}>
          <Icon name="copy" size={16} className="chrome-pop-icon" />
          <span className="chrome-pop-label">{tr("browser.tabMenuDuplicate")}</span>
          <span className="chrome-pop-shortcut">Ctrl+Shift+K</span>
        </button>
        <div className="chrome-pop-sep" />
        <button
          type="button"
          role="menuitem"
          className="chrome-pop-item"
          onClick={() => run(tab.muted ? "unmute" : "mute")}
        >
          <Icon name={tab.muted ? "volume-2" : "volume-x"} size={18} className="chrome-pop-icon" />
          <span className="chrome-pop-label">{tab.muted ? tr("browser.tabMenuUnmute") : tr("browser.tabMenuMute")}</span>
          <span className="chrome-pop-shortcut">Ctrl+M</span>
        </button>
        <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => run(tab.pinned ? "unpin" : "pin")}>
          <Icon name="pin" size={16} className="chrome-pop-icon" />
          <span className="chrome-pop-label">{tab.pinned ? tr("browser.tabMenuUnpin") : tr("browser.tabMenuPin")}</span>
        </button>
        <div className="chrome-pop-sep" />
        <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => run("close")}>
          <Icon name="close" size={16} className="chrome-pop-icon" />
          <span className="chrome-pop-label">{tr("browser.tabMenuClose")}</span>
          <span className="chrome-pop-shortcut">Ctrl+W</span>
        </button>
        <button type="button" role="menuitem" className="chrome-pop-item" onClick={() => run("reopen")}>
          <Icon name="history" size={16} className="chrome-pop-icon" />
          <span className="chrome-pop-label">{tr("browser.tabMenuReopen")}</span>
          <span className="chrome-pop-shortcut">Ctrl+Shift+T</span>
        </button>
        <div className="chrome-pop-sep" />
        <button
          type="button"
          role="menuitem"
          className="chrome-pop-item"
          disabled={!hasOthers}
          onClick={() => run("close-others")}
        >
          <span className="chrome-pop-icon" aria-hidden="true" />
          <span className="chrome-pop-label">{tr("browser.tabMenuCloseOthers")}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          className="chrome-pop-item"
          disabled={!hasRight}
          onClick={() => run("close-right")}
        >
          <span className="chrome-pop-icon" aria-hidden="true" />
          <span className="chrome-pop-label">{tr("browser.tabMenuCloseRight")}</span>
        </button>
        <div className="chrome-pop-sep" />
        <button type="button" role="menuitem" className="chrome-pop-item" disabled={!tab.url} onClick={() => run("copy-url")}>
          <Icon name="link" size={16} className="chrome-pop-icon" />
          <span className="chrome-pop-label">{tr("browser.tabMenuCopyUrl")}</span>
        </button>
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className="chrome-pop-shell"
      tabIndex={-1}
      onKeyDown={onListKeyDown}
      onPointerDown={(event) => {
        // 300×380 的透明窗口比菜单卡片略大：点在卡片外的透明区域也应视为「点列表外」。
        if (event.target !== event.currentTarget) return;
        void api?.ui?.closePopover().catch(() => undefined);
      }}
    >
      <div ref={cardRef} className={`chrome-pop-card chrome-pop-${kind}`} role="presentation">
        {kind === "tabmenu"
          ? renderTabMenu()
          : kind === "translation"
          ? <TranslationPopover api={api} tabId={TAB_MENU_TARGET ?? ""} url={TRANSLATION_TARGET_URL} />
          : kind === "workspace"
          ? renderWorkspaceTabs()
          : kind === "more"
            ? renderMore()
            : kind === "workspaces"
            ? renderWorkspaces()
            : kind === "bookmarks"
              ? renderBookmarks()
              : kind === "history"
                ? renderHistory()
                : renderDownloads()}
      </div>
      {rowMenu ? <RowContextMenu x={rowMenu.x} y={rowMenu.y} items={menuItems} onClose={() => setRowMenu(null)} /> : null}
    </div>
  );
}
