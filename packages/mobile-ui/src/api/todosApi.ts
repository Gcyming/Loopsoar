/**
 * 待办读取：GET /api/todos?sessionId= → { todos: [{ content, status }] }。
 * WS 的 todos/updated 帧是增量权威，本接口只在切会话/重连时补一次基线。
 */
import { withQuery, type HostHttp } from "./http.js";
import { asRecord } from "./frames.js";
import { asTodos } from "./frames.js";
import type { TodoItem } from "./types.js";

export interface TodosApi {
  list(sessionId?: string): Promise<TodoItem[]>;
}

export function createTodosApi(http: HostHttp): TodosApi {
  return {
    list: async (sessionId) => {
      const data = await http.getJson<unknown>(withQuery("/api/todos", { sessionId }));
      return asTodos(asRecord(data)?.todos) ?? [];
    },
  };
}
