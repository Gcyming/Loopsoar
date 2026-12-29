/**
 * 管理页标签（历史 / 下载 / 收藏夹 / 设置）：把「以标签形式打开管理页」的 UI 状态从 App 抽出。
 *
 * 为什么是标签而不是整页覆盖：用户要求「在新建页中显示」——打开管理页时当前网页必须保留，
 * 关掉管理页标签就回到原来的网页。这里只维护 tabId → 页面类型 的映射与动作，不碰浏览器 IPC。
 */
import * as React from "react";
import { getLanguage, t, type Lang } from "./i18n.js";
import type { ChromePageKind, LoopsoarAPI, TabState } from "./types.js";
import type { ArtifactPageRequest, ProductFile } from "./artifacts.js";

export interface ChromePageTabsOptions {
  api: LoopsoarAPI | null;
  tabs: TabState[];
  /** 普通用户标签（Agent 绑定标签已分出去）：管理页标签也在这条列表里显示。 */
  userTabs: TabState[];
  /** 当前语言偏好（切语言时标签标题要跟着变）。 */
  language?: Lang;
  navigate: (url?: string) => void;
  setChromePage: React.Dispatch<React.SetStateAction<ChromePageKind | null>>;
  /** E2E 深链 / 旧壳层兜底：没有标签承载时仍可整页覆盖。 */
  legacyChromePage: ChromePageKind | null;
}

/** 设置分区请求：nonce 让「再次进入同一个分区」也能从其它分区切回来。 */
export interface ChromeSettingsRequest {
  section: string;
  nonce: number;
}

interface ChromePageTabEntry {
  kind: ChromePageKind;
  settingsRequest?: ChromeSettingsRequest;
  artifactRequest?: ArtifactPageRequest;
}

interface PendingChromeOpen {
  entry: ChromePageTabEntry;
  tabId: string | null;
  promise: Promise<string | null>;
}

export interface ChromePageTabsState {
  activePageKind: ChromePageKind | null;
  /** 当前【设置】管理标签应打开的分区；普通浏览器标签为 null。 */
  activeSettingsRequest: ChromeSettingsRequest | null;
  /** 当前【变更详情】管理标签的快照请求；普通标签为 null。 */
  activeArtifactRequest: ArtifactPageRequest | null;
  displayUserTabs: TabState[];
  openChromePage: (kind: ChromePageKind, section?: string) => void;
  openArtifactPage: (products: ProductFile[], activePath: string) => void;
  selectArtifact: (path: string) => void;
  closeChromePage: () => void;
  switchChromePage: (kind: ChromePageKind, section?: string) => void;
  navigateFromChromePage: (url: string) => void;
  openExternalFromChromePage: (url: string) => void;
}

