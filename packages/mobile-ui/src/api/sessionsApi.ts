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
  /**
   * 设置本会话的模型覆盖（null = 清除该字段，回到跟随全局）。
   *
   * 为什么模型要挂在会话上：全局只有一份 llm.model，换一个会话的模型会把别的会话一起换掉。
   */
  setModel(
    sessionId: string,
    patch: { providerId?: string | null; model?: string | null; effort?: string | null },
  ): Promise<boolean>;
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
  const rawOverride = asRecord(row.modelOverride);
  if (rawOverride) {
    const override: { providerId?: string; model?: string; effort?: string } = {};
    const providerId = asString(rawOverride.providerId);
    const model = asString(rawOverride.model);
    const effort = asString(rawOverride.effort);
    if (providerId) override.providerId = providerId;
    if (model) override.model = model;
    if (effort) override.effort = effort;
    if (Object.keys(override).length > 0) summary.modelOverride = override;
  }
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

    setModel: async (sessionId, patch) => {
      const data = await http.postJson<unknown>("/api/session/model", { sessionId, ...patch });
      return asBoolean(asRecord(data)?.ok) ?? false;
    },
  };
}
