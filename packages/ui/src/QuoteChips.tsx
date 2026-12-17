/**
 * 引用胶囊（输入框上方的「引用块」）。
 *
 * 为什么要胶囊而不是把 Markdown 直接塞进 textarea：
 *   · 用户选中一段话后点「引用」，最需要的是**看得见的确认**——
 *     纯文本插入到输入框里，和「用户自己打的字」长得一模一样，等于没有反馈；
 *   · 引用是结构化内容（有来源、可单独删除、多条并存），塞进正文后想删就得手工选中文本；
 *   · 发送时才序列化成 Markdown 引用块，正文里就不会混进一堆「>」。
 *
 * 视觉：左侧强调色竖线 + 底色 + 来源标签；多条时纵向排列，各自可删。
 */
import * as React from "react";
import { BRAND } from "./theme.js";
import { Icon } from "./Icon.js";
import { useT } from "./i18n.js";

export interface QuoteChipItem {
  id: number;
  /** 选中原文（可能很长，胶囊里只显示摘要）。 */
  text: string;
  role: "user" | "assistant";
}

export interface QuoteChipsProps {
  items: QuoteChipItem[];
  onRemove: (id: number) => void;
}

/** 摘要：折叠换行、压掉多余空白，超长截断。 */
function summarize(text: string, max = 64): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export default function QuoteChips({ items, onRemove }: QuoteChipsProps): React.ReactElement | null {
  const tr = useT();
  if (items.length === 0) return null;
  return (
    <div style={styles.row} data-testid="composer-quotes">
      {items.map((item) => (
        <div key={item.id} className="quote-chip" style={styles.chip} data-testid="composer-quote-chip">
          <span style={styles.mark} aria-hidden />
          <span style={styles.body}>
            <span style={styles.tag}>
              <Icon name="notes" size={9} style={{ marginRight: 3 }} />
              {item.role === "user" ? tr("composer.quoteFromYou") : tr("composer.quoteFromAgent")}
            </span>
            <span style={styles.text} title={item.text}>
              {summarize(item.text)}
            </span>
          </span>
          <button
            type="button"
            style={styles.remove}
            title={tr("composer.removeQuote")}
            aria-label={tr("composer.removeQuote")}
            onClick={() => onRemove(item.id)}
          >
            <Icon name="close" size={10} />
          </button>
        </div>
      ))}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  row: { display: "flex", flexDirection: "column", gap: 4, padding: "2px 0 6px" },
  chip: {
    display: "flex",
    alignItems: "flex-start",
    gap: 7,
    padding: "5px 7px 5px 0",
    borderRadius: 8,
    // 引用是「强调内容」：用品牌色低透明度底 + 左侧竖线，与附件胶囊（中性边框）区分。
    background: BRAND.ochreSoft,
    border: `1px solid ${BRAND.border}`,
  },
  mark: { width: 2.5, alignSelf: "stretch", borderRadius: 2, background: BRAND.ochre, flex: "none" },
  body: { display: "flex", flexDirection: "column", gap: 1, minWidth: 0, flex: 1 },
  tag: {
    display: "inline-flex",
    alignItems: "center",
    fontSize: 10,
    color: BRAND.ochreHover,
    letterSpacing: 0.2,
  },
  text: {
    fontSize: 12,
    color: BRAND.linenMuted,
    lineHeight: 1.45,
    overflow: "hidden",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    wordBreak: "break-word",
  },
  remove: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 0,
    marginTop: 2,
    border: "none",
    background: "transparent",
    color: BRAND.linenFaint,
    cursor: "pointer",
    flex: "none",
  },
};
