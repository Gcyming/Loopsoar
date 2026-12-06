/**
 * 移动端审批收件箱（纯逻辑）。
 *
 * 宿主会在 WS 建连/重连时补发未决 approval/request（同 requestId），所以入队是
 * 幂等操作；approval/resolved 表示该条已被任意 voter（桌面/移动/超时）结算，
 * 直接出队。requestId 是唯一键（不是旧协议的 eventId）。
 */
import type { ApprovalRequestView } from "../api/types.js";

export interface ApprovalStoreState {
  pending: ApprovalRequestView[];
}

export function createApprovalStoreState(): ApprovalStoreState {
  return { pending: [] };
}

export type ApprovalStoreEvent =
  | { type: "requested"; request: ApprovalRequestView }
  | { type: "resolved"; requestId: string }
  | { type: "clear" };

export function applyApprovalStoreEvent(
  state: ApprovalStoreState,
  event: ApprovalStoreEvent,
): ApprovalStoreState {
  switch (event.type) {
    case "requested": {
      if (state.pending.some((row) => row.requestId === event.request.requestId)) {
        return state;
      }
      return { pending: [...state.pending, event.request] };
    }
    case "resolved": {
      const pending = state.pending.filter((row) => row.requestId !== event.requestId);
      return pending.length === state.pending.length ? state : { pending };
    }
    case "clear":
      return state.pending.length === 0 ? state : { pending: [] };
  }
}

/** 当前会话可见的审批：无 sessionId（宿主级/旧帧）与会话匹配的都显示。 */
export function approvalsForSession(
  state: ApprovalStoreState,
  sessionId: string | null,
): ApprovalRequestView[] {
  if (!sessionId) return state.pending;
  return state.pending.filter(
    (row) => row.sessionId === undefined || row.sessionId === sessionId,
  );
}
