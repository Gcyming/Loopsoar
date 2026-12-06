/**
 * 待办清单：会话切换时 GET /api/todos 取基线，之后由 todos/updated 帧增量覆盖。
 * sessionId 为空的帧视为当前会话的更新（旧宿主不带该字段）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { TodosApi } from "../api/todosApi.js";
import type { HostServerFrame, TodoItem } from "../api/types.js";

export interface UseTodosOptions {
  api: TodosApi | null;
  sessionId: string | null;
  enabled: boolean;
  subscribeFrames: (listener: (frame: HostServerFrame) => void) => () => void;
}

export interface TodosHandle {
  todos: TodoItem[];
  loading: boolean;
  error: string | null;
  refresh: () => void;
}

export function useTodos(options: UseTodosOptions): TodosHandle {
  const { api, sessionId, enabled, subscribeFrames } = options;
  const [todos, setTodos] = useState<TodoItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  const refresh = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    if (!enabled || !api) {
      setTodos([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const list = await api.list(sessionId ?? undefined);
        if (!cancelled) {
          setTodos(list);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "待办加载失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [api, enabled, sessionId, reloadKey]);

  useEffect(() => {
    if (!enabled) return;
    return subscribeFrames((frame) => {
      if (frame.type !== "todos/updated") return;
      const active = sessionIdRef.current;
      if (frame.sessionId && active && frame.sessionId !== active) return;
      setTodos(frame.todos);
      setError(null);
    });
  }, [enabled, subscribeFrames]);

  return { todos, loading, error, refresh };
}
