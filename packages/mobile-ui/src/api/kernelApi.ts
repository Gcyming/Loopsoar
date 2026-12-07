/**
 * 内核 HTTP 读接口：/api/view 投影与 /api/events 事件页。
 *
 * 移动端以投影为初始态（A2/A3）：先 view 拿到已累计的 finalText/tool/reasoning，
 * 再从 view.lastSeq 续订阅；事件页只在排障/重放路径使用。
 */
import { withQuery, type HostHttp } from "./http.js";
import { asKernelEvents, asKernelProjection, asRecord, asNumber, asBoolean } from "./frames.js";
import type { EventsResponse, ViewResponse, ViewTurn } from "./types.js";

export interface MobileKernelApi {
  view(sessionId: string): Promise<ViewResponse>;
  events(payload: { sessionId: string; cursor?: number; limit?: number }): Promise<EventsResponse>;
}

/** 逐轮历史：只接受结构完整的行，缺字段的直接跳过而不是塞空串（会让时间线错位）。 */
function asTurns(value: unknown): ViewTurn[] {
  if (!Array.isArray(value)) return [];
  const out: ViewTurn[] = [];
  for (const item of value) {
    const row = asRecord(item);
    if (!row) continue;
    const turn = asNumber(row.turn);
    const user = typeof row.user === "string" ? row.user : "";
    const assistant = typeof row.assistant === "string" ? row.assistant : "";
    if (turn === undefined || user.length === 0) continue;
    const ts = asNumber(row.ts);
    out.push({ turn, user, assistant, ...(ts !== undefined ? { ts } : {}) });
  }
  return out;
}

export function createKernelApi(http: HostHttp): MobileKernelApi {
  return {
    view: async (sessionId) => {
      const data = await http.getJson<unknown>(withQuery("/api/view", { sessionId }));
      const record = asRecord(data);
      if (!record) return { ok: false, view: null, reason: "宿主返回了无法识别的投影" };
      const ok = asBoolean(record.ok) ?? false;
      const reason = typeof record.reason === "string" ? record.reason : undefined;
      if (!ok) return { ok: false, view: null, ...(reason ? { reason } : {}) };
      const view = asKernelProjection(record.view);
      if (!view) return { ok: false, view: null, reason: reason ?? "投影格式不合法" };
      const turns = asTurns(record.turns);
      return { ok: true, view, ...(turns.length > 0 ? { turns } : {}) };
    },

    events: async ({ sessionId, cursor, limit }) => {
      const data = await http.getJson<unknown>(
        withQuery("/api/events", { sessionId, cursor, limit }),
      );
      const record = asRecord(data);
      const events = asKernelEvents(record?.events) ?? [];
      return {
        events,
        cursor: asNumber(record?.cursor) ?? cursor ?? 0,
        lastSeq: asNumber(record?.lastSeq) ?? 0,
        needsResync: asBoolean(record?.needsResync) ?? false,
        retainedFrom: asNumber(record?.retainedFrom) ?? 0,
        instanceId: typeof record?.instanceId === "string" ? record.instanceId : "",
      };
    },
  };
}