export function useChromePageTabs(options: ChromePageTabsOptions): ChromePageTabsState {
  const { api, tabs, userTabs, language, navigate, setChromePage, legacyChromePage } = options;
  const [pageTabs, setPageTabs] = React.useState<Record<string, ChromePageTabEntry>>({});
  const [legacySettingsRequest, setLegacySettingsRequest] = React.useState<ChromeSettingsRequest | null>(null);
  const [legacyArtifactRequest, setLegacyArtifactRequest] = React.useState<ArtifactPageRequest | null>(null);
  const requestNonceRef = React.useRef(0);
  /** 连点同一入口时共用一次 newTab，避免异步返回前创建出多个重复管理页标签。 */
  const openingRef = React.useRef(new Map<string, PendingChromeOpen>());
  const activeTabId = React.useMemo(() => tabs.find((tab) => tab.active)?.id ?? null, [tabs]);
  const activeEntry = activeTabId ? pageTabs[activeTabId] : undefined;
  /** 当前标签是管理页标签时返回页面类型；否则回退到 E2E 深链的整页状态。 */
  const activePageKind: ChromePageKind | null =
    activeEntry?.kind ?? legacyChromePage;
  const activeSettingsRequest: ChromeSettingsRequest | null =
    activePageKind === "settings"
      ? activeEntry?.settingsRequest ?? legacySettingsRequest
      : null;
  const activeArtifactRequest: ArtifactPageRequest | null =
    activePageKind === "artifacts"
      ? activeEntry?.artifactRequest ?? legacyArtifactRequest
      : null;

  /** 管理页标签：空白标签没有 URL，标签条默认显示「新建标签页」；这里换成对应页面名。 */
  const displayUserTabs = React.useMemo(() => {
    const lang = language ?? getLanguage();
    return userTabs.map((tab) => {
      const kind = pageTabs[tab.id]?.kind;
      return kind ? { ...tab, title: t(lang, `chromePage.title.${kind}`), pageKind: kind } : tab;
    });
  }, [userTabs, pageTabs, language]);

  const nextEntry = React.useCallback((
    kind: ChromePageKind,
    section?: string,
    artifactRequest?: ArtifactPageRequest,
  ): ChromePageTabEntry => {
    if (kind === "settings") {
      return { kind, settingsRequest: { section: section || "general", nonce: ++requestNonceRef.current } };
    }
    return artifactRequest ? { kind, artifactRequest } : { kind };
  }, []);

  /** 打开管理页：同类已存在就直接切过去，否则新建一个标签承载（当前网页保留）。 */
  const openChromePage = React.useCallback(
    (kind: ChromePageKind, section?: string): void => {
      if (kind === "artifacts") return;
      if (!api) return;
      const entry = nextEntry(kind, section);
      const existing = Object.keys(pageTabs).find(
        (id) => pageTabs[id]?.kind === kind && tabs.some((tab) => tab.id === id),
      );
      if (existing) {
        setLegacySettingsRequest(null);
        setLegacyArtifactRequest(null);
        setPageTabs((prev) => ({ ...prev, [existing]: entry }));
        void api.browser.selectTab({ tabId: existing }).catch(() => undefined);
        return;
      }
      const pending = openingRef.current.get(kind);
      if (pending) {
        pending.entry = entry;
        if (pending.tabId) {
          setLegacySettingsRequest(null);
          setLegacyArtifactRequest(null);
          setPageTabs((prev) => ({ ...prev, [pending.tabId!]: entry }));
          void api.browser.selectTab({ tabId: pending.tabId }).catch(() => undefined);
        }
        return;
      }
      const opened: PendingChromeOpen = { entry, tabId: null, promise: Promise.resolve(null) };
      openingRef.current.set(kind, opened);
      opened.promise = Promise.resolve()
        .then(() => api.browser.newTab({}))
        .then((result) => {
          if (result?.ok && result.tabId) {
            const tabId = result.tabId;
            opened.tabId = tabId;
            setLegacySettingsRequest(null);
            setLegacyArtifactRequest(null);
            setPageTabs((prev) => ({ ...prev, [tabId]: opened.entry }));
            return tabId;
          } else {
            // 旧壳层 / 新建失败：退回整页覆盖，功能不丢
            setLegacySettingsRequest(opened.entry.settingsRequest ?? null);
            setChromePage(kind);
            return null;
          }
        })
        .catch(() => {
          setLegacySettingsRequest(opened.entry.settingsRequest ?? null);
          setChromePage(kind);
          return null;
        })
        .finally(() => {
          if (openingRef.current.get(kind) === opened) openingRef.current.delete(kind);
        });
    },
    [api, nextEntry, pageTabs, tabs, setChromePage],
  );

  /** 产物详情每次点击都新建一个管理页标签；当前会话与网页标签保持原样。 */
  const openArtifactPage = React.useCallback(
    (products: ProductFile[], activePath: string): void => {
      if (products.length === 0) return;
      const resolvedPath = products.some((product) => product.path === activePath)
        ? activePath
        : products[0]!.path;
      const artifactRequest: ArtifactPageRequest = {
        products: [...products],
        activePath: resolvedPath,
        nonce: ++requestNonceRef.current,
      };
      const entry: ChromePageTabEntry = { kind: "artifacts", artifactRequest };
      if (!api) {
        setLegacyArtifactRequest(artifactRequest);
        setChromePage("artifacts");
        return;
      }

      const key = `artifact:${artifactRequest.nonce}`;
      const opened: PendingChromeOpen = { entry, tabId: null, promise: Promise.resolve(null) };
      openingRef.current.set(key, opened);
      opened.promise = Promise.resolve()
        .then(() => api.browser.newTab({}))
        .then((result) => {
          if (result?.ok && result.tabId) {
            const tabId = result.tabId;
            opened.tabId = tabId;
            setLegacyArtifactRequest(null);
            setPageTabs((prev) => ({ ...prev, [tabId]: opened.entry }));
            return tabId;
          }
          setLegacyArtifactRequest(opened.entry.artifactRequest ?? null);
          setChromePage("artifacts");
          return null;
        })
        .catch(() => {
          setLegacyArtifactRequest(opened.entry.artifactRequest ?? null);
          setChromePage("artifacts");
          return null;
        })
        .finally(() => {
          if (openingRef.current.get(key) === opened) openingRef.current.delete(key);
        });
    },
    [api, setChromePage],
  );

  const selectArtifact = React.useCallback(
    (path: string): void => {
      if (activeTabId && activeEntry?.kind === "artifacts" && activeEntry.artifactRequest) {
        setPageTabs((prev) => {
          const entry = prev[activeTabId];
          if (!entry?.artifactRequest || entry.artifactRequest.activePath === path) return prev;
          return {
            ...prev,
            [activeTabId]: {
              ...entry,
              artifactRequest: { ...entry.artifactRequest, activePath: path },
            },
          };
        });
        return;
      }
      setLegacyArtifactRequest((prev) => (prev ? { ...prev, activePath: path } : prev));
    },
    [activeEntry, activeTabId],
  );

  /** 关闭管理页标签：关掉这个标签本身（回到上一个网页标签）。 */
  const closeChromePage = React.useCallback((): void => {
    if (activeTabId && pageTabs[activeTabId]) {
      const tabId = activeTabId;
      setPageTabs((prev) => {
        const next = { ...prev };
        delete next[tabId];
        return next;
      });
      void api?.browser.closeTab({ tabId }).catch(() => undefined);
      return;
    }
    setLegacySettingsRequest(null);
    setLegacyArtifactRequest(null);
    setChromePage(null);
  }, [activeTabId, api, pageTabs, setChromePage]);

  /** 管理页内部切页（历史/下载/收藏/密码/设置）：留在同一个标签里。 */
  const switchChromePage = React.useCallback(
    (kind: ChromePageKind, section?: string): void => {
      if (activeTabId && pageTabs[activeTabId]) {
        const entry = nextEntry(kind, section);
        setLegacySettingsRequest(null);
        setLegacyArtifactRequest(null);
        setPageTabs((prev) => ({ ...prev, [activeTabId]: entry }));
        return;
      }
      openChromePage(kind, section);
    },
    [activeTabId, nextEntry, openChromePage, pageTabs],
  );

  /** 管理页里点条目：保留管理页标签，另开新标签打开网页。
   *  旧实现把管理页标签直接导航成网页，关闭后只能回到它的 opener/相邻标签（常是搜索页）；
   *  新开标签的 opener 是管理页本身，关闭新标签就回到历史/收藏列表。 */
  const navigateFromChromePage = React.useCallback(
    (url: string): void => {
      if (!api) {
        setChromePage(null);
        navigate(url);
        return;
      }
      // 管理页是母页：新标签显式带 opener，关闭时回到历史/收藏列表而不是搜索页。
      void api.browser
        .newTab({ url, ...(activeTabId ? { openerTabId: activeTabId } : {}) })
        .catch(() => undefined);
    },
    [activeTabId, api, navigate, setChromePage],
  );

  /** 管理页里的外链：关掉管理页标签，另开新标签（原网页不动）。 */
  const openExternalFromChromePage = React.useCallback(
    (url: string): void => {
      if (activeTabId && pageTabs[activeTabId]) {
        const tabId = activeTabId;
        setPageTabs((prev) => {
          const next = { ...prev };
          delete next[tabId];
          return next;
        });
        void api?.browser
          .closeTab({ tabId })
          .then(() => api?.browser.newTab({ url }))
          .catch(() => undefined);
        return;
      }
      setLegacySettingsRequest(null);
      setLegacyArtifactRequest(null);
      setChromePage(null);
      window.setTimeout(() => {
        void api?.browser.newTab({ url }).catch(() => undefined);
      }, 90);
    },
    [activeTabId, api, pageTabs, setChromePage],
  );

  // tabs 只代表当前可见标签组：切到任务工作区时会整体换成该任务的标签，不能据此裁剪映射，
  // 否则切回普通标签后设置/历史页会退化成空白起始页。tabId 由宿主单调递增且不复用，保留映射安全。

  return {
    activePageKind,
    activeSettingsRequest,
    activeArtifactRequest,
    displayUserTabs,
    openChromePage,
    openArtifactPage,
    selectArtifact,
    closeChromePage,
    switchChromePage,
    navigateFromChromePage,
    openExternalFromChromePage,
  };
}
