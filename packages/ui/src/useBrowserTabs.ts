/**
 * 浏览器标签/地址栏状态所有权（从 App 拆出）。
 *
 * 负责：tabs、omnibox 地址、当前 URL，以及导航/新建/切换/关闭/前进后退/刷新/保存这些
 * 浏览器动作。会话创建仍由 App 编排：这里只通过 ref 调 `createFreshSessionAndTab`，
 * 避免把「标签页 = 会话」的产品规则复制进浏览器状态层。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { resolveOmniboxInput } from "loopsoar-contracts/omnibox";
import { dismissAllPopovers } from "./popover.js";
import { getLanguage } from "./i18n.js";
import { shouldDetachTaskBinding } from "./agentWorkspace.js";
import type { LoopsoarAPI, Preferences, TabState } from "./types.js";
import type { TabMenuAction } from "./BrowserTabs.js";
import type { TabModes } from "./useTabModes.js";

export type CreateFreshSession = (options?: { newBlankTab?: boolean; forceNewTab?: boolean; notice?: string; keepTargetTabMode?: boolean }) => Promise<void>;

export interface UseBrowserTabsOptions {
  api: LoopsoarAPI | null;
  preferences: Preferences | null;
  setNotice: (notice: string) => void;
  /** 与流事件/恢复逻辑共用的「最后一次由主进程确认的 URL」。 */
  lastSyncedUrlRef: MutableRefObject<string>;
  /** App 在 createFreshSessionAndTab 定义后写入；动作触发时一定已赋值。 */
  createFreshSessionRef: MutableRefObject<CreateFreshSession | null>;
  /** 关掉任务工作区最后一个绑定页时，需要知道当前会话以结束任务。 */
  currentSessionRef: MutableRefObject<string | null>;
  /**
   * 每次 tabs 快照写入 state 前同步调用（App 填入 useTabModes().prepareTabsCommit）。
   * 活动标签随 tabs 快照切换时，模式补记必须在同一批渲染里完成，否则会先闪一帧搜索页。
   */
  beforeTabsCommitRef?: MutableRefObject<TabModes["prepareTabsCommit"] | null>;
}

