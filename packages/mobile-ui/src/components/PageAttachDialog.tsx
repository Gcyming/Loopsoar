/**
 * 「就此页问 AI」的目标选择弹层。
 *
 * 为什么要它：点了"问这一页"直接跳进某个会话，模型看不到网页、也不知道你在问哪一页。
 * 流程：确认要挂哪一页 → 写下想问什么（可留空）→ 选去处（新会话 / 已有会话）。
 *
 * UI 上这一版做了减法：
 *   · 顶部一行标题 + 关闭，不再用整条底部的"取消"占一屏；
 *   · 页面信息压成一行（标题 + 域名），不再套两层框；
 *   · 问题输入与快捷问法合成一块，视觉上跟"正文"是一组；
 *   · 会话列表与搜索框合成一个带边框的区，避免"几个白框各自为政"。
 */
import { useEffect, useMemo, useState } from "react";
import { Icon } from "../icons/index.js";
import { Portal } from "./Portal.js";

export interface AttachTargetSession {
  sessionId: string;
  title: string;
  updatedAt?: number;
}

export interface PageAttachDialogProps {
  /**
   * chars = 抽到的正文字符数；quality 由宿主判定：
   * article=可用、thin=偏短、poor=基本没抓到（纯脚本页/图片页）。
   */
  page: { url: string; title: string; chars?: number; quality?: "article" | "thin" | "poor" };
  sessions: AttachTargetSession[];
  activeSessionId: string | null;
  /** question 是用户在弹层里填的问题（空串 = 只把正文交过去）。 */
  onPick: (sessionId: string | null, question: string) => void;
  onCancel: () => void;
}

/** 常用问法：点一下填进输入框，省得每次手打。 */
const QUICK_QUESTIONS = ["总结这一页的要点", "提取关键数据", "这篇在讲什么", "哪些地方值得质疑"];

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function when(at?: number): string {
  if (!at) return "";
  const date = new Date(at);
  const now = new Date();
  const hhmm = String(date.getHours()).padStart(2, "0") + ":" + String(date.getMinutes()).padStart(2, "0");
  if (date.toDateString() === now.toDateString()) return hhmm;
  return date.getMonth() + 1 + "月" + date.getDate() + "日";
}

export function PageAttachDialog(props: PageAttachDialogProps) {
  const { page, sessions, activeSessionId, onPick, onCancel } = props;
  const [query, setQuery] = useState("");
  const [question, setQuestion] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  const list = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const rows = [...sessions].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    return keyword ? rows.filter((row) => row.title.toLowerCase().includes(keyword)) : rows;
  }, [sessions, query]);

  const chars = page.chars ?? 0;
  const quality = page.quality ?? (chars >= 500 ? "article" : chars >= 120 ? "thin" : "poor");
  const hint =
    quality === "poor"
      ? "这一页没抓到正文（可能是脚本渲染或图片页）。只能带上网址，模型读不到内容。"
      : quality === "thin"
        ? `只抓到 ${chars} 字正文，可能不完整。`
        : `${chars} 字正文会随消息一起发过去。`;

  return (
    <Portal>
      <div className="sheet-backdrop" onClick={onCancel} role="presentation">
        <div
          className="sheet page-attach-sheet"
          onClick={(event) => event.stopPropagation()}
          role="dialog"
          aria-label="就此页问 AI"
        >
          <div className="page-attach-head">
            <span className="page-attach-heading">就此页问 AI</span>
            <button type="button" className="page-attach-close" onClick={onCancel} aria-label="关闭">
              <Icon name="close" size={15} />
            </button>
          </div>

          <div className="page-attach-page">
            <span className="page-attach-favicon">
              <Icon name="globe" size={13} />
            </span>
            <span className="page-attach-title">{page.title || hostOf(page.url)}</span>
            <span className="page-attach-host">{hostOf(page.url)}</span>
          </div>
          <div className={"page-attach-hint" + (quality === "poor" ? " is-warn" : "")}>{hint}</div>

          <div className="page-attach-ask">
            <textarea
              className="page-attach-input"
              rows={2}
              value={question}
              placeholder="想问什么（可留空，只把正文交过去）"
              onChange={(event) => setQuestion(event.target.value)}
              aria-label="想问什么"
            />
            <div className="page-attach-chips">
              {QUICK_QUESTIONS.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={"page-attach-chip" + (question === item ? " is-on" : "")}
                  onClick={() => setQuestion(question === item ? "" : item)}
                >
                  {item}
                </button>
              ))}
            </div>
          </div>

          <button type="button" className="page-attach-new" onClick={() => onPick(null, question.trim())}>
            <Icon name="newChat" size={16} />
            <span className="page-attach-new-label">新会话</span>
            <span className="page-attach-badge">推荐</span>
          </button>

          <div className="page-attach-sessions">
            <div className="page-attach-search">
              <Icon name="search" size={13} />
              <input
                value={query}
                placeholder="在已有会话里找"
                onChange={(event) => setQuery(event.target.value)}
                aria-label="搜索会话"
              />
            </div>
            {list.length === 0 ? (
              <div className="page-attach-empty">{query ? "没有匹配的会话" : "还没有别的会话"}</div>
            ) : (
              <ul className="page-attach-list">
                {list.map((row) => (
                  <li key={row.sessionId}>
                    <button type="button" className="page-attach-row" onClick={() => onPick(row.sessionId, question.trim())}>
                      <span className="page-attach-row-title">{row.title}</span>
                      {row.sessionId === activeSessionId ? (
                        <span className="page-attach-row-meta">当前</span>
                      ) : (
                        <span className="page-attach-row-meta">{when(row.updatedAt)}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </Portal>
  );
}
