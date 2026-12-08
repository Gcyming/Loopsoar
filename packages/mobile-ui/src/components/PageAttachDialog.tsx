/**
 * 「就此页问 AI」的目标选择弹层。
 *
 * 为什么需要它：上一版点了这个按钮直接跳进**当前**会话，
 * 而当前会话里既看不到网页、也没有任何"你在问哪一页"的线索——模型只能说"我不知道"。
 * 用户要求：先选去处（新会话 / 指定会话），再进入 Agent，并且把网页"挂"在输入框上。
 *
 * 结构：标题说明要挂哪一页 → 「新会话」主按钮 → 已有会话列表（最近 20 条）。
 */
import { useEffect, useMemo, useState } from "react";
import { Icon } from "../icons/index.js";
import { Portal } from "./Portal.js";

export interface AttachTargetSession {
  sessionId: string;
  title: string;
  /** 最后活动时间（毫秒），用于排序与展示。 */
  updatedAt?: number;
}

export interface PageAttachDialogProps {
  page: { url: string; title: string };
  sessions: AttachTargetSession[];
  activeSessionId: string | null;
  onPick: (sessionId: string | null) => void;
  onCancel: () => void;
}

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

  // Esc 关闭：弹层里没有"确认"动作，用户按返回键也应该能退出。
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

  return (
    <Portal>
      <div className="sheet-backdrop" onClick={onCancel} role="presentation">
        <div className="sheet page-attach-sheet" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="就此页问 AI">
          <div className="sheet-title">就此页问 AI</div>
          <div className="page-attach-page">
            <Icon name="globe" size={15} />
            <span className="page-attach-title">{page.title || hostOf(page.url)}</span>
            <span className="page-attach-host">{hostOf(page.url)}</span>
          </div>
          <div className="page-attach-hint">
            网页正文会挂到输入框上，发送时一并交给模型；你可以选择开新会话，或接在已有会话后面。
          </div>

          <button type="button" className="page-attach-new" onClick={() => onPick(null)}>
            <Icon name="newChat" size={16} />
            <span>新会话</span>
            <span className="page-attach-badge">推荐</span>
          </button>

          <label className="page-attach-search">
            <Icon name="search" size={14} />
            <input
              value={query}
              placeholder="在已有会话里找"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>

          {list.length === 0 ? (
            <div className="page-attach-empty">{query ? "没有匹配的会话" : "还没有别的会话"}</div>
          ) : (
            <ul className="page-attach-list">
              {list.slice(0, 20).map((row) => (
                <li key={row.sessionId}>
                  <button type="button" className="page-attach-row" onClick={() => onPick(row.sessionId)}>
                    <span className="page-attach-row-title">{row.title || "未命名会话"}</span>
                    <span className="page-attach-row-meta">
                      {row.sessionId === activeSessionId ? "当前" : when(row.updatedAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          <button type="button" className="sheet-cancel" onClick={onCancel}>
            取消
          </button>
        </div>
      </div>
    </Portal>
  );
}
