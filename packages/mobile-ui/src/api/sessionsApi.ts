/**
 * 会话列表 / 删除 / 重命名。
 *
 * GET /api/sessions → {sessionId,turn,status,lastSeq,title?,updatedAt?,messageCount?}[]；
 * 旧宿主没有 title/updatedAt，视图层按 id 派生标题（见 state/sessionStore）。
 */
import type { HostHttp } from "./http.js";
import { asBoolean, asNumber, asRecord, asString } from "./frames.js";
import type { SessionSummary } from "./types.js";

export interface SessionsApi {
  list(): Promise<SessionSummary[]>;
  remove(sessionId: string): Promise<boolean>;
  rename(sessionId: string, title: string): Promise<boolean>;
}

function asSummary(value: unknown): SessionSummary | null {
  const row = asRecord(value);
  if (!row) return null;
  const sessionId = asString(row.sessionId);
  if (!sessionId) return null;
  const summary: SessionSummary = {
    sessionId,
    turn: asNumber(row.turn) ?? 0,
    status: asString(row.status) ?? "idle",
    lastSeq: asNumber(row.lastSeq) ?? 0,
  };
  const title = asString(row.title);
  const updatedAt = asNumber(row.updatedAt);
  const messageCount = asNumber(row.messageCount);
  const workspaceId = asString(row.workspaceId);
  if (title && title.length > 0) summary.title = title;
  if (updatedAt !== undefined) summary.updatedAt = updatedAt;
  if (messageCount !== undefined) summary.messageCount = messageCount;
  if (workspaceId && workspaceId.length > 0) summary.workspaceId = workspaceId;
  const pinnedAt = asNumber(row.pinnedAt);
  if (pinnedAt !== undefined) summary.pinnedAt = pinnedAt;
  return summary;
}

export function createSessionsApi(http: HostHttp): SessionsApi {
  return {
    list: async () => {
      const data = await http.getJson<unknown>("/api/sessions");
      const record = asRecord(data);
      if (!Array.isArray(record?.sessions)) return [];
      const sessions: SessionSummary[] = [];
      for (const item of record.sessions) {
        const summary = asSummary(item);
        if (summary) sessions.push(summary);
      }
      return sessions;
    },

    remove: async (sessionId) => {
      const data = await http.postJson<unknown>("/api/session/delete", { sessionId });
      return asBoolean(asRecord(data)?.ok) ?? false;
    },

    rename: async (sessionId, title) => {
      const data = await http.postJson<unknown>("/api/session/rename", { sessionId, title });
      return asBoolean(asRecord(data)?.ok) ?? false;
    },
  };
}
