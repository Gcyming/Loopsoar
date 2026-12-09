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
  /**
   * 运行中插话：把一句短指令送进当前轮的合作总线，模型在**下一个轮次边界**注入。
   *
   * 为什么不打断重发：重发会让模型丢掉已经完成的一半工作；插话是「边跑边说」，
   * 与 PC 的 chat.steer 同一条链路（SteerBus）。
   */
  steer(payload: { text: string; sessionId?: string; steerId?: string }): Promise<SteerResult>;
  /** 撤销一条尚未被注入的插话（用户改主意时）。 */
  cancelSteer(payload: { steerId: string; sessionId?: string }): Promise<boolean>;
}

/** 投递结果：accepted=false 不是请求失败，而是"此刻没有运行中的轮次 / 队列满"。 */
export interface SteerResult {
  accepted: boolean;
  steerId: string;
  reason?: "no-running" | "full" | "empty" | "duplicate";
}

/** 失败原因的用户话术：给用户看的，不是给日志看的。 */
export function steerReasonText(reason: SteerResult["reason"]): string {
  switch (reason) {
    case "no-running":
      return "当前没有运行中的回合，这句话已放回输入框";
    case "full":
      return "插话队列已满（最多 8 条），等这一轮推进后再试";
    case "empty":
      return "插话内容为空";
    case "duplicate":
      return "这句已经在队列里了";
    default:
      return "插话未被接受";
  }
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

    steer: async ({ text, sessionId, steerId }) => {
      const body: Record<string, unknown> = { text };
      if (sessionId) body.sessionId = sessionId;
      if (steerId) body.steerId = steerId;
      const data = await http.postJson<unknown>("/api/chat/steer", body);
      const record = asRecord(data);
      const raw = asString(record?.reason);
      const reason =
        raw === "no-running" || raw === "full" || raw === "empty" || raw === "duplicate" ? raw : undefined;
      return {
        accepted: asBoolean(record?.accepted) ?? false,
        steerId: asString(record?.steerId) ?? steerId ?? "",
        ...(reason ? { reason } : {}),
      };
    },

    cancelSteer: async ({ steerId, sessionId }) => {
      const body: Record<string, unknown> = { steerId };
      if (sessionId) body.sessionId = sessionId;
      const data = await http.postJson<unknown>("/api/chat/steer/cancel", body);
      return asBoolean(asRecord(data)?.cancelled) ?? false;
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
