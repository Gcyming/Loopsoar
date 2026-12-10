/**
 * 浏览器起始页：一个**专门的搜索界面**，对齐 PC 的新标签页。
 *
 * 与之前那版的关键差别：
 *   · 有独立的大搜索框（PC 也是这样：工具条地址栏 + 页面中央搜索框并存，各管各的）；
 *   · 搜索框左侧是**引擎徽标**，点它换引擎（必应/百度/DuckDuckGo），当前引擎写在旁边；
 *   · 顶部有「搜索 / 问 AI」两种模式：搜索走引擎，"问 AI"把这句话直接发给 Agent；
 *   · 快捷方式网格带「添加快捷方式」，钉住的不再只依赖访问次数；
 *   · 收藏夹 / 最近访问在下面，不抢搜索的视觉重心。
 *
 * 为什么搜索框不再"藏在地址栏里"：手机上地址栏既短又在顶部，用户打开浏览器第一反应是
 * 看中间——PC 的新标签页正是这么设计的。两个输入框不冲突：地址栏是"我知道网址"，
 * 中央搜索框是"我要找东西"。
 */
import { useMemo, useState } from "react";
import { Icon } from "../icons/index.js";
import type { BookmarkItem, BrowserState, HistoryItem } from "../api/browserDataApi.js";

export type SearchEngine = "bing" | "baidu" | "duckduckgo";

const ENGINES: { value: SearchEngine; label: string; short: string }[] = [
  { value: "bing", label: "必应", short: "B" },
  { value: "baidu", label: "百度", short: "百" },
  { value: "duckduckgo", label: "DuckDuckGo", short: "D" },
];

export interface BrowserStartProps {
  state: BrowserState;
  engine: SearchEngine;
  onEngineChange: (engine: SearchEngine) => void;
  /** 搜索模式提交：走引擎搜索。 */
  onSearch: (query: string, engine: SearchEngine) => void;
  /** 问 AI 模式提交：把这句话交给 Agent。 */
  onAskAi: (text: string) => void;
  onOpenPage: (url: string) => void;
  onAddShortcut: (url: string, title: string) => void;
  onRemoveShortcut: (id: string) => void;
  onOpenPanel: (panel: "bookmarks" | "history") => void;
}

