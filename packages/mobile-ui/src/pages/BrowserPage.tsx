/**
 * AI 浏览器页：与 Agent 会话并列的第二个"引擎"。
 *
 * 两种形态（对齐用户给的手机端参考）：
 *   normal  —— 顶部是完整工具条：返回 / 地址栏 / 刷新 / 更多。传统浏览器的样子。
 *   capsule —— 地址收成一颗胶囊贴在顶部，页面占满；点胶囊展开成完整面板。
 *              手机上这能多出整整一行可视高度，长时间阅读更舒服。
 *
 * 渲染走宿主同源代理（/api/browse），iframe 用 srcDoc 喂改写过的 HTML：
 * 直接 src="https://…" 会被 X-Frame-Options / CSP frame-ancestors 拒掉，这是服务端策略。
 *
 * 与 Agent 的关系：完全独立的上下文（各自历史、各自状态），只有"就此页问 AI"
 * 把正文交出去一次——这是刻意的，双向自动同步会让两边都变得不可预测。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BrowserToolbar } from "../components/BrowserToolbar.js";
import { Icon } from "../icons/index.js";
import type { BrowseApi, BrowsePage } from "../api/browseApi.js";

export type BrowserMode = "normal" | "capsule";

export interface BrowserHistoryEntry {
  url: string;
  title: string;
}

export interface BrowserPageProps {
  api: BrowseApi;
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

const HISTORY_LIMIT = 50;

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

export function BrowserPage(props: BrowserPageProps) {
  const { api, initialUrl, mode, onModeChange, onUrlChange, frameSrc, onAskAboutPage, onOpenBrowserSettings } = props;
  const [address, setAddress] = useState(initialUrl ?? "");
  const [draft, setDraft] = useState(initialUrl ?? "");
  const [page, setPage] = useState<BrowsePage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [history, setHistory] = useState<BrowserHistoryEntry[]>([]);
  const [bookmarks, setBookmarks] = useState<BrowserHistoryEntry[]>([]);
  const requestSeq = useRef(0);

  const pushHistory = useCallback((entry: BrowserHistoryEntry) => {
    setHistory((prev) => {
      const dedup = prev.filter((item) => item.url !== entry.url);
      return [entry, ...dedup].slice(0, HISTORY_LIMIT);
    });
  }, []);

  const load = useCallback(
    async (input: string) => {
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
          pushHistory({ url: next.url, title: next.title });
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
        pushHistory({ url: next.url, title: next.title });
      } catch (err) {
        if (seq !== requestSeq.current) return;
        setError(err instanceof Error ? err.message : "无法打开该页面");
        setPage(null);
      } finally {
        if (seq === requestSeq.current) setLoading(false);
      }
    },
    [api, onUrlChange, pushHistory],
  );

  useEffect(() => {
    if (initialUrl && !page) void load(initialUrl);
    // 只在首次挂载时打开初始地址；后续由用户操作驱动
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 正文必须由宿主抽：iframe 是 sandbox 且没有 allow-same-origin（防止网页读到本地 token），
  // 所以 contentDocument 一律为 null / 抛错——前端"读一下 iframe"这条路被安全设计堵死了。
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

  const currentEntry = useMemo(
    () => (page ? { url: page.url, title: page.title } : address ? { url: address, title: address } : null),
    [page, address],
  );

  const isBookmarked = currentEntry ? bookmarks.some((item) => item.url === currentEntry.url) : false;

  const toggleBookmark = () => {
    if (!currentEntry) return;
    setBookmarks((prev) =>
      prev.some((item) => item.url === currentEntry.url)
        ? prev.filter((item) => item.url !== currentEntry.url)
        : [currentEntry, ...prev],
    );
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

  const openAsk = () => {
    void ask();
  };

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
        onHome={() => {
          setAddress("");
          setDraft("");
          setPage(null);
          onUrlChange?.(null);
        }}
        onModeChange={onModeChange}
        moreOpen={showMore}
        onToggleMore={() => setShowMore((prev) => !prev)}
        moreItems={[
          { key: "reload", icon: "reload", label: "刷新", onSelect: () => void load(address) },
          {
            key: "bookmark",
            icon: "bookmark",
            label: isBookmarked ? "取消收藏" : "收藏",
            onSelect: toggleBookmark,
          },
          { key: "share", icon: "share", label: "分享", onSelect: () => void doShare() },
          {
            key: "newtab",
            icon: "plus",
            label: "新建页",
            onSelect: () => {
              setAddress("");
              setDraft("");
              setPage(null);
              setShowMore(false);
              onUrlChange?.(null);
            },
          },
          { key: "ask", icon: "agent", label: "就此页问 AI", onSelect: openAsk },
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
        {!page && !loading && !error ? (
          <div className="browser-empty">
            <Icon name="globe" size={38} className="browser-empty-icon" />
            <div className="browser-empty-title">浏览器</div>
            <div className="browser-empty-sub">输入网址，或直接说想搜什么</div>
            {history.length > 0 ? (
              <ul className="browser-history">
                {history.slice(0, 8).map((item) => (
                  <li key={item.url}>
                    <button type="button" onClick={() => void load(item.url)}>
                      <Icon name="history" size={13} />
                      <span>{item.title}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {page && !error ? (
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
