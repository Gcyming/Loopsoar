/**
 * 会话待办（todo_write 工具的宿主侧账本）。
 *
 * 为什么放在宿主而不是内核事件里：待办是「这一轮的工作清单」，
 * 真正的对话事实已经在 EventLog；待办只需按会话驻留 + 通过 WS 推给前端，
 * 不进历史、不占上下文、也不需要重启恢复（重启后模型会重新列）。
 */
import type { TodoItem, TodoStatus } from "./protocol.js";

const MAX_ITEMS = 60;

function normalizeStatus(raw: unknown): TodoStatus {
  return raw === "completed" || raw === "in_progress" ? raw : "pending";
}

export class TodoStore {
  private readonly bySession = new Map<string, TodoItem[]>();
  private readonly listeners = new Set<(sessionId: string, todos: TodoItem[]) => void>();

  onChange(listener: (sessionId: string, todos: TodoItem[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  list(sessionId: string): TodoItem[] {
    return [...(this.bySession.get(sessionId) ?? [])];
  }

  /** 整体替换（工具语义：模型每次给全量清单，避免「追加还是覆盖」的歧义）。 */
  replace(sessionId: string, todos: unknown): TodoItem[] {
    const list = Array.isArray(todos) ? todos : [];
    const next: TodoItem[] = [];
    for (const raw of list.slice(0, MAX_ITEMS)) {
      const item = (raw ?? {}) as { content?: unknown; status?: unknown };
      const content = typeof item.content === "string" ? item.content.trim() : "";
      if (!content) continue;
      next.push({ content, status: normalizeStatus(item.status) });
    }
    this.bySession.set(sessionId, next);
    for (const listener of this.listeners) {
      try {
        listener(sessionId, [...next]);
      } catch {
        // 推送失败不影响工具结果
      }
    }
    return next;
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId);
  }
}
