/**
 * 会话写入：发送一轮 / 停止当前轮。
 *
 * 202 之后正文由 WS 事件流收敛（turn/end.data.finalText 权威），HTTP 只返回
 * 受理结果与新会话 id；移动端不做本地乐观正文，避免和 finalText 打架。
 */
import type { HostHttp } from "./http.js";
import { asBoolean, asNumber, asRecord, asString } from "./frames.js";
import type { ChatSendResponse, ChatStopResponse } from "./types.js";

export interface ChatApi {
  send(payload: {
    message: string;
    sessionId?: string;
    mode?: "build" | "plan";
    /** 推理等级；缺省 = 不思考（厂商默认）。 */
    reasoningEffort?: string;
    /** 新会话所属工作区。 */
    workspaceId?: string;
  }): Promise<ChatSendResponse>;
  stop(sessionId?: string): Promise<ChatStopResponse>;
}

export function createChatApi(http: HostHttp): ChatApi {
  return {
    send: async ({ message, sessionId, mode, reasoningEffort, workspaceId }) => {
      const body: Record<string, unknown> = { message };
      if (sessionId) body.sessionId = sessionId;
      if (mode) body.mode = mode;
      if (reasoningEffort) body.reasoningEffort = reasoningEffort;
      if (workspaceId) body.workspaceId = workspaceId;
      const data = await http.postJson<unknown>("/api/chat/send", body);
      const record = asRecord(data);
      const rows = asString(record?.sessionId);
      if (!rows) throw new Error("宿主未返回会话 id");
      return {
        accepted: asBoolean(record?.accepted) ?? true,
        sessionId: rows,
        turn: asNumber(record?.turn) ?? 0,
      };
    },

    stop: async (sessionId) => {
      const body: Record<string, unknown> = {};
      if (sessionId) body.sessionId = sessionId;
      const data = await http.postJson<unknown>("/api/chat/stop", body);
      const record = asRecord(data);
      return { stopped: asBoolean(record?.stopped) ?? false };
    },
  };
}