export function useBrowserTabs({
  api,
  preferences,
  setNotice,
  lastSyncedUrlRef,
  createFreshSessionRef,
  currentSessionRef,
  beforeTabsCommitRef,
}: UseBrowserTabsOptions) {
  const [tabsState, setTabsState] = useState<TabState[]>([]);
  /**
   * 统一入口：先让模式层同步活动标签的切换（carry 生效 / 新标签补位），再写 tabs。
   * 两处 setState 在同一个事件里批处理成一次渲染，新活动标签第一帧就带正确模式。
   */
  const setTabs = useCallback<Dispatch<SetStateAction<TabState[]>>>(
    (next) => {
      if (typeof next !== "function") beforeTabsCommitRef?.current?.(next);
      setTabsState(next);
    },
    [beforeTabsCommitRef],
  );
  const tabs = tabsState;
  const [address, setAddress] = useState("");
  const [currentUrl, setCurrentUrl] = useState("");

  const activeTabId = useMemo(() => tabs.find((tab) => tab.active)?.id ?? null, [tabs]);

  /**
   * 主进程标签事件 → tabs 状态。
   *
   * 启动恢复、Agent 开页/关页、后台切换都会推 browser:tabs；本 hook 之前**没有订阅**，
   * 只靠用户动作后的 listTabs 刷新 —— 启动恢复早于窗口创建时那一条事件会丢，
   * 于是出现「网页已经恢复显示，但标签栏一个标签都没有；点新建后才全部蹦出来」。
   *
   * 只覆盖 tabs 与「已确认 URL」，不覆盖用户正在输入的地址：导航期间 tab.url 还是旧值，
   * 无脑写地址栏会把用户刚输入的目标地址顶掉。
   */
  const applyTabEvent = useCallback(
    (list: TabState[]): void => {
      setTabs(list);
      const active = list.find((tab) => tab.active);
      const url = active?.url ?? "";
      if (url !== lastSyncedUrlRef.current) {
        lastSyncedUrlRef.current = url;
        setAddress(url);
        setCurrentUrl(url);
      }
    },
    [lastSyncedUrlRef, setTabs],
  );

  /** 用主进程返回的标签快照同步 tabs/地址/当前 URL（所有动作的统一收口）。 */
  const applyTabSnapshot = useCallback(
    (nextTabs: TabState[]): void => {
      setTabs(nextTabs);
      const active = nextTabs.find((tab) => tab.active);
      const url = active?.url ?? "";
      lastSyncedUrlRef.current = url;
      setAddress(url);
      setCurrentUrl(url);
    },
    [lastSyncedUrlRef, setTabs],
  );

  const navigate = useCallback(
    (raw?: string): void => {
      if (!api) return;
      const input = raw ?? address;
      const engine = preferences?.searchEngine ?? "bing";
      const resolved = resolveOmniboxInput(input, engine);
      if (resolved.kind === "invalid") {
        setNotice(`导航被拒绝：${resolved.reason}`);
        return;
      }
      setNotice("");
      // 乐观切换：地址栏/加载页立刻指向目标，加载完成后再用真实 URL 覆盖（重定向场景）。
      setCurrentUrl(resolved.url);
      void api.browser.navigate({ url: resolved.url }).then((result) => {
        if (result.ok) {
          const url = result.url ?? resolved.url;
          lastSyncedUrlRef.current = url;
          setCurrentUrl(url);
          setAddress(url);
          void api.browser.listTabs().then((r) => setTabs(r.tabs)).catch(() => {});
        } else {
          setNotice(`导航失败：${result.error ?? "未知"}`);
        }
      });
    },
    [address, api, lastSyncedUrlRef, preferences, setNotice, setTabs],
  );

  const newTab = useCallback((): void => {
    if (!api) return;
    void createFreshSessionRef.current?.({ newBlankTab: true, forceNewTab: true }).catch((err: unknown) =>
      setNotice("新建标签页失败：" + (err instanceof Error ? err.message : String(err))),
    );
  }, [api, createFreshSessionRef, setNotice]);

  const selectTab = useCallback(
    (tabId: string): void => {
      if (!api) return;
      // 切标签属于切换界面：所有已展开列表/浮层先收起（用户 m02115 全局规则）。
      dismissAllPopovers();
      void api.browser
        .selectTab({ tabId })
        .then(async () => {
          // 以切换后的真实活动标签为准，而不是切换前的闭包快照：
          // 切到空白「搜索主页」时必须把 currentUrl 清空，否则原生网页可见性判断会
          // 继续把上一个网页当成当前页，浮层底图也会冻结旧网页。
          const r = await api.browser.listTabs();
          applyTabSnapshot(r.tabs);
        })
        .catch(() => undefined);
    },
    [api, applyTabSnapshot],
  );

  /** 拖拽重排：主进程重建 Map 顺序后回拉一次快照（活动标签不变）。 */
  const moveTab = useCallback(
    (tabId: string, targetTabId: string, after: boolean): void => {
      if (!api || tabId === targetTabId) return;
      void api.browser
        .moveTab({ tabId, targetTabId, after })
        .then(() => api.browser.listTabs())
        .then((r) => applyTabSnapshot(r.tabs))
        .catch(() => undefined);
    },
    [api, applyTabSnapshot],
  );

  const closeTab = useCallback(
    (tabId: string): void => {
      if (!api) return;
      const closedBound = tabs.find((tab) => tab.id === tabId)?.agentBound === true;
      // 关掉最后一个网页 = 回到空白搜索页（会话与侧栏保持原样），**绝不退出程序**。
      // 退出只认窗口关闭/菜单退出这类显式手势；「关网页顺手关掉整个应用」是用户明确反馈的痛点。
      void api.browser
        .closeTab({ tabId })
        .then(() => api.browser.listTabs())
        .then((r) => {
          applyTabSnapshot(r.tabs);
          // 零标签态：关掉最后一个网页就补一个空白标签页（**不重置会话**，侧栏保持原样）。
          // 旧行为会留下「网页区还在但标签栏空着」的怪状态，用户点新建后才一起出现。
          if (r.tabs.length === 0) {
            void api.browser
              .newTab({})
              .then(() => api.browser.listTabs())
              .then((rr) => applyTabSnapshot(rr.tabs))
              .catch(() => undefined);
            return;
          }
          // 关掉任务工作区的最后一个绑定页：离开特殊会话，回到空白会话。
          if (closedBound && !r.tabs.some((tab) => tab.agentBound === true)) {
            const sessionId = currentSessionRef.current;
            void Promise.resolve(sessionId ? api.browser.endTask({ sessionId }) : undefined)
              .catch(() => undefined)
              .then(() => createFreshSessionRef.current?.({ newBlankTab: true }))
              .catch(() => undefined);
          }
        })
        .catch(() => undefined);
    },
    [api, applyTabSnapshot, createFreshSessionRef, currentSessionRef, tabs],
  );

  /** 标签右键菜单动作：统一走主进程，然后刷新一次标签快照。 */
  const tabAction = useCallback(
    (action: TabMenuAction, tabId: string): void => {
      if (!api) return;
      const tab = tabs.find((item) => item.id === tabId);
      if (!tab && action !== "reopen") return;
      const refresh = (): void => {
        void api.browser.listTabs().then((r) => applyTabSnapshot(r.tabs)).catch(() => undefined);
      };
      const run = (promise: Promise<unknown>): void => {
        void promise.then(refresh).catch((err: unknown) => {
          setNotice(`标签操作失败：${err instanceof Error ? err.message : String(err)}`);
        });
      };
      switch (action) {
        case "new-right":
          run(api.browser.newTab({ afterTabId: tabId }));
          return;
        case "reload":
          run(api.browser.reload({ tabId }));
          return;
        case "duplicate":
          run(api.browser.duplicateTab({ tabId }));
          return;
        case "mute":
        case "unmute":
          run(api.browser.setTabMuted({ tabId, muted: action === "mute" }));
          return;
        case "pin":
        case "unpin":
          run(api.browser.setTabPinned({ tabId, pinned: action === "pin" }));
          return;
        case "close":
          closeTab(tabId);
          return;
        case "reopen":
          run(api.browser.reopenClosedTab());
          return;
        case "close-others": {
          const ids = tabs.filter((item) => item.id !== tabId && item.pinned !== true).map((item) => item.id);
          if (ids.length > 0) run(api.browser.closeTabs({ tabIds: ids }));
          return;
        }
        case "close-right": {
          const index = tabs.findIndex((item) => item.id === tabId);
          if (index < 0) return;
          const ids = tabs.slice(index + 1).filter((item) => item.pinned !== true).map((item) => item.id);
          if (ids.length > 0) run(api.browser.closeTabs({ tabIds: ids }));
          return;
        }
        case "copy-url":
          if (tab?.url) {
            void navigator.clipboard?.writeText(tab.url).then(
              () => setNotice("已复制页面地址"),
              () => setNotice("复制失败：剪贴板不可用"),
            );
          }
          return;
        default:
          return;
      }
    },
    [api, applyTabSnapshot, closeTab, setNotice, tabs],
  );

  /**
   * 启动补拉：主进程恢复标签是异步的，窗口创建/渲染层挂载可能早于恢复完成。
   * 首帧立刻拉一次，250ms/1200ms 再各兜一次；之后完全由 browser:tabs 事件驱动。
   */
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    const sync = (): void => {
      void api.browser
        .listTabs()
        .then((r) => {
          if (!cancelled) applyTabEvent(r.tabs);
        })
        .catch(() => undefined);
    };
    sync();
    const t1 = window.setTimeout(sync, 250);
    const t2 = window.setTimeout(sync, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [api, applyTabEvent]);

  /** 与标签右键菜单文案一致的快捷键：菜单里展示了就必须真的能用。 */
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod || event.altKey) return;
      const key = event.key.toLowerCase();
      const active = tabs.find((tab) => tab.active);
      if (event.shiftKey) {
        if (key === "t") {
          event.preventDefault();
          tabAction("reopen", active?.id ?? "");
        } else if (key === "k" && active) {
          event.preventDefault();
          tabAction("duplicate", active.id);
        }
        return;
      }
      if (key === "t") {
        event.preventDefault();
        newTab();
        return;
      }
      if (!active) return;
      if (key === "r") {
        event.preventDefault();
        tabAction("reload", active.id);
      } else if (key === "m") {
        event.preventDefault();
        tabAction(active.muted ? "unmute" : "mute", active.id);
      } else if (key === "w") {
        event.preventDefault();
        tabAction("close", active.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newTab, tabAction, tabs]);

  /** 网页（WebContentsView）有焦点时主窗口收不到 keydown：走主进程转发的同一套快捷键。 */
  useEffect(() => {
    if (!api?.on) return;
    const off = api.on("browser:shortcut", (payload) => {
      const action = (payload as { action?: string } | null)?.action;
      const active = tabs.find((tab) => tab.active);
      switch (action) {
        case "new-tab":
          newTab();
          return;
        case "reopen-tab":
          tabAction("reopen", active?.id ?? "");
          return;
        case "duplicate-tab":
          if (active) tabAction("duplicate", active.id);
          return;
        case "close-tab":
          if (active) tabAction("close", active.id);
          return;
        case "reload":
          if (active) tabAction("reload", active.id);
          return;
        case "mute-tab":
          if (active) tabAction(active.muted ? "unmute" : "mute", active.id);
          return;
        default:
          return;
      }
    });
    return () => off?.();
  }, [api, newTab, tabAction, tabs]);

  /**
   * 标签右键菜单：用主进程的独立浮层窗口（chromePopover）渲染。
   * 不能再用主窗口 DOM——WebContentsView 永远盖在 DOM 上；也不能靠隐藏网页来露菜单，
   * 那会让网页停止渲染并闪烁。独立窗口天然在网页之上，页面继续正常渲染。
   */
  const openTabMenu = useCallback(
    (tabId: string, anchor: { x: number; y: number; width: number; height: number }): void => {
      if (!api) return;
      void api.ui
        .openPopover({ kind: "tabmenu", anchor, tabId, lang: getLanguage() })
        .catch((err: unknown) => {
          setNotice(`打开标签菜单失败：${err instanceof Error ? err.message : String(err)}`);
        });
    },
    [api, setNotice],
  );

  /** 关闭整个 Agent 工作区：关闭该会话全部绑定页，聊天会话本身保留。 */
  const closeAgentWorkspace = useCallback((targetSessionId?: string): void => {
    if (!api) return;
    const sessionId = targetSessionId ?? currentSessionRef.current;
    if (!sessionId) return;
    void (async () => {
      // endTask 在同一会话事务里关闭全部绑定页并清除任务标记，避免逐页关闭产生多次重排。
      await api.browser.endTask({ sessionId }).catch(() => undefined);
      let result = await api.browser.listTabs().catch(() => null);
      if (!result) return;
      if (result.tabs.length === 0) {
        await api.browser.newTab({}).catch(() => undefined);
        result = await api.browser.listTabs().catch(() => null);
      }
      if (result) applyTabSnapshot(result.tabs);
    })();
  }, [api, applyTabSnapshot, currentSessionRef]);

  /**
   * 退出 Agent 工作区（保留任务与全部绑定页）：回到普通用户标签/草稿会话。
   * 与「+ 新建页」的区别：不强制新建空白页，已有用户标签时直接复用。
   * 任务会话与绑定页留在后台，仍可从「任务工作区」chip 重新进入。
   */
  const exitAgentWorkspace = useCallback((expectedSessionId?: string): void => {
    if (!api) return;
    dismissAllPopovers();
    const leavingSessionId = expectedSessionId ?? currentSessionRef.current;
    void (async () => {
      const state = await api.browser.listTasks().catch(() => null);
      const activeTab = state?.userTabs?.find((tab) => tab.active) ?? state?.userTabs?.[0];
      if (activeTab && shouldDetachTaskBinding(activeTab.sessionId, leavingSessionId)) {
        await api.browser.bindTabSession({ tabId: activeTab.id, sessionId: null }).catch(() => undefined);
      }
      await api.browser.showUserTabs().catch(() => undefined);
      await createFreshSessionRef.current?.({ notice: "已退出工作区，任务与网页已保留", keepTargetTabMode: true });
    })().catch((err: unknown) => {
      setNotice("退出工作区失败：" + (err instanceof Error ? err.message : String(err)));
    });
  }, [api, createFreshSessionRef, currentSessionRef, setNotice]);

  const goBack = useCallback((): void => {
    if (!api) return;
    void api.browser.back({}).then((r) => {
      if (r.ok && r.url) {
        lastSyncedUrlRef.current = r.url;
        setCurrentUrl(r.url);
        setAddress(r.url);
      }
      void api.browser.listTabs().then((x) => setTabs(x.tabs)).catch(() => {});
    });
  }, [api, lastSyncedUrlRef, setTabs]);

  const goForward = useCallback((): void => {
    if (!api) return;
    void api.browser.forward({}).then((r) => {
      if (r.ok && r.url) {
        lastSyncedUrlRef.current = r.url;
        setCurrentUrl(r.url);
        setAddress(r.url);
      }
      void api.browser.listTabs().then((x) => setTabs(x.tabs)).catch(() => {});
    });
  }, [api, lastSyncedUrlRef, setTabs]);

  /** 刷新当前页：走 browser:reload（区别于地址栏导航，不重置历史栈）。 */
  const reloadPage = useCallback((): void => {
    if (!api) return;
    void api.browser
      .reload({})
      .then((result) => {
        if (!result.ok) {
          setNotice(`刷新失败：${result.error ?? "未知错误"}`);
          return;
        }
        if (result.url) {
          lastSyncedUrlRef.current = result.url;
          setAddress(result.url);
          setCurrentUrl(result.url);
        }
        void api.browser.listTabs().then((r) => setTabs(r.tabs)).catch(() => {});
      })
      .catch((err: unknown) => setNotice(`刷新失败：${err instanceof Error ? err.message : String(err)}`));
  }, [api, lastSyncedUrlRef, setNotice, setTabs]);

  /** 加载失败页的「重试」：有失败 URL 就重新导航（首次加载失败时标签 url 还是空的，reload 会 no-op）。 */
  const retryActivePage = useCallback((): void => {
    const active = tabs.find((tab) => tab.active);
    if (active?.loadFailure?.url) {
      navigate(active.loadFailure.url);
      return;
    }
    reloadPage();
  }, [navigate, reloadPage, tabs]);

  return {
    tabs,
    setTabs,
    address,
    setAddress,
    currentUrl,
    setCurrentUrl,
    activeTabId,
    applyTabSnapshot,
    navigate,
    newTab,
    selectTab,
    moveTab,
    closeTab,
    tabAction,
    openTabMenu,
    closeAgentWorkspace,
    exitAgentWorkspace,
    goBack,
    goForward,
    reloadPage,
    retryActivePage,
  };
}
