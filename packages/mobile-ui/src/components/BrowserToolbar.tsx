/**
 * 浏览器工具条（两种形态）。
 *
 * normal：返回 / 地址栏 / 刷新 / 更多，一览无余——传统浏览器的心智模型。
 * capsule：只有一颗胶囊显示主机名，点击展开为 normal 的完整面板；
 *          页面因此多出约 44px 的可视高度，长文阅读时不浪费。
 *
 * 更多菜单的内容由调用方注入（刷新/收藏/分享/新建页/问 AI/浏览器设置），
 * 因为这个组件不知道"问 AI"要发给谁——那是页面层与 App 层的契约。
 */
import { useEffect, useRef } from "react";
import { Icon } from "../icons/index.js";
import type { IconName } from "../icons/index.js";

export type BrowserMode = "normal" | "capsule";

export interface BrowserMoreItem {
  key: string;
  icon: IconName;
  label: string;
  onSelect: () => void;
}

export interface BrowserToolbarProps {
  mode: BrowserMode;
  expanded: boolean;
  onToggleExpanded: () => void;
  address: string;
  draft: string;
  title: string;
  loading: boolean;
  onDraftChange: (next: string) => void;
  onSubmit: () => void;
  onReload: () => void;
  onHome: () => void;
  onModeChange: (mode: BrowserMode) => void;
  /** 已废弃：引擎切换移到顶栏拨片。保留为可选以免调用方一夜断裂。 */
  onExit?: () => void;
  moreOpen: boolean;
  onToggleMore: () => void;
  moreItems: BrowserMoreItem[];
}

function hostLabel(address: string): string {
  if (!address) return "新标签页";
  try {
    const url = new URL(address);
    return url.host.replace(/^www\./, "");
  } catch {
    return address;
  }
}

export function BrowserToolbar(props: BrowserToolbarProps) {
  const {
    mode, expanded, onToggleExpanded, address, draft, title, loading,
    onDraftChange, onSubmit, onReload, onHome, onModeChange, onExit,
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

  const compact = mode === "capsule" && !expanded;

  if (compact) {
    return (
      <div className="browser-toolbar browser-toolbar-compact">
        <button type="button" className="browser-cap" onClick={onToggleExpanded}>
          {loading ? (
            <Icon name="loading" size={14} className="browser-spin" />
          ) : (
            <Icon name="globe" size={14} />
          )}
          <span className="browser-cap-host">{hostLabel(address)}</span>
          <Icon name="down" size={13} />
        </button>
        <button type="button" className="browser-icon-btn" onClick={onReload} aria-label="刷新">
          <Icon name="reload" size={18} />
        </button>
        <button type="button" className="browser-icon-btn" onClick={onToggleMore} aria-label="更多">
          <Icon name="more" size={18} />
        </button>
        {moreOpen ? (
          <div className="browser-menu" ref={menuRef}>
            {moreItems.map((item) => (
              <button key={item.key} type="button" className="browser-menu-item" onClick={item.onSelect}>
                <Icon name={item.icon} size={16} />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="browser-toolbar">
      {/* 没有返回键：引擎切换由顶栏拨片完成（与 PC 一致），
          这一行只承担"地址"这一件事。 */}
      <div className="browser-toolbar-row">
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
            value={draft}
            placeholder="搜索或输入网址"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onChange={(event) => onDraftChange(event.target.value)}
            onFocus={(event) => event.target.select()}
          />
          {draft ? (
            <button
              type="button"
              className="browser-omnibox-clear"
              onClick={() => onDraftChange("")}
              aria-label="清空"
            >
              <Icon name="close" size={12} />
            </button>
          ) : null}
        </form>

        <button type="button" className="browser-icon-btn" onClick={onReload} aria-label="刷新">
          <Icon name="reload" size={18} />
        </button>
        <button type="button" className="browser-icon-btn" onClick={onToggleMore} aria-label="更多">
          <Icon name="more" size={18} />
        </button>
        {mode === "capsule" ? (
          <button type="button" className="browser-icon-btn" onClick={() => { onModeChange("capsule"); onToggleExpanded(); }} aria-label="收起">
            <Icon name="up" size={18} />
          </button>
        ) : null}
      </div>

      {title ? <div className="browser-toolbar-title">{title}</div> : null}

      {moreOpen ? (
        <div className="browser-menu browser-menu-panel" ref={menuRef}>
          {moreItems.map((item) => (
            <button key={item.key} type="button" className="browser-menu-item" onClick={item.onSelect}>
              <Icon name={item.icon} size={16} />
              <span>{item.label}</span>
            </button>
          ))}
          <div className="browser-menu-sep" />
          <div className="browser-menu-row">
            <span>形态</span>
            <div className="browser-mode-switch">
              <button
                type="button"
                className={mode === "normal" ? "browser-mode-on" : ""}
                onClick={() => onModeChange("normal")}
              >
                传统
              </button>
              <button
                type="button"
                className={mode === "capsule" ? "browser-mode-on" : ""}
                onClick={() => { onModeChange("capsule"); onToggleMore(); }}
              >
                胶囊
              </button>
            </div>
          </div>
          <button type="button" className="browser-menu-item" onClick={onHome}>
            <Icon name="home" size={16} />
            <span>新标签页</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
