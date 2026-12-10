/**
 * 浏览器数据（收藏夹 / 历史 / 下载记录 / 默认主页）——宿主侧持久化。
 *
 * 为什么必须在宿主：这些数据要跨重启、跨页面存活。之前它们全是 BrowserPage 里的
 * `useState`，刷新一次就没了——用户看到的"收藏夹"其实只是"本次会话点过的页面"。
 * PC 端对应 BookmarksStore / BrowserHistoryStore / 下载记录三份文件，这里合成一份
 * （手机数据量小，三个文件只是三倍 IO）。
 */
import fs from "node:fs";
import path from "node:path";

export interface BrowserBookmark {
  id: string;
  url: string;
  title: string;
  createdAt: number;
}

export interface BrowserHistoryItem {
  id: string;
  url: string;
  title: string;
  visitedAt: number;
  /** 访问次数：同一个 URL 只保留一条，次数累加（与 PC 的历史聚合一致）。 */
  visits: number;
}

export interface BrowserDownload {
  id: string;
  url: string;
  name: string;
  bytes: number;
  status: "done" | "failed";
  at: number;
  /** 落盘路径（宿主下载到数据目录）。 */
  path?: string;
}

/** 用户手动钉在起始页的快捷方式（与"按访问次数自动生成"并存）。 */
export interface BrowserShortcut {
  id: string;
  url: string;
  title: string;
  createdAt: number;
}

export interface BrowserState {
  home: string;
  bookmarks: BrowserBookmark[];
  history: BrowserHistoryItem[];
  downloads: BrowserDownload[];
  /** 手动添加的快捷方式（PC 的新标签页也能钉站点）。 */
  shortcuts: BrowserShortcut[];
}

const MAX_SHORTCUTS = 12;

const MAX_HISTORY = 500;
const MAX_DOWNLOADS = 100;

function emptyState(): BrowserState {
  // home 留空 = 用自带起始页（见 BrowserPage 的同名注释）
  return { home: "", bookmarks: [], history: [], downloads: [], shortcuts: [] };
}

export class BrowserStore {
  readonly file: string;
  private state: BrowserState;
  private writeTimer: NodeJS.Timeout | null = null;

  constructor(private readonly dataDir: string, private readonly now: () => number = () => Date.now()) {
    this.file = path.join(dataDir, "browser.json");
    this.state = this.load();
  }

  private load(): BrowserState {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<BrowserState>;
      return {
        home: typeof raw.home === "string" ? raw.home : emptyState().home,
        bookmarks: Array.isArray(raw.bookmarks) ? raw.bookmarks.filter((item) => item && typeof item.url === "string") : [],
        history: Array.isArray(raw.history) ? raw.history.filter((item) => item && typeof item.url === "string") : [],
        downloads: Array.isArray(raw.downloads) ? raw.downloads.filter((item) => item && typeof item.url === "string") : [],
        shortcuts: Array.isArray(raw.shortcuts) ? raw.shortcuts.filter((item) => item && typeof item.url === "string") : [],
      };
    } catch {
      // 首次启动或文件损坏：从空开始，不阻塞宿主
      return emptyState();
    }
  }

  private save(): void {
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      try {
        fs.mkdirSync(this.dataDir, { recursive: true });
        const tmp = this.file + ".tmp";
        fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), "utf8");
        fs.renameSync(tmp, this.file);
      } catch {
        // 写失败不影响浏览：下次操作再写
      }
    }, 400);
    this.writeTimer.unref?.();
  }

  flush(): void {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2), "utf8");
    } catch {
      // 忽略
    }
  }

  snapshot(): BrowserState {
    return {
      home: this.state.home,
      bookmarks: [...this.state.bookmarks],
      history: [...this.state.history],
      downloads: [...this.state.downloads],
      shortcuts: [...this.state.shortcuts],
    };
  }

  /** 钉一个快捷方式；重复 URL 返回 null（不重复钉）。 */
  addShortcut(url: string, title: string): BrowserShortcut | null {
    const clean = url.trim();
    if (!/^https?:\/\//i.test(clean)) return null;
    if (this.state.shortcuts.some((item) => item.url === clean)) return null;
    const shortcut: BrowserShortcut = {
      id: "sc-" + this.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
      url: clean,
      title: title.trim() || clean,
      createdAt: this.now(),
    };
    this.state.shortcuts = [...this.state.shortcuts, shortcut].slice(-MAX_SHORTCUTS);
    this.save();
    return shortcut;
  }

  removeShortcut(id: string): boolean {
    const before = this.state.shortcuts.length;
    this.state.shortcuts = this.state.shortcuts.filter((item) => item.id !== id);
    if (this.state.shortcuts.length === before) return false;
    this.save();
    return true;
  }

  setHome(url: string): string {
    const next = url.trim();
    // 空串 = 恢复"使用自带起始页"
    if (!next) {
      this.state.home = "";
      this.save();
      return "";
    }
    if (!/^https?:\/\//i.test(next)) return this.state.home;
    this.state.home = next;
    this.save();
    return next;
  }

  addBookmark(url: string, title: string): BrowserBookmark | null {
    const clean = url.trim();
    if (!/^https?:\/\//i.test(clean)) return null;
    if (this.state.bookmarks.some((item) => item.url === clean)) return null;
    const bookmark: BrowserBookmark = {
      id: "bm-" + this.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
      url: clean,
      title: title.trim() || clean,
      createdAt: this.now(),
    };
    this.state.bookmarks = [bookmark, ...this.state.bookmarks].slice(0, 300);
    this.save();
    return bookmark;
  }

  removeBookmark(id: string): boolean {
    const before = this.state.bookmarks.length;
    this.state.bookmarks = this.state.bookmarks.filter((item) => item.id !== id);
    if (this.state.bookmarks.length === before) return false;
    this.save();
    return true;
  }

  recordVisit(url: string, title: string): void {
    const clean = url.trim();
    if (!/^https?:\/\//i.test(clean)) return;
    const existing = this.state.history.find((item) => item.url === clean);
    if (existing) {
      existing.visitedAt = this.now();
      existing.visits += 1;
      if (title.trim()) existing.title = title.trim();
    } else {
      this.state.history = [
        {
          id: "h-" + this.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
          url: clean,
          title: title.trim() || clean,
          visitedAt: this.now(),
          visits: 1,
        },
        ...this.state.history,
      ].slice(0, MAX_HISTORY);
    }
    this.save();
  }

  clearHistory(): number {
    const count = this.state.history.length;
    this.state.history = [];
    this.save();
    return count;
  }

  removeHistory(id: string): boolean {
    const before = this.state.history.length;
    this.state.history = this.state.history.filter((item) => item.id !== id);
    if (this.state.history.length === before) return false;
    this.save();
    return true;
  }

  recordDownload(input: Omit<BrowserDownload, "id" | "at">): BrowserDownload {
    const entry: BrowserDownload = {
      ...input,
      id: "d-" + this.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
      at: this.now(),
    };
    this.state.downloads = [entry, ...this.state.downloads].slice(0, MAX_DOWNLOADS);
    this.save();
    return entry;
  }

  clearDownloads(): number {
    const count = this.state.downloads.length;
    this.state.downloads = [];
    this.save();
    return count;
  }
}