/** 从 URL 取短名（快捷方式标题兜底）。 */
function shortHost(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function BrowserStart(props: BrowserStartProps) {
  const { state, engine, onEngineChange, onSearch, onAskAi, onOpenPage, onAddShortcut, onRemoveShortcut, onOpenPanel } = props;
  const [mode, setMode] = useState<"search" | "ask">("search");
  const [text, setText] = useState("");
  const [engineOpen, setEngineOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newUrl, setNewUrl] = useState("");
  const [newTitle, setNewTitle] = useState("");

  const engineMeta = ENGINES.find((item) => item.value === engine) ?? ENGINES[0];

  /** 快捷方式 = 手动钉的 + 访问最多的（各取所需，去重后最多 8 个）。 */
  const tiles = useMemo(() => {
    const pinned = state.shortcuts.map((item) => ({ id: item.id, url: item.url, title: item.title, pinned: true }));
    const seen = new Set(pinned.map((item) => item.url));
    const frequent = [...state.history]
      .sort((a, b) => b.visits - a.visits)
      .filter((item) => !seen.has(item.url))
      .slice(0, Math.max(0, 8 - pinned.length))
      .map((item) => ({ id: item.id, url: item.url, title: item.title, pinned: false }));
    return [...pinned, ...frequent];
  }, [state.shortcuts, state.history]);

  const submit = (): void => {
    const value = text.trim();
    if (!value) return;
    if (mode === "ask") onAskAi(value);
    else onSearch(value, engine);
    setText("");
  };

  const saveShortcut = (): void => {
    const url = newUrl.trim();
    if (!/^https?:\/\//i.test(url)) return;
    onAddShortcut(url, newTitle.trim() || shortHost(url));
    setNewUrl("");
    setNewTitle("");
    setAdding(false);
  };

  return (
    <div className="start-page">
      <div className="start-brand">
        <span className="start-brand-mark">LP</span>
        <span className="start-brand-name">loopsoar</span>
      </div>

      <div className="start-modes" role="tablist" aria-label="模式">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "search"}
          className={"start-mode" + (mode === "search" ? " is-on" : "")}
          onClick={() => setMode("search")}
        >
          <Icon name="search" size={13} /> 搜索
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "ask"}
          className={"start-mode" + (mode === "ask" ? " is-on" : "")}
          onClick={() => setMode("ask")}
        >
          <Icon name="sparkle" size={13} /> 问 AI
        </button>
      </div>

      <h1 className="start-title">{mode === "ask" ? "让 Loopsoar 去做" : "新建标签页"}</h1>

      <div className="start-search" role="search">
        <button
          type="button"
          className={"start-engine" + (mode === "ask" ? " is-disabled" : "")}
          aria-label={"搜索引擎：" + engineMeta.label}
          disabled={mode === "ask"}
          onClick={() => setEngineOpen((open) => !open)}
        >
          <span className="start-engine-badge">{engineMeta.short}</span>
        </button>
        <input
          className="start-input"
          value={text}
          placeholder={mode === "ask" ? "问点什么，或者让我去做点什么…" : "搜索或输入网址…"}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
          aria-label={mode === "ask" ? "问 AI" : "搜索"}
        />
        <button type="button" className="start-go" onClick={submit} disabled={!text.trim()} aria-label="提交">
          <Icon name={mode === "ask" ? "send" : "search"} size={16} />
        </button>

        {engineOpen && mode === "search" ? (
          <div className="start-engine-menu">
            {ENGINES.map((item) => (
              <button
                key={item.value}
                type="button"
                className={"start-engine-item" + (item.value === engine ? " is-on" : "")}
                onClick={() => {
                  onEngineChange(item.value);
                  setEngineOpen(false);
                }}
              >
                <span className="start-engine-badge">{item.short}</span>
                {item.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="start-tiles">
        {tiles.map((item) => (
          <div key={item.id} className="start-tile">
            <button type="button" className="start-tile-main" onClick={() => onOpenPage(item.url)}>
              <span className="start-tile-badge">{shortHost(item.url).slice(0, 1).toUpperCase()}</span>
              <span className="start-tile-name">{item.title || shortHost(item.url)}</span>
            </button>
            {item.pinned ? (
              <button
                type="button"
                className="start-tile-remove"
                aria-label={"移除 " + item.title}
                onClick={() => onRemoveShortcut(item.id)}
              >
                <Icon name="close" size={11} />
              </button>
            ) : null}
          </div>
        ))}
        <button type="button" className="start-tile start-tile-add" onClick={() => setAdding((open) => !open)}>
          <span className="start-tile-badge">+</span>
          <span className="start-tile-name">添加快捷方式</span>
        </button>
      </div>

      {adding ? (
        <div className="start-add">
          <input
            className="start-add-input"
            value={newUrl}
            placeholder="https://example.com"
            onChange={(event) => setNewUrl(event.target.value)}
            aria-label="网址"
          />
          <input
            className="start-add-input"
            value={newTitle}
            placeholder="名称（可留空）"
            onChange={(event) => setNewTitle(event.target.value)}
            aria-label="名称"
          />
          <div className="start-add-actions">
            <button type="button" onClick={() => setAdding(false)}>取消</button>
            <button type="button" className="start-add-save" onClick={saveShortcut} disabled={!/^https?:\/\//i.test(newUrl.trim())}>
              添加
            </button>
          </div>
        </div>
      ) : null}

      {state.bookmarks.length > 0 ? (
        <section className="start-section">
          <div className="start-section-head">
            <span>收藏夹</span>
            <button type="button" onClick={() => onOpenPanel("bookmarks")}>全部 {state.bookmarks.length}</button>
          </div>
          <ul className="start-rows">
            {state.bookmarks.slice(0, 4).map((item: BookmarkItem) => (
              <li key={item.id} className="start-row">
                <button type="button" className="start-row-main" onClick={() => onOpenPage(item.url)}>
                  <span className="start-row-title">{item.title || shortHost(item.url)}</span>
                  <span className="start-row-url">{shortHost(item.url)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {state.history.length > 0 ? (
        <section className="start-section">
          <div className="start-section-head">
            <span>最近访问</span>
            <button type="button" onClick={() => onOpenPanel("history")}>全部 {state.history.length}</button>
          </div>
          <ul className="start-rows">
            {state.history.slice(0, 5).map((item: HistoryItem) => (
              <li key={item.id} className="start-row">
                <button type="button" className="start-row-main" onClick={() => onOpenPage(item.url)}>
                  <span className="start-row-title">{item.title || shortHost(item.url)}</span>
                  <span className="start-row-url">{shortHost(item.url)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
