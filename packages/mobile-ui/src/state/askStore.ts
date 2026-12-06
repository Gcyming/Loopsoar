/**
 * 询问卡收件箱（纯逻辑）。
 *
 * ask/request 可能重复到达（重连补发），入队按 requestId 幂等；ask/resolved 表示
 * 任意端已答复，直接把该条标为已回答（保留卡片，让用户看到结论）。
 */
import type { AskRequestView } from "../api/types.js";

export interface AskEntry {
  request: AskRequestView;
  answered: boolean;
  answer?: string;
}

export interface AskStoreState {
  items: AskEntry[];
}

export function createAskStoreState(): AskStoreState {
  return { items: [] };
}

export type AskStoreEvent =
  | { type: "requested"; request: AskRequestView }
  | { type: "resolved"; requestId: string }
  | { type: "answered"; requestId: string; answer: string }
  | { type: "clear" };

export function applyAskStoreEvent(state: AskStoreState, event: AskStoreEvent): AskStoreState {
  switch (event.type) {
    case "requested": {
      if (state.items.some((row) => row.request.requestId === event.request.requestId)) return state;
      return { items: [...state.items, { request: event.request, answered: false }] };
    }
    case "resolved":
    case "answered": {
      let changed = false;
      const items = state.items.map((row) => {
        if (row.request.requestId !== event.requestId || row.answered) return row;
        changed = true;
        return event.type === "answered"
          ? { request: row.request, answered: true, answer: event.answer }
          : { request: row.request, answered: true };
      });
      return changed ? { items } : state;
    }
    case "clear":
      return state.items.length === 0 ? state : { items: [] };
  }
}

/** 当前会话要显示的询问卡：取最后一条（无 sessionId 的宿主级帧对全部会话可见）。 */
export function activeAskForSession(state: AskStoreState, sessionId: string | null): AskEntry | null {
  for (let index = state.items.length - 1; index >= 0; index -= 1) {
    const entry = state.items[index];
    if (!entry) continue;
    const owner = entry.request.sessionId;
    if (!sessionId || !owner || owner === sessionId) return entry;
  }
  return null;
}
