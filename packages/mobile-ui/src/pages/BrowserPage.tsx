/**
 * AI 浏览器页：与 Agent 会话并列的第二个"引擎"。
 *
 * 两种形态（对齐用户给的手机端参考）：
 *   normal  —— 顶部是完整工具条：返回 / 地址栏 / 刷新 / 更多。传统浏览器的样子。
 *   capsule —— 地址收成一颗胶囊贴在顶部，页面占满；点胶囊展开成完整面板。
 *
 * 渲染走宿主同源代理（/api/browse），iframe 用宿主地址而不是 srcDoc：
 * 直接 src="https://…" 会被 X-Frame-Options / CSP frame-ancestors 拒掉，这是服务端策略。
 *
 * **数据（收藏/历史/下载/主页）都在宿主**（browserStore.ts → browser.json）：
 * 之前它们是页面里的 useState，"收藏夹"其实只是"本次会话点过的页面"，刷新一次就没了。
 *
 * 与 Agent 的关系：完全独立的上下文（各自历史、各自状态），只有"就此页问 AI"
 * 把正文交出去一次——这是刻意的，双向自动同步会让两边都变得不可预测。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserToolbar } from "../components/BrowserToolbar.js";
import { Icon } from "../icons/index.js";
import type { BrowseApi, BrowsePage } from "../api/browseApi.js";
import type { BookmarkItem, BrowserDataApi, BrowserState, DownloadItem, HistoryItem } from "../api/browserDataApi.js";

export type BrowserMode = "normal" | "capsule";

/** 面板：收藏夹 / 历史 / 下载。手机会话里用覆盖层而不是新窗口。 */
export type BrowserPanel = "none" | "bookmarks" | "history" | "downloads";

export interface BrowserPageProps {
  api: BrowseApi;
  /** 收藏/历史/下载/主页的持久化接口（宿主侧 JSON）。 */
  data: BrowserDataApi;
  initialUrl?: string | null;
  mode: BrowserMode;
  onModeChange: (mode: BrowserMode) => void;
  /** 地址变化时上报（用于下次打开时恢复）。 */
  onUrlChange?: (url: string | null) => void;
  /**
   * 拼 iframe 真正的 src（= 宿主代理地址，带 token）。
   *
   * 为什么不用 srcDoc：把整页 HTML 塞进 DOM 属性里，8MB 上限的页面会变成
   * 一个巨大的字符串驻留内存，而且相对资源、历史、刷新都得自己再实现一遍。
   * 直接让 iframe 指到 /api/browse?url=…，文档由宿主流式返回，
   * 安全边界不变——宿主在那条响应上发的是 CSP sandbox（强制不透明 origin），
   * 所以页面读不到本应用的 localStorage。
   */
  frameSrc: (url: string) => string;
  /** 「就此页问 AI」：交给 App 切回 Agent 并发一条消息。 */
  onAskAboutPage: (payload: { url: string; title: string; text: string }) => void;
  onOpenBrowserSettings: () => void;
}

