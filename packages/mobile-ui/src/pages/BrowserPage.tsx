/**
 * AI 浏览器页：与 Agent 会话并列的第二个"引擎"。
 *
 * 结构对齐 PC 的浏览器（BrowserChrome + StartPage + 各浮层）：
 *   · 工具条：后退 / 地址栏（内嵌收藏星标）/ 前进 / 刷新 / 更多
 *   · 起始页：搜索框 + 快捷方式网格 + 收藏夹 + 最近访问
 *   · 结果页：**原生列表**（宿主解析搜索页得到，见 /api/browse/results）
 *   · 页面：iframe 指到宿主同源代理
 *   · 浮层：收藏夹 / 历史 / 下载（可删除、可清空）
 *
 * 为什么搜索要原生渲染而不是把 SERP 塞进 iframe：
 * Bing / 百度结果页重度依赖 JS 与同源能力，在无 same-origin 的 sandbox iframe 里
 * 只剩一个空白框加几个巨大图标（实测）。PC 用的是真 WebContentsView，没有这个限制；
 * 手机端要它可用，只能由宿主解析成结构化结果、前端原生画。
 *
 * 数据（收藏/历史/下载/主页）都在宿主（browserStore.ts → browser.json），跨重启存活。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserToolbar } from "../components/BrowserToolbar.js";
import { Icon } from "../icons/index.js";
import type { BrowseApi, BrowsePage, BrowseResultItem } from "../api/browseApi.js";
import type { BookmarkItem, BrowserDataApi, BrowserState, DownloadItem, HistoryItem } from "../api/browserDataApi.js";

export type BrowserMode = "normal" | "capsule";

/** 面板：收藏夹 / 历史 / 下载。手机会话里用覆盖层而不是新窗口。 */
export type BrowserPanel = "none" | "bookmarks" | "history" | "downloads";

/** 主视图：起始页 / 搜索结果 / 网页。 */
type View = "start" | "results" | "page";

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

/** 从 URL 取一个可读的短名（收藏夹、历史、快捷方式的兜底标题）。 */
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
  const hhmm = String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
  if (date.toDateString() === now.toDateString()) return hhmm;
  return date.getMonth() + 1 + "月" + date.getDate() + "日 " + hhmm;
}

/**
 * 主页留空 = 使用自带起始页。
 *
 * 用户要求"像 PC 一样用自制搜索主页，再选用搜索引擎搜索"——
 * 把 home 默认设成搜索引擎首页，一打开浏览器就是 bing 的空白框，等于把我们的起始页废掉了。
 * 现在默认空，起始页即主页；用户主动「设为主页」才会换成某个站点。
 */
const EMPTY_STATE: BrowserState = { home: "", bookmarks: [], history: [], downloads: [] };

/** 历史栈里的一项：一个网页或一份搜索结果。 */
type NavEntry = { kind: "page"; url: string } | { kind: "results"; query: string };

