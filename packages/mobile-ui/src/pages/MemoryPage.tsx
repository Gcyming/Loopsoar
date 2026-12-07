/**
 * 记忆页：查看、搜索、添加、删除。
 *
 * 为什么需要它：记忆是全自动写入的，用户看不到里面有什么，
 * 就既不敢信也不敢删——一条错的记忆会持续影响每一轮（记忆召回是提示词的一部分）。
 * 这一页只做四件事：看、搜、加、删；编辑语义（取代/合并）仍由 core 的 MemoryStore 负责。
 */
import { useCallback, useEffect, useState } from "react";
import { Icon } from "../icons/index.js";
import type { MemoryApi } from "../api/memoryApi.js";
import type { MemoryItem } from "../api/types.js";

export interface MemoryPageProps {
  api: MemoryApi;
  onNotice?: (text: string) => void;
}

export function MemoryPage({ api, onNotice }: MemoryPageProps) {
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (text: string) => {
      setBusy(true);
      try {
        setItems(await api.list(text.trim() || undefined));
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setItems([]);
      } finally {
        setBusy(false);
      }
    },
    [api],
  );

  useEffect(() => {
    void load("");
  }, [load]);

  const add = async () => {
    const text = draft.trim();
    if (!text) return;
    setBusy(true);
    try {
      await api.add(text);
      setDraft("");
      await load(query);
      onNotice?.("已记住");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    try {
      await api.remove(id);
      await load(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="settings-page memory-page">
      <div className="memory-search">
        <Icon name="search" size={15} />
        <input
          value={query}
          placeholder="搜索记忆"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void load(query);
          }}
        />
        <button type="button" className="memory-search-go" onClick={() => void load(query)} aria-label="搜索">
          <Icon name="next" size={15} />
        </button>
      </div>

      <label className="settings-field">
        <span className="settings-label">手动添加一条</span>
        <textarea
          className="settings-input memory-draft"
          rows={3}
          value={draft}
          placeholder="例如：用户偏好简洁的中文回答，不要寒暄。"
          onChange={(event) => setDraft(event.target.value)}
        />
      </label>
      <button type="button" className="settings-btn settings-btn-primary" disabled={busy || !draft.trim()} onClick={() => void add()}>
        记住
      </button>

      {error ? <div className="settings-err" onClick={() => setError(null)}>{error}</div> : null}

      {items === null ? (
        <div className="settings-muted">读取中…</div>
      ) : items.length === 0 ? (
        <div className="settings-muted">{query.trim() ? "没有命中" : "还没有记忆。对话里说「记住…」或在这里手动添加。"}</div>
      ) : (
        <ul className="memory-list">
          {items.map((item) => (
            <li key={item.id} className="memory-item">
              <div className="memory-item-text">{item.text}</div>
              <div className="memory-item-meta">
                <span>{new Date(item.createdAt).toLocaleDateString()}</span>
                {item.tags.length > 0 ? <span>{item.tags.slice(0, 3).join(" · ")}</span> : null}
                <button type="button" className="memory-item-del" onClick={() => void remove(item.id)} aria-label="删除">
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
