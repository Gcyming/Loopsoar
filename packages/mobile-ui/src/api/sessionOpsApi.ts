/**
 * 会话级操作：置顶、回滚、分叉、清空、导出。
 *
 * 这些动作都会改**内核事件日志**（不只是界面状态），所以必须由宿主执行，
 * 前端只发意图、再用返回的新历史重画——本地"先删了再说"会和磁盘对不上。
 */
import type { HostHttp } from "./http.js";
import { asBoolean, asRecord, asString } from "./frames.js";

export interface SessionOpsApi {
  pin: (sessionId: string, pinned: boolean) => Promise<boolean>;
  /** 回滚到前 keepTurns 轮；返回被删掉那一轮的用户原文（放回输入框）。 */
  rollback: (sessionId: string, keepTurns: number) => Promise<{ ok: boolean; userText: string }>;
  /** 分叉：复制前 keepTurns 轮成新会话，返回新会话 id。 */
  fork: (sessionId: string, keepTurns: number) => Promise<{ ok: boolean; sessionId: string | null }>;
  clear: (sessionId: string) => Promise<boolean>;
  /** 导出 Markdown（返回文本，由调用方决定复制还是分享）。 */
  exportMarkdown: (sessionId: string) => Promise<string>;
}

export function createSessionOpsApi(http: HostHttp): SessionOpsApi {
  return {
    async pin(sessionId, pinned) {
      const data = await http.postJson<unknown>("/api/session/pin", { sessionId, pinned });
      return asBoolean(asRecord(data)?.ok) ?? false;
    },
    async rollback(sessionId, keepTurns) {
      const data = asRecord(await http.postJson<unknown>("/api/session/rollback", { sessionId, keepTurns })) ?? {};
      return { ok: asBoolean(data.ok) ?? false, userText: asString(data.userText) ?? "" };
    },
    async fork(sessionId, keepTurns) {
      const data = asRecord(await http.postJson<unknown>("/api/session/fork", { sessionId, keepTurns })) ?? {};
      return { ok: asBoolean(data.ok) ?? false, sessionId: asString(data.sessionId) ?? null };
    },
    async clear(sessionId) {
      const data = await http.postJson<unknown>("/api/session/clear", { sessionId });
      return asBoolean(asRecord(data)?.ok) ?? false;
    },
    async exportMarkdown(sessionId) {
      const data = await http.getJson<unknown>("/api/session/export?sessionId=" + encodeURIComponent(sessionId));
      return asString(asRecord(data)?.markdown) ?? "";
    },
  };
}
