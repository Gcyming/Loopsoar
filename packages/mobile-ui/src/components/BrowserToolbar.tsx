/**
 * 浏览器工具条（对齐 PC 的 BrowserChrome）。
 *
 * PC 的第二行是：后退 / 前进 / 刷新 + 地址搜索框（内嵌收藏星标）+ 更多。
 * 手机上放不下五个按钮 + 输入框，所以合成一行：
 *   [后退] [地址栏 …………] [刷新] [更多]
 * 收藏做进地址栏右侧的星标（PC 也是内嵌在框里），收藏夹/历史/下载在「更多」里。
 *
 * 之前那套「胶囊形态 + 展开覆盖层」已删除：展开的面板是**浮在页面上的绝对定位块**，
 * 没有遮罩也没有边界，和网页内容叠在一起（用户截图里那块「形态 传统 胶囊 新标签页」
 * 就压在页面中部的空白处）。形态切换保留为「更多」里的一项，但不再有覆盖层。
 */
import { useEffect, useRef } from "react";
import { Icon } from "../icons/index.js";
import type { IconName } from "../icons/index.js";

export type BrowserMode = "normal" | "capsule";

export interface BrowserMoreItem {
  key: string;
  icon: IconName;
  label: string;
  /** 右侧补充说明（例如"3 条"），可选。 */
  meta?: string;
  onSelect: () => void;
}

export interface BrowserToolbarProps {
  mode: BrowserMode;
  onModeChange: (mode: BrowserMode) => void;
  address: string;
  draft: string;
  title: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  bookmarked: boolean;
  onDraftChange: (next: string) => void;
  onSubmit: () => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onHome: () => void;
  onToggleBookmark: () => void;
  moreOpen: boolean;
  onToggleMore: () => void;
  moreItems: BrowserMoreItem[];
}

function hostLabel(address: string): string {
  if (!address) return "";
  try {
    return new URL(address).host.replace(/^www\./, "");
  } catch {
    return address;
  }
}

export function BrowserToolbar(props: BrowserToolbarProps) {
  const {
    mode, onModeChange, address, draft, title, loading, canBack, canForward, bookmarked,
    onDraftChange, onSubmit, onBack, onForward, onReload, onHome, onToggleBookmark,
    moreOpen, onToggleMore, moreItems,
  } = props;
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onDocDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) onToggleMore();
    };
    document.addEventListener("pointerdown", onDocDown);
    return () => document.removeEventListener("pointerdown", onDocDown);
  }, [moreOpen, onToggleMore]);

  /**
   * 胶囊形态只影响地址栏显示的宽度，**不再隐藏后退/前进**。
   *
   * 之前胶囊态把这两个键整个抽掉，而 App 默认就是胶囊 —— 用户打开浏览器根本找不到"返回"，
   * 只能一路往前走（截图里那台就是这样）。前进/后退是导航的底线，任何时候都必须在。
   */
  const compact = mode === "capsule";
  const label = hostLabel(address);
  // 地址栏没有焦点时只显示主机名：手机上长 URL 会把整行挤爆（PC 也是同样的收缩策略）
  const shown = draft || (compact ? label : address);

  return (
    <div className="browser-toolbar">
      <div className="browser-toolbar-row">
        <button
          type="button"
          className="browser-icon-btn"
          onClick={onBack}
          disabled={!canBack}
          aria-label="后退"
        >
          <Icon name="back" size={18} />
        </button>

        <form
          className="browser-omnibox"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          {loading ? (
            <Icon name="loading" size={14} className="browser-spin" />
          ) : (
            <Icon name="search" size={14} />
          )}
          <input
            value={shown}
            placeholder="搜索或输入网址"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => onDraftChange(event.target.value)}
            onFocus={(event) => {
              // 聚焦即全选：手机上反复手选 URL 太痛苦（PC 的 omnibox 也是这个行为）
              const input = event.target;
              setDraftShown(input, address);
            }}
          />
          {shown ? (
            <button
              type="button"
              className="browser-omnibox-clear"
              onClick={() => onDraftChange("")}
              aria-label="清空"
            >
              <Icon name="close" size={12} />
            </button>
          ) : null}
          {address ? (
            <button
              type="button"
              className={"browser-omnibox-star" + (bookmarked ? " is-on" : "")}
              onClick={onToggleBookmark}
              aria-label={bookmarked ? "取消收藏" : "收藏"}
              title={bookmarked ? "取消收藏" : "收藏"}
            >
              <Icon name="bookmark" size={15} />
            </button>
          ) : null}
        </form>

        {/*
          主页（返回起始页）：紧贴地址栏右侧。
          用户明确要求它在这里而不是"更多"里——回到搜索界面是浏览器最高频的动作之一，
          埋在菜单里等于每次都要两步。
        */}
        <button type="button" className="browser-icon-btn" onClick={onHome} aria-label="返回主页">
          <Icon name="home" size={18} />
        </button>

        <button
          type="button"
          className="browser-icon-btn"
          onClick={onForward}
          disabled={!canForward}
          aria-label="前进"
        >
          {/* 前进用「页面/箭头」语义的图标；play 是三角，读起来像"播放" */}
          <Icon name="next" size={18} />
        </button>

        <button type="button" className="browser-icon-btn" onClick={onReload} aria-label="刷新">
          <Icon name="reload" size={18} />
        </button>
        <button type="button" className="browser-icon-btn" onClick={onToggleMore} aria-label="更多">
          <Icon name="more" size={18} />
        </button>
      </div>

      {title ? <div className="browser-toolbar-title">{title}</div> : null}

      {/*
        菜单是**带遮罩的下拉**：之前是裸的绝对定位块，直接压在网页上、也没有边界，
        看起来像界面渲染错乱（用户截图里那块「形态 传统 胶囊」）。
      */}
      {moreOpen ? (
        <>
          <div className="browser-menu-backdrop" onClick={onToggleMore} aria-hidden="true" />
          <div className="browser-menu" ref={menuRef} role="menu">
            {moreItems.map((item) => (
              <button key={item.key} type="button" className="browser-menu-item" onClick={item.onSelect} role="menuitem">
                <Icon name={item.icon} size={16} />
                <span className="browser-menu-label">{item.label}</span>
                {item.meta ? <span className="browser-menu-meta">{item.meta}</span> : null}
              </button>
            ))}
            <div className="browser-menu-sep" />
            <button type="button" className="browser-menu-item" onClick={onHome} role="menuitem">
              <Icon name="home" size={16} />
              <span className="browser-menu-label">新标签页</span>
            </button>
            <button
              type="button"
              className="browser-menu-item"
              onClick={() => {
                onModeChange(mode === "normal" ? "capsule" : "normal");
                onToggleMore();
              }}
              role="menuitem"
            >
              <Icon name="globe" size={16} />
              <span className="browser-menu-label">{mode === "normal" ? "收起为胶囊" : "展开为完整工具条"}</span>
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * 聚焦地址栏时全选并展开真实 URL。
 *
 * 为什么用直接操作 input 而不是受控值：受控值会随每次按键重渲染，
 * 全选后第一次输入会把选区冲掉（用户按一个键就发现文字被替换了前半段）。
 */
function setDraftShown(input: HTMLInputElement, address: string): void {
  if (input.value !== address) input.value = address;
  input.select();
}