/** 看起来像网址就补协议，否则当搜索词。 */
export function normalizeAddress(input: string): { kind: "url"; url: string } | { kind: "search"; query: string } {
  const raw = input.trim();
  if (!raw) return { kind: "search", query: "" };
  if (/^https?:\/\//i.test(raw)) return { kind: "url", url: raw };
  // 有空格 → 一定是搜索；没有空格但有点号且带常见 TLD → 当域名
  if (!/\s/.test(raw) && /^[\w-]+(\.[\w-]+)+([/?#].*)?$/i.test(raw)) {
    return { kind: "url", url: "https://" + raw };
  }
  return { kind: "search", query: raw };
}

/** 从 URL 取一个可读的短名（收藏夹和历史里的兜底标题）。 */
function shortHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function formatWhen(at: number): string {
  if (!at) return "";
  const date = new Date(at);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const hhmm = String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
  return sameDay ? hhmm : date.getMonth() + 1 + "月" + date.getDate() + "日 " + hhmm;
}

export function BrowserPage(props: BrowserPageProps) {
  const { api, data, initialUrl, mode, onModeChange, onUrlChange, frameSrc, onAskAboutPage, onOpenBrowserSettings } = props;
  const [address, setAddress] = useState(initialUrl ?? "");
  const [draft, setDraft] = useState(initialUrl ?? "");
  const [page, setPage] = useState<BrowsePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [panel, setPanel] = useState<BrowserPanel>("none");
  const [browserData, setBrowserData] = useState<BrowserState>({
    home: "https://www.bing.com",
    bookmarks: [],
    history: [],
    downloads: [],
  });
  const requestSeq = useRef(0);

  const reloadData = useCallback(async () => {
    try {
      setBrowserData(await data.state());
    } catch {
      // 宿主没起来时不该让浏览器页崩掉：用空数据继续
    }
  }, [data]);

  useEffect(() => {
    void reloadData();
  }, [reloadData]);

  const load = useCallback(
    async (input: string) => {
      setPanel("none");
      const target = normalizeAddress(input);
      if (target.kind === "search") {
        if (!target.query) return;
        setLoading(true);
        setError(null);
        try {
          const landing = await api.searchUrl(target.query);
          setAddress(landing);
          setDraft(landing);
          onUrlChange?.(landing);
          const next = await api.fetchPage(landing);
          setPage(next);
          void data.visit(next.url, next.title).then(reloadData);
        } catch (err) {
          setError(err instanceof Error ? err.message : "打开失败");
          setPage(null);
        } finally {
          setLoading(false);
        }
        return;
      }
      const seq = ++requestSeq.current;
      setLoading(true);
      setError(null);
      setAddress(target.url);
      onUrlChange?.(target.url);
      try {
        const next = await api.fetchPage(target.url);
        // 只接受最后一次请求的结果：地址栏连点两下时，慢的那次不该覆盖快的
        if (seq !== requestSeq.current) return;
        setPage(next);
        void data.visit(next.url, next.title).then(reloadData);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setError(err instanceof Error ? err.message : "无法打开该页面");
        setPage(null);
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [api, data, onUrlChange, reloadData],
  );

  useEffect(() => {
    if (initialUrl && !page) void load(initialUrl);
    // 只在首次挂载时打开初始地址；后续由用户操作驱动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentEntry = useMemo(
    () => (page ? { url: page.url, title: page.title } : address ? { url: address, title: address } : null),
    [page, address],
  );

  const currentBookmark = currentEntry
    ? browserData.bookmarks.find((item) => item.url === currentEntry.url) ?? null
    : null;

  /**
   * 收藏是**开关**：已收藏就删除。
   * 之前只在内存里增删，重启即丢——用户以为"收藏功能坏了"。
   */
  const toggleBookmark = async () => {
    if (!currentEntry) return;
    try {
      const bookmarks = currentBookmark
        ? await data.removeBookmark(currentBookmark.id)
        : await data.bookmark(currentEntry.url, page?.title ?? shortHost(currentEntry.url));
      setBrowserData((prev) => ({ ...prev, bookmarks }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "收藏失败");
    }
  };

  const [asking, setAsking] = useState(false);
  const ask = async () => {
    if (!currentEntry || asking) return;
    setAsking(true);
    setShowMore(false);
    try {
      const payload = await api.pageText(currentEntry.url);
      onAskAboutPage(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "抓取网页正文失败");
    } finally {
      setAsking(false);
    }
  };

  const doShare = async () => {
    if (!currentEntry) return;
    const shareTarget = currentEntry.url;
    if (navigator.share) {
      try {
        await navigator.share({ title: currentEntry.title, url: shareTarget });
        return;
      } catch {
        // 用户取消或平台不支持：落到剪贴板
      }
    }
    try {
      await navigator.clipboard.writeText(shareTarget);
      setError(null);
    } catch {
      setError("当前环境不支持分享，请长按地址栏复制");
    }
  };

  /** 回到起始页（不改变已保存的主页设置）。 */
  const goHome = () => {
    setPanel("none");
    setAddress(browserData.home);
    setDraft(browserData.home);
    setPage(null);
    onUrlChange?.(null);
  };

  const openPanel = (next: BrowserPanel) => {
    setPanel(next);
    setShowMore(false);
    setExpanded(false);
  };

  const renderRow = (item: { id: string; url: string; title: string }, extra: string, onRemove: () => void, open: () => void) => (
    <li key={item.id} className="browser-row">
      <button type="button" className="browser-row-main" onClick={open}>
        <span className="browser-row-title">{item.title || shortHost(item.url)}</span>
        <span className="browser-row-url">{shortHost(item.url)}</span>
      </button>
      <span className="browser-row-extra">{extra}</span>
      <button type="button" className="browser-row-del" onClick={onRemove} aria-label="删除">
        <Icon name="trash" size={13} />
      </button>
    </li>
  );

  return (
    <div className={`browser-page browser-page-${mode}`}>
      <BrowserToolbar
        mode={mode}
        expanded={expanded}
        onToggleExpanded={() => setExpanded((prev) => !prev)}
        address={address}
        draft={draft}
        title={page?.title ?? ""}
        loading={loading}
        onDraftChange={setDraft}
        onSubmit={() => {
          setExpanded(false);
          setShowMore(false);
          void load(draft);
        }}
        onReload={() => void load(address)}
        onHome={goHome}
        onModeChange={onModeChange}
        moreOpen={showMore}
        onToggleMore={() => setShowMore((prev) => !prev)}
        moreItems={[
          { key: "reload", icon: "reload", label: "刷新", onSelect: () => void load(address) },
          {
            key: "bookmark",
            icon: "bookmark",
            label: currentBookmark ? "取消收藏" : "收藏",
            onSelect: () => void toggleBookmark(),
          },
          { key: "bookmarks", icon: "bookmark", label: "收藏夹", onSelect: () => openPanel("bookmarks") },
          { key: "history", icon: "history", label: "历史记录", onSelect: () => openPanel("history") },
          { key: "downloads", icon: "download", label: "下载记录", onSelect: () => openPanel("downloads") },
          { key: "share", icon: "share", label: "分享", onSelect: () => void doShare() },
          { key: "ask", icon: "agent", label: "就此页问 AI", onSelect: () => void ask() },
          {
            key: "home",
            icon: "globe",
            label: "设为主页",
            onSelect: () => {
              setShowMore(false);
              if (!currentEntry) return;
              // 主页只接受 http(s)：宿主侧也会再校验一次（browserStore.setHome）
              void data.setHome(currentEntry.url).then(() =>
                setBrowserData((prev) => ({ ...prev, home: currentEntry.url })),
              );
            },
          },
          { key: "settings", icon: "settings", label: "浏览器设置", onSelect: () => { setShowMore(false); onOpenBrowserSettings(); } },
        ]}
      />

      <div className="browser-frame-wrap">
        {loading ? (
          <div className="browser-loading">
            <Icon name="loading" size={22} className="browser-spin" />
            <span>正在打开…</span>
          </div>
        ) : null}
        {error ? (
          <div className="browser-error">
            <Icon name="warning" size={18} />
            <span className="browser-error-text">{error}</span>
            <button type="button" onClick={() => void load(address)}>重试</button>
          </div>
        ) : null}

        {/*
          起始页：主页 + 收藏夹 + 最近访问 + 下载。
          这是"新标签页"的位置——之前这里是空白加一句提示，等于把浏览器最有用的一屏浪费掉了。
        */}
        {!page && !loading && !error && panel === "none" ? (
          <div className="browser-start">
            <div className="browser-start-card">
              <div className="browser-start-home">
                <Icon name="globe" size={15} />
                <span className="browser-start-home-url">{shortHost(browserData.home)}</span>
                <button type="button" className="browser-start-go" onClick={() => void load(browserData.home)}>
                  打开主页
                </button>
              </div>
              <div className="browser-start-sub">在顶部输入网址，或直接说想搜什么</div>
            </div>

            {browserData.bookmarks.length > 0 ? (
              <section className="browser-start-section">
                <div className="browser-start-head">
                  <span>收藏夹</span>
                  <button type="button" onClick={() => openPanel("bookmarks")}>全部 {browserData.bookmarks.length}</button>
                </div>
                <div className="browser-tiles">
                  {browserData.bookmarks.slice(0, 8).map((item) => (
                    <button key={item.id} type="button" className="browser-tile" onClick={() => void load(item.url)}>
                      <span className="browser-tile-name">{item.title || shortHost(item.url)}</span>
                      <span className="browser-tile-host">{shortHost(item.url)}</span>
                    </button>
                  ))}
                </div>
              </section>
            ) : null}

            {browserData.history.length > 0 ? (
              <section className="browser-start-section">
                <div className="browser-start-head">
                  <span>最近访问</span>
                  <button type="button" onClick={() => openPanel("history")}>全部 {browserData.history.length}</button>
                </div>
                <ul className="browser-rows">
                  {browserData.history.slice(0, 6).map((item) => (
                    <li key={item.id} className="browser-row">
                      <button type="button" className="browser-row-main" onClick={() => void load(item.url)}>
                        <span className="browser-row-title">{item.title || shortHost(item.url)}</span>
                        <span className="browser-row-url">{shortHost(item.url)}</span>
                      </button>
                      <span className="browser-row-extra">{formatWhen(item.visitedAt)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        ) : null}

        {/* 收藏夹面板 */}
        {panel === "bookmarks" ? (
          <div className="browser-panel">
            <div className="browser-panel-head">
              <button type="button" className="browser-panel-back" onClick={() => setPanel("none")} aria-label="返回">
                <Icon name="back" size={16} />
              </button>
              <span className="browser-panel-title">收藏夹</span>
              <span className="browser-panel-count">{browserData.bookmarks.length} 条</span>
            </div>
            {browserData.bookmarks.length === 0 ? (
              <div className="browser-panel-empty">还没有收藏。打开网页后点「更多 → 收藏」。</div>
            ) : (
              <ul className="browser-rows">
                {browserData.bookmarks.map((item: BookmarkItem) =>
                  renderRow(item, formatWhen(item.createdAt), () => {
                    void data.removeBookmark(item.id).then((bookmarks) => setBrowserData((prev) => ({ ...prev, bookmarks })));
                  }, () => void load(item.url)),
                )}
              </ul>
            )}
          </div>
        ) : null}

        {/* 历史面板 */}
        {panel === "history" ? (
          <div className="browser-panel">
            <div className="browser-panel-head">
              <button type="button" className="browser-panel-back" onClick={() => setPanel("none")} aria-label="返回">
                <Icon name="back" size={16} />
              </button>
              <span className="browser-panel-title">历史记录</span>
              <button
                type="button"
                className="browser-panel-clear"
                onClick={async () => {
                  await data.clearHistory();
                  setBrowserData((prev) => ({ ...prev, history: [] }));
                }}
              >
                清除
              </button>
            </div>
            {browserData.history.length === 0 ? (
              <div className="browser-panel-empty">还没有浏览记录。</div>
            ) : (
              <ul className="browser-rows">
                {browserData.history.map((item: HistoryItem) =>
                  renderRow(item, formatWhen(item.visitedAt), () => {
                    void data.removeHistory(item.id).then((history) => setBrowserData((prev) => ({ ...prev, history })));
                  }, () => void load(item.url)),
                )}
              </ul>
            )}
          </div>
        ) : null}

        {/* 下载记录面板 */}
        {panel === "downloads" ? (
          <div className="browser-panel">
            <div className="browser-panel-head">
              <button type="button" className="browser-panel-back" onClick={() => setPanel("none")} aria-label="返回">
                <Icon name="back" size={16} />
              </button>
              <span className="browser-panel-title">下载记录</span>
              <button
                type="button"
                className="browser-panel-clear"
                onClick={async () => {
                  await data.clearDownloads();
                  setBrowserData((prev) => ({ ...prev, downloads: [] }));
                }}
              >
                清除
              </button>
            </div>
            {browserData.downloads.length === 0 ? (
              <div className="browser-panel-empty">
                还没有下载。手机上通过浏览器下载文件需要宿主代理写盘，这一步尚未开放——
                这里显示的是 Agent 侧产出的下载记录。
              </div>
            ) : (
              <ul className="browser-rows">
                {browserData.downloads.map((item: DownloadItem) => (
                  <li key={item.id} className="browser-row">
                    <span className="browser-row-main browser-row-static">
                      <span className="browser-row-title">{item.name || shortHost(item.url)}</span>
                      <span className="browser-row-url">
                        {formatBytes(item.bytes)} · {item.status === "failed" ? "失败" : "完成"}
                      </span>
                    </span>
                    <span className="browser-row-extra">{formatWhen(item.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : null}

        {page && !error && panel === "none" ? (
          <iframe
            className="browser-frame"
            title={page.title || "网页"}
            src={frameSrc(page.url)}
            // sandbox 与宿主响应的 CSP sandbox 是同一件事的两层：attr 决定能力，
            // CSP 决定 origin 是否透明。两层都留着，少一层都可能被某个 WebView 忽略。
            sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox"
            referrerPolicy="no-referrer"
          />
        ) : null}
      </div>
    </div>
  );
}
