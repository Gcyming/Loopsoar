/**
 * 选中工具条：在消息里拖选一段文字后浮出「引用 / 复制」。
 *
 * 为什么用 Portal + fixed：消息区有滚动容器与自己的层叠上下文，
 * 绝对定位会被裁切；固定定位 + 视口坐标是各家 Agent 的通行做法。
 *
 * 交互约定（与主流 Agent 对齐）：
 *   · 鼠标在工具条上按下时不清除选区（否则点击瞬间选区消失、引用内容就空了）；
 *   · Esc / 点空白 / 滚动离开 → 收起；
 *   · 引用后清空选区并回填输入框（由调用方负责回填）。
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { BRAND } from "./theme.js";
import { useT } from "./i18n.js";
import { POPOVER_Z_INDEX } from "./layers.js";

export interface QuoteToolbarAnchor {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface QuoteToolbarProps {
  anchor: QuoteToolbarAnchor | null;
  onQuote: () => void;
  onCopy: () => void;
  onDismiss: () => void;
}

export default function QuoteToolbar({ anchor, onQuote, onCopy, onDismiss }: QuoteToolbarProps): React.ReactElement | null {
  const tr = useT();
  if (!anchor) return null;

  // 默认浮在选区上方 8px；上方没空间就落到下方（选区可能贴着标题栏）。
  const above = anchor.top - 44;
  const top = above > 44 ? above : anchor.bottom + 8;
  const center = (anchor.left + anchor.right) / 2;
  const width = 168;
  const maxLeft = Math.max(8, window.innerWidth - width - 8);
  const left = Math.min(Math.max(8, center - width / 2), maxLeft);

  return createPortal(
    <div
      className="quote-toolbar"
      data-quote-toolbar
      role="toolbar"
      aria-label={tr("chat.quoteToolbar")}
      style={{ ...styles.bar, top, left, width }}
      // 关键：按住工具条时不能清掉选区，否则「引用」拿到的是空文本。
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape") onDismiss();
      }}
    >
      <button type="button" className="btn-ghost quote-btn" style={styles.btn} onClick={onQuote} title={tr("chat.quoteTitle")}>
        {tr("chat.quoteAction")}
      </button>
      <span style={styles.divider} aria-hidden />
      <button type="button" className="btn-ghost quote-btn" style={styles.btn} onClick={onCopy} title={tr("chat.quoteCopyTitle")}>
        {tr("chat.quoteCopy")}
      </button>
    </div>,
    document.body,
  );
}

const styles: Record<string, React.CSSProperties> = {
  bar: {
    position: "fixed",
    zIndex: POPOVER_Z_INDEX,
    display: "flex",
    alignItems: "center",
    gap: 2,
    padding: 3,
    borderRadius: 9,
    background: BRAND.inkRaised,
    border: `1px solid ${BRAND.borderStrong}`,
    boxShadow: "0 8px 22px rgba(0,0,0,0.45)",
    userSelect: "none",
  },
  btn: {
    flex: 1,
    fontSize: 12,
    padding: "4px 8px",
    borderRadius: 6,
    whiteSpace: "nowrap",
    border: "1px solid transparent",
    borderColor: "transparent",
    background: "transparent",
    color: BRAND.linen,
    cursor: "pointer",
    fontFamily: "inherit",
    appearance: "none",
    boxShadow: "none",
  },
  divider: {
    width: 1,
    height: 14,
    background: BRAND.borderStrong,
    flex: "none",
  },
};
