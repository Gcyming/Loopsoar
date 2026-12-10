/**
 * 浏览器数据 API：收藏夹 / 历史 / 下载记录 / 默认主页。
 *
 * 全部持久化在宿主（<dataDir>/browser.json）：之前这些是页面里的 useState，
 * 刷新一次就没了——用户看到的"收藏夹"其实只是"本次会话点过的页面"。
 */
import type { HostHttp } from "./http.js";
import { asNumber, asRecord, asString } from "./frames.js";

export interface BookmarkItem {
  id: string;
  url: string;
  title: string;
  createdAt: number;
}

export interface HistoryItem {
  id: string;
  url: string;
  title: string;
  visitedAt: number;
  visits: number;
}

export interface DownloadItem {
  id: string;
  url: string;
  name: string;
  bytes: number;
  status: "done" | "failed";
  at: number;
  path?: string;
}

/** 用户手动钉在起始页的快捷方式。 */
export interface ShortcutItem {
  id: string;
  url: string;
  title: string;
  createdAt: number;
}

export interface BrowserState {
  home: string;
  bookmarks: BookmarkItem[];
  history: HistoryItem[];
  downloads: DownloadItem[];
  shortcuts: ShortcutItem[];
}

export interface BrowserDataApi {
  state: () => Promise<BrowserState>;
  setHome: (url: string) => Promise<void>;
  visit: (url: string, title: string) => Promise<void>;
  bookmark: (url: string, title: string) => Promise<BookmarkItem[]>;
  removeBookmark: (id: string) => Promise<BookmarkItem[]>;
  clearHistory: () => Promise<void>;
  removeHistory: (id: string) => Promise<HistoryItem[]>;
  clearDownloads: () => Promise<void>;
  /** 钉一个快捷方式到起始页；已存在时返回原状态（不重复钉）。 */
  addShortcut: (url: string, title: string) => Promise<BrowserState>;
  removeShortcut: (id: string) => Promise<BrowserState>;
}

function asBookmark(value: unknown): BookmarkItem | null {
  const record = asRecord(value);
  const id = asString(record?.id);
  const url = asString(record?.url);
  if (!id || !url) return null;
  return { id, url, title: asString(record?.title) ?? url, createdAt: asNumber(record?.createdAt) ?? 0 };
}

function asHistory(value: unknown): HistoryItem | null {
  const record = asRecord(value);
  const id = asString(record?.id);
  const url = asString(record?.url);
  if (!id || !url) return null;
  return {
    id,
    url,
    title: asString(record?.title) ?? url,
    visitedAt: asNumber(record?.visitedAt) ?? 0,
    visits: asNumber(record?.visits) ?? 1,
  };
}

function asDownload(value: unknown): DownloadItem | null {
  const record = asRecord(value);
  const id = asString(record?.id);
  const url = asString(record?.url);
  if (!id || !url) return null;
  return {
    id,
    url,
    name: asString(record?.name) ?? url,
    bytes: asNumber(record?.bytes) ?? 0,
    status: record?.status === "failed" ? "failed" : "done",
    at: asNumber(record?.at) ?? 0,
    ...(asString(record?.path) ? { path: asString(record?.path) } : {}),
  };
}

function asShortcut(value: unknown): ShortcutItem | null {
  const record = asRecord(value);
  const id = asString(record?.id);
  const url = asString(record?.url);
  if (!id || !url) return null;
  return { id, url, title: asString(record?.title) ?? url, createdAt: asNumber(record?.createdAt) ?? 0 };
}

export function createBrowserDataApi(http: HostHttp): BrowserDataApi {
  const listOf = <T,>(value: unknown, parse: (item: unknown) => T | null): T[] =>
    (Array.isArray(value) ? value : []).map(parse).filter((item): item is T => item !== null);

  return {
    async state() {
      const data = await http.getJson<Record<string, unknown>>("/api/browser/state");
      return {
        home: asString(data.home) ?? "https://www.bing.com",
        bookmarks: listOf(data.bookmarks, asBookmark),
        history: listOf(data.history, asHistory),
        downloads: listOf(data.downloads, asDownload),
        shortcuts: listOf(data.shortcuts, asShortcut),
      };
    },
    async setHome(url) {
      await http.postJson("/api/browser/home", { url });
    },
    async visit(url, title) {
      await http.postJson("/api/browser/visit", { url, title });
    },
    async bookmark(url, title) {
      const data = await http.postJson<Record<string, unknown>>("/api/browser/bookmark", { url, title });
      return listOf(data.bookmarks, asBookmark);
    },
    async removeBookmark(id) {
      const data = await http.postJson<Record<string, unknown>>("/api/browser/bookmark/remove", { id });
      return listOf(data.bookmarks, asBookmark);
    },
    async clearHistory() {
      await http.postJson("/api/browser/history/clear", {});
    },
    async removeHistory(id) {
      const data = await http.postJson<Record<string, unknown>>("/api/browser/history/remove", { id });
      return listOf(data.history, asHistory);
    },
    async clearDownloads() {
      await http.postJson("/api/browser/downloads/clear", {});
    },
    async addShortcut(url, title) {
      const data = await http.postJson<Record<string, unknown>>("/api/browser/shortcut", { url, title });
      const state = asRecord(data.state);
      return {
        home: asString(state?.home) ?? "",
        bookmarks: listOf(state?.bookmarks, asBookmark),
        history: listOf(state?.history, asHistory),
        downloads: listOf(state?.downloads, asDownload),
        shortcuts: listOf(state?.shortcuts, asShortcut),
      };
    },
    async removeShortcut(id) {
      const data = await http.postJson<Record<string, unknown>>("/api/browser/shortcut/remove", { id });
      const state = asRecord(data.state);
      return {
        home: asString(state?.home) ?? "",
        bookmarks: listOf(state?.bookmarks, asBookmark),
        history: listOf(state?.history, asHistory),
        downloads: listOf(state?.downloads, asDownload),
        shortcuts: listOf(state?.shortcuts, asShortcut),
      };
    },
  };
}