export function BrowserPage(props: BrowserPageProps) {
  const { api, data, initialUrl, mode, onModeChange, onUrlChange, frameSrc, onAskAboutPage, onOpenBrowserSettings } = props;

  const [view, setView] = useState<View>(initialUrl ? "page" : "start");
  const [address, setAddress] = useState(initialUrl ?? "");
  const [draft, setDraft] = useState("");
  const [page, setPage] = useState<BrowsePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [panel, setPanel] = useState<BrowserPanel>("none");
  const [browserData, setBrowserData] = useState<BrowserState>(EMPTY_STATE);
  const [asking, setAsking] = useState(false);
  /**
   * 阅读模式：把宿主抽取的正文直接排版出来。
   *
   * 为什么需要它：很多中文站点（公众号、CSDN、知乎）在**无 same-origin 的 sandbox iframe**
   * 里会渲染成空白——它们的前端脚本依赖 cookie/localStorage 才肯出内容。
   * PC 用真 WebContentsView 没有这个限制，手机端代理做不到。
   * 阅读模式是同一份正文的纯文本视图：不要排版也要能读到字。
   */
  const [reading, setReading] = useState<{ title: string; text: string } | null>(null);
  // 搜索结果页
  const [results, setResults] = useState<BrowseResultItem[]>([]);
  const [resultMeta, setResultMeta] = useState<{ query: string; engine: string; fellBack: boolean; failures: string[] } | null>(null);
  /**
   * 导航栈：后退/前进。
   *
   * PC 有真 WebContents 的历史栈，手机端没有，所以自己维护。
   * 存的是"用户看过什么"——**包括搜索结果页**：
   * 从结果点进网页后退，应该回到那份结果列表，而不是回到起始页
   * （只存 URL 的旧实现就会退回起始页，用户得重新搜一次）。
   * 不存滚动位置：手机上回到上一页重新加载更符合直觉。
   */
  const [nav, setNav] = useState<{ entries: NavEntry[]; index: number }>({ entries: [], index: -1 });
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

  const pushNav = useCallback((entry: NavEntry) => {
    setNav((prev) => {
      // 从历史里回退后再打开新东西：丢弃"前进"分支（与浏览器一致）
      const kept = prev.entries.slice(0, prev.index + 1);
      const last = kept[kept.length - 1];
      const same =
        last && last.kind === entry.kind && (entry.kind === "page" ? last.kind === "page" && last.url === entry.url : last.kind === "results" && last.query === entry.query);
      if (same) return { entries: kept, index: kept.length - 1 };
      const entries = [...kept, entry].slice(-50);
      return { entries, index: entries.length - 1 };
    });
  }, []);

  const openPage = useCallback(
    async (url: string, options: { record?: boolean } = {}) => {
      const seq = ++requestSeq.current;
      setLoading(true);
      setError(null);
      setPanel("none");
      setAddress(url);
      setDraft("");
      onUrlChange?.(url);
      try {
        const next = await api.fetchPage(url);
        // 只接受最后一次请求的结果：连点两个链接时，慢的那次不该覆盖快的
        if (seq !== requestSeq.current) return;
        setPage(next);
        setView("page");
        if (options.record !== false) pushNav({ kind: "page", url: next.url });
        void data.visit(next.url, next.title).then(reloadData);
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setError(err instanceof Error ? err.message : "无法打开该页面");
        setPage(null);
        setView("page");
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [api, data, onUrlChange, pushNav, reloadData],
  );

  /** 搜索：把结果画成原生列表（见文件头注释）。 */
  const runSearch = useCallback(async (query: string, options: { record?: boolean } = {}) => {
    if (options.record !== false) pushNav({ kind: "results", query });
    setPanel("none");
    setLoading(true);
    setError(null);
    setDraft("");
    setAddress("");
    setPage(null);
    setView("results");
    try {
      const data2 = await api.results(query);
      setResults(data2.items);
      setResultMeta({ query, engine: data2.engine, fellBack: data2.fellBack, failures: data2.failures });
    } catch (err) {
      setResults([]);
      setResultMeta({ query, engine: "?", fellBack: false, failures: [err instanceof Error ? err.message : String(err)] });
    } finally {
      setLoading(false);
    }
  }, [api, pushNav]);

  const submit = useCallback(
    (input: string) => {
      setShowMore(false);
      const target = normalizeAddress(input);
      if (target.kind === "search") {
        if (!target.query) return;
        void runSearch(target.query);
        return;
      }
      setReading(null);
      void openPage(target.url);
    },
    [openPage, runSearch],
  );

  useEffect(() => {
    if (initialUrl) void openPage(initialUrl, { record: true });
    // 只在首次挂载时打开初始地址；后续由用户操作驱动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentBookmark: BookmarkItem | null = useMemo(() => {
    if (!address || view !== "page") return null;
    return browserData.bookmarks.find((item) => item.url === address) ?? null;
  }, [address, view, browserData.bookmarks]);

  const toggleBookmark = useCallback(async () => {
    if (!address) return;
    try {
      const bookmarks = currentBookmark
        ? await data.removeBookmark(currentBookmark.id)
        : await data.bookmark(address, page?.title ?? shortHost(address));
      setBrowserData((prev) => ({ ...prev, bookmarks }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "收藏失败");
    }
  }, [address, currentBookmark, data, page]);

  /** 把栈里的一项变成当前视图（后退/前进共用）。 */
  const applyEntry = useCallback(
    (entry: NavEntry) => {
      if (entry.kind === "results") void runSearch(entry.query, { record: false });
      else void openPage(entry.url, { record: false });
    },
    [openPage, runSearch],
  );

  /**
   * 后退/前进。
   *
   * 关键：**副作用必须在 setState 的 updater 外面**。
   * 上一版把 applyEntry 写在 setNav(prev => ...) 里，updater 在 React 里可能被调用多次
   * （StrictMode 双调用、并发渲染重放），于是后退时一帧内加载了两次、且顺序不可控——
   * 表现就是"点后退有时回到结果、有时回到空白"。
   */
  const goBack = useCallback(() => {
    if (nav.index <= 0) return;
    const index = nav.index - 1;
    setNav({ entries: nav.entries, index });
    applyEntry(nav.entries[index]!);
  }, [applyEntry, nav]);

  const goForward = useCallback(() => {
    if (nav.index >= nav.entries.length - 1) return;
    const index = nav.index + 1;
    setNav({ entries: nav.entries, index });
    applyEntry(nav.entries[index]!);
  }, [applyEntry, nav]);

  const goHome = () => {
    setPanel("none");
    setView("start");
    setAddress("");
    setDraft("");
    setPage(null);
    setResults([]);
    setResultMeta(null);
    setError(null);
    onUrlChange?.(null);
  };

  const ask = async () => {
    if (!address || asking) return;
    setAsking(true);
    setShowMore(false);
    try {
      const payload = await api.pageText(address);
      onAskAboutPage(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "抓取网页正文失败");
    } finally {
      setAsking(false);
    }
  };

  /** 阅读模式：抓正文并就地显示（不离开浏览器）。 */
  const openReadingMode = async () => {
    if (!address) return;
    setShowMore(false);
    setAsking(true);
    try {
      const payload = await api.pageText(address);
      setReading({ title: payload.title || address, text: payload.text });
      setPanel("none");
    } catch (err) {
      setError(err instanceof Error ? err.message : "抓取正文失败");
    } finally {
      setAsking(false);
    }
  };

  const doShare = async () => {
    if (!address) return;
    if (navigator.share) {
      try {
        await navigator.share({ title: page?.title ?? address, url: address });
        return;
      } catch {
        // 用户取消或平台不支持：落到剪贴板
      }
    }
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      setError("当前环境不支持分享，请长按地址栏复制");
    }
  };

  const openPanel = (next: BrowserPanel) => {
    setPanel(next);
    setShowMore(false);
  };

  /**
   * 快捷方式 = 访问次数最多的站点。
   *
   * PC 的新标签页也是"常用站点网格"（StartPageShortcuts）。这里用历史里的访问次数排序，
   * 没有额外维护一份"置顶"数据——用户访问多了自然就上去了。
   */
  const shortcuts = useMemo(
    () => [...browserData.history].sort((a, b) => b.visits - a.visits).slice(0, 8),
    [browserData.history],
  );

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
        onModeChange={onModeChange}
        address={address}
        draft={draft}
        title={view === "page" ? page?.title ?? "" : view === "results" ? resultMeta?.query ?? "" : ""}
        loading={loading}
        canBack={nav.index > 0}
        canForward={nav.index >= 0 && nav.index < nav.entries.length - 1}
        bookmarked={Boolean(currentBookmark)}
        onDraftChange={setDraft}
        onSubmit={() => submit(draft || address)}
        onBack={goBack}
        onForward={goForward}
        onReload={() => {
          if (view === "results" && resultMeta) void runSearch(resultMeta.query);
          else if (address) void openPage(address, { record: false });
        }}
        onHome={goHome}
        onToggleBookmark={() => void toggleBookmark()}
        moreOpen={showMore}
        onToggleMore={() => setShowMore((prev) => !prev)}
        moreItems={[
          ...(view === "page" && address
            ? [
                {
                  key: "reading",
                  icon: "file" as const,
                  // 已经在阅读模式时，这一项变成"恢复普通模式"——否则用户找不到出口，
                  // 只能退回起始页再重新打开一次页面。
                  label: reading ? "恢复普通模式" : "阅读模式（纯文本）",
                  onSelect: () => {
                    setShowMore(false);
                    if (reading) setReading(null);
                    else void openReadingMode();
                  },
                },
                { key: "ask", icon: "agent" as const, label: "就此页问 AI", onSelect: () => void ask() },
                { key: "share", icon: "share" as const, label: "分享链接", onSelect: () => void doShare() },
              ]
            : []),
          { key: "bookmarks", icon: "bookmark" as const, label: "收藏夹", meta: String(browserData.bookmarks.length), onSelect: () => openPanel("bookmarks") },
          { key: "history", icon: "history" as const, label: "历史记录", meta: String(browserData.history.length), onSelect: () => openPanel("history") },
          { key: "downloads", icon: "download" as const, label: "下载记录", meta: String(browserData.downloads.length), onSelect: () => openPanel("downloads") },
          {
            key: "sethome",
            icon: "home" as const,
            label: "设为主页",
            onSelect: () => {
              setShowMore(false);
              if (!address) return;
              void data.setHome(address).then(() => setBrowserData((prev) => ({ ...prev, home: address })));
            },
          },
          { key: "settings", icon: "settings" as const, label: "浏览器设置", onSelect: () => { setShowMore(false); onOpenBrowserSettings(); } },
        ]}
      />

      {/* 网页与结果列表都要能滚/能拖，所以标记为"不接管手势"；
          切页用工具条与顶部拨片——手势只在会话页生效，避免与网页交互打架。 */}
      <div className="browser-body" data-no-swipe="">
        {loading && view === "page" ? (
          <div className="browser-loading">
            <Icon name="loading" size={22} className="browser-spin" />
            <span>正在打开…</span>
          </div>
        ) : null}

        {error ? (
          <div className="browser-error">
            <Icon name="warning" size={18} />
            <span className="browser-error-text">{error}</span>
            {address ? <button type="button" onClick={() => void openPage(address, { record: false })}>重试</button> : null}
          </div>
        ) : null}

        {/* ── 起始页（对齐 PC 的新标签页） ─────────────────────────────── */}
        {!error && view === "start" && panel === "none" ? (
          <div className="browser-start">
            <div className="browser-start-brand">
              <Icon name="globe" size={26} />
              <span>Loopsoar 浏览器</span>
            </div>
            <div className="browser-start-tip">在上方地址栏搜索或输入网址</div>
            {/* 起始页不再放第二个输入框：工具条里的地址栏就是唯一的输入入口，
                两个一模一样的框叠在一起只会让人不知道点哪个（截图里就是这样）。 */}

            {shortcuts.length > 0 ? (
              <div className="browser-tiles">
                {shortcuts.map((item) => (
                  <button key={item.id} type="button" className="browser-tile" onClick={() => void openPage(item.url)}>
                    <span className="browser-tile-favicon">{shortHost(item.url).slice(0, 1).toUpperCase()}</span>
                    <span className="browser-tile-name">{item.title || shortHost(item.url)}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {browserData.bookmarks.length > 0 ? (
              <section className="browser-start-section">
                <div className="browser-start-head">
                  <span>收藏夹</span>
                  <button type="button" onClick={() => openPanel("bookmarks")}>全部 {browserData.bookmarks.length}</button>
                </div>
                <ul className="browser-rows">
                  {browserData.bookmarks.slice(0, 5).map((item) => (
                    <li key={item.id} className="browser-row">
                      <button type="button" className="browser-row-main" onClick={() => void openPage(item.url)}>
                        <span className="browser-row-title">{item.title || shortHost(item.url)}</span>
                        <span className="browser-row-url">{shortHost(item.url)}</span>
                      </button>
                      <span className="browser-row-extra">{formatWhen(item.createdAt)}</span>
                    </li>
                  ))}
                </ul>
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
                      <button type="button" className="browser-row-main" onClick={() => void openPage(item.url)}>
                        <span className="browser-row-title">{item.title || shortHost(item.url)}</span>
                        <span className="browser-row-url">{shortHost(item.url)}</span>
                      </button>
                      <span className="browser-row-extra">{formatWhen(item.visitedAt)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            {shortcuts.length === 0 && browserData.bookmarks.length === 0 && browserData.history.length === 0 ? (
              <div className="browser-start-empty">
                还没有浏览记录。上面输入网址，或直接说想搜什么——结果会是可读的列表，点开才加载网页。
              </div>
            ) : null}
          </div>
        ) : null}

        {/* ── 搜索结果（原生列表） ──────────────────────────────────── */}
        {!error && view === "results" && panel === "none" ? (
          <div className="browser-results">
            <div className="browser-results-head">
              <span className="browser-results-query">“{resultMeta?.query ?? ""}”</span>
              <span className="browser-results-engine">
                {loading ? "搜索中…" : resultMeta ? (resultMeta.fellBack ? `${resultMeta.engine}（已回退）` : resultMeta.engine) : ""}
              </span>
            </div>

            {!loading && results.length === 0 ? (
              <div className="browser-results-empty">
                <div>没有取到结果。</div>
                {resultMeta && resultMeta.failures.length > 0 ? (
                  <ul className="browser-results-failures">
                    {resultMeta.failures.map((item, index) => (
                      <li key={index}>{item}</li>
                    ))}
                  </ul>
                ) : null}
                <div className="browser-results-hint">
                  可以换更短的关键词；如果只是想读某个已知页面，直接在地址栏输入网址更快。
                </div>
              </div>
            ) : null}

            <ul className="browser-results-list">
              {results.map((item) => (
                <li key={item.url} className="browser-result">
                  <button type="button" className="browser-result-main" onClick={() => void openPage(item.url)}>
                    <span className="browser-result-title">{item.title}</span>
                    <span className="browser-result-url">{shortHost(item.url)}{new URL(item.url).pathname.slice(0, 40)}</span>
                    {item.snippet ? <span className="browser-result-snippet">{item.snippet}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {/* ── 阅读模式（纯文本） ─────────────────────────────────────── */}
        {!error && reading ? (
          <div className="browser-reading">
            <div className="browser-panel-head">
              <button type="button" className="browser-panel-back" onClick={() => setReading(null)} aria-label="返回">
                <Icon name="back" size={16} />
              </button>
              <span className="browser-panel-title">{reading.title}</span>
            </div>
            <pre className="browser-reading-text">{reading.text}</pre>
          </div>
        ) : null}

        {/* ── 网页 ─────────────────────────────────────────────────── */}
        {!error && view === "page" && page && panel === "none" && !reading ? (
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

        {/* ── 浮层：收藏夹 ───────────────────────────────────────────── */}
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
              <div className="browser-panel-empty">还没有收藏。打开网页后点地址栏右侧的星标。</div>
            ) : (
              <ul className="browser-rows">
                {browserData.bookmarks.map((item: BookmarkItem) =>
                  renderRow(
                    item,
                    formatWhen(item.createdAt),
                    () => {
                      void data.removeBookmark(item.id).then((bookmarks) => setBrowserData((prev) => ({ ...prev, bookmarks })));
                    },
                    () => void openPage(item.url),
                  ),
                )}
              </ul>
            )}
          </div>
        ) : null}

        {/* ── 浮层：历史 ─────────────────────────────────────────────── */}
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
                onClick={() => {
                  void data.clearHistory().then(() => setBrowserData((prev) => ({ ...prev, history: [] })));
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
                  renderRow(
                    item,
                    formatWhen(item.visitedAt),
                    () => {
                      void data.removeHistory(item.id).then((history) => setBrowserData((prev) => ({ ...prev, history })));
                    },
                    () => void openPage(item.url),
                  ),
                )}
              </ul>
            )}
          </div>
        ) : null}

        {/* ── 浮层：下载 ─────────────────────────────────────────────── */}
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
                onClick={() => {
                  void data.clearDownloads().then(() => setBrowserData((prev) => ({ ...prev, downloads: [] })));
                }}
              >
                清除
              </button>
            </div>
            {browserData.downloads.length === 0 ? (
              <div className="browser-panel-empty">
                还没有下载。手机端网页下载需要宿主中转写盘，这一步尚未开放；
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
      </div>
    </div>
  );
}
