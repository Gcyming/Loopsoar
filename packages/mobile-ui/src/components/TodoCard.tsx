/**
 * 待办卡：消息流顶部的可折叠清单（pending / in_progress / completed 三态）。
 * in_progress 带呼吸动效（CSS），折叠状态用 details 原生语义，不引依赖。
 */
import { Icon } from "../icons/index.js";
import type { TodoItem } from "../api/types.js";

export interface TodoCardProps {
  todos: TodoItem[];
  loading?: boolean;
  error?: string | null;
  onRefresh?: () => void;
}

function TodoMark({ status }: { status: TodoItem["status"] }) {
  if (status === "completed") return <Icon name="check" size={13} />;
  if (status === "in_progress") return <Icon name="clock" size={13} />;
  // pending：未开始的空心圈（用 CSS 画，避免为一个状态再引一个图标）
  return <span className="todo-dot" aria-hidden="true" />;
}

export function TodoCard({ todos, loading, error, onRefresh }: TodoCardProps) {
  if (todos.length === 0 && !loading && !error) return null;
  const done = todos.filter((item) => item.status === "completed").length;
  return (
    <details className="todo-card" open>
      <summary className="todo-card-head">
        <span className="todo-card-title">
          <Icon name="todo" size={14} className="text-ember" />
          待办
        </span>
        <span className="todo-card-count">
          {done}/{todos.length}
        </span>
        {loading ? <span className="todo-card-muted">刷新中…</span> : null}
        {onRefresh ? (
          <span
            className="todo-card-refresh"
            role="button"
            tabIndex={0}
            onClick={(event) => {
              event.preventDefault();
              onRefresh();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                onRefresh();
              }
            }}
          >
            <Icon name="refresh" size={12} />
            刷新
          </span>
        ) : null}
      </summary>
      {error ? <div className="todo-card-error">{error}</div> : null}
      <ul className="todo-card-list">
        {todos.map((item, index) => (
          <li key={index} className={`todo-item todo-item-${item.status}`}>
            <span className="todo-item-icon">
              <TodoMark status={item.status} />
            </span>
            <span className="todo-item-text">{item.content}</span>
          </li>
        ))}
      </ul>
      {todos.length === 0 ? <div className="todo-card-muted">暂无待办</div> : null}
    </details>
  );
}
