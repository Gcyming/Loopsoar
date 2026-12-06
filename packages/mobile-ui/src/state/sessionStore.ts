/**
 * 会话列表（纯逻辑）。
 *
 * 宿主 v2 提供 title/updatedAt/messageCount；旧宿主只有 {sessionId,turn,status,lastSeq}，
 * 此时按 id 派生稳定标题、按 lastSeq 排序，并派生中文状态文案。
 */
import type { SessionSummary, SessionView } from "../api/types.js";

export interface SessionStoreState {
  sessions: SessionSummary[];
  activeId: string | null;
}

export function createSessionStoreState(
  initial: Partial<SessionStoreState> = {},
): SessionStoreState {
  return {
    sessions: initial.sessions ? sortSessions(initial.sessions) : [],
    activeId: initial.activeId ?? null,
  };
}

export type SessionStoreEvent =
  | { type: "loaded"; sessions: SessionSummary[]; activeId?: string | null }
  | { type: "active_changed"; sessionId: string | null }
  | { type: "upsert"; session: SessionSummary }
  | { type: "removed"; sessionId: string }
  | { type: "clear" };

export function applySessionStoreEvent(
  state: SessionStoreState,
  event: SessionStoreEvent,
): SessionStoreState {
  switch (event.type) {
    case "loaded": {
      const sessions = sortSessions(event.sessions);
      const activeId =
        event.activeId !== undefined
          ? event.activeId
          : sessions.some((row) => row.sessionId === state.activeId)
            ? state.activeId
            : sessions[0]?.sessionId ?? null;
      return { sessions, activeId };
    }
    case "active_changed":
      return state.activeId === event.sessionId
        ? state
        : { ...state, activeId: event.sessionId };
    case "upsert": {
      const exists = state.sessions.some((row) => row.sessionId === event.session.sessionId);
      const sessions = exists
        ? state.sessions.map((row) =>
            row.sessionId === event.session.sessionId ? event.session : row,
          )
        : [...state.sessions, event.session];
      return { sessions: sortSessions(sessions), activeId: state.activeId };
    }
    case "removed": {
      const sessions = state.sessions.filter((row) => row.sessionId !== event.sessionId);
      if (sessions.length === state.sessions.length) return state;
      const activeId = state.activeId === event.sessionId ? sessions[0]?.sessionId ?? null : state.activeId;
      return { sessions, activeId };
    }
    case "clear":
      return { sessions: [], activeId: null };
  }
}

export function sortSessions(sessions: readonly SessionSummary[]): SessionSummary[] {
  return [...sessions].sort((a, b) => {
    const au = a.updatedAt ?? 0;
    const bu = b.updatedAt ?? 0;
    if (bu !== au) return bu - au;
    if (b.lastSeq !== a.lastSeq) return b.lastSeq - a.lastSeq;
    if (b.turn !== a.turn) return b.turn - a.turn;
    return a.sessionId.localeCompare(b.sessionId);
  });
}

const STATUS_LABELS: Record<string, string> = {
  idle: "待命",
  running: "生成中",
  done: "完成",
  budget: "预算用尽",
  aborted: "已停止",
  silent: "无输出",
  "no-progress": "无进展",
  error: "出错",
};

export function sessionStatusLabel(status: string): string {
  return STATUS_LABELS[status] ?? status;
}

/** 无标题时的兜底名：空会话叫「新会话」，否则「会话 <id 前 6 位>」。 */
export function sessionFallbackTitle(session: SessionSummary): string {
  if (session.lastSeq === 0 && session.turn === 0) return "新会话";
  return `会话 ${session.sessionId.slice(0, 6)}`;
}

export function toSessionView(session: SessionSummary): SessionView {
  const view: SessionView = {
    id: session.sessionId,
    title: session.title && session.title.trim().length > 0 ? session.title : sessionFallbackTitle(session),
    turn: session.turn,
    status: session.status,
    statusLabel: sessionStatusLabel(session.status),
    lastSeq: session.lastSeq,
  };
  if (session.updatedAt !== undefined) view.updatedAt = session.updatedAt;
  if (session.messageCount !== undefined) view.messageCount = session.messageCount;
  if (session.workspaceId) view.workspaceId = session.workspaceId;
  return view;
}

export function toSessionViews(sessions: readonly SessionSummary[]): SessionView[] {
  return sessions.map(toSessionView);
}
