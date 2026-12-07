/**
 * 记忆页：统计 → 关系图 → 搜索 → 列表（可编辑/合并/删除）→ 手动添加 / 从文件导入。
 *
 * 与 PC 的 MemorySettingsSection 对齐的要点：
 *   · 顶部统计（总数/活跃/归档/访问量/失效）——判断"记忆到底在不在长"；
 *   · 关系图——看出哪些是孤岛（该删/该合并）；
 *   · 召回理由——搜索时显示"为什么召回这条"，与模型看到的排序一致；
 *   · 编辑与合并——记忆是自动写入的，写错了必须能改，不能只能删。
 */
import { useCallback, useEffect, useState } from "react";
import { Icon } from "../icons/index.js";
import { MemoryGraph } from "../components/MemoryGraph.js";
import { pickFiles } from "../native/filePicker.js";
import type { MemoryApi, MemoryStatsView } from "../api/memoryApi.js";
import type { MemoryItem } from "../api/types.js";

export interface MemoryPageProps {
  api: MemoryApi;
  /** 从设备文件导入（kind=memory 时走宿主的分行解析）。 */
  onImportFromFile?: () => void;
  onNotice?: (text: string) => void;
}

const REASON_LABEL: Record<string, string> = {
  lexical: "词面",
  exact: "精确",
  activation: "常用",
  graph: "关联",
  "cold-start": "冷启动",
  tag: "标签",
};

export function MemoryPage({ api, onImportFromFile, onNotice }: MemoryPageProps) {
  const [items, setItems] = useState<MemoryItem[] | null>(null);
  const [stats, setStats] = useState<MemoryStatsView | null>(null);
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string; category: string; importance: number } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);

  const load = useCallback(
    async (text: string) => {
      setBusy(true);
      try {
        setItems(await api.list(text.trim() || undefined));
        setStats(await api.stats());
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
      setSelected((prev) => prev.filter((item) => item !== id));
      await load(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const commitEdit = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      const ok = await api.update(editing.id, {
        text: editing.text.trim(),
        category: editing.category.trim() || "fact",
        importance: editing.importance,
      });
      if (!ok) setError("更新失败：宿主没有找到这条记忆");
      setEditing(null);
      await load(query);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const mergeSelected = async () => {
    if (selected.length < 2) return;
    setBusy(true);
    try {
      const ok = await api.merge(selected);
      if (!ok) setError("合并失败：条目已不存在");
      setSelected([]);
      await load(query);
      onNotice?.("已合并");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const importFromFile = async () => {
    if (onImportFromFile) {
      onImportFromFile();
      return;
    }
    const paths = await pickFiles(false).catch(() => [] as string[]);
    if (paths.length === 0) return;
    onNotice?.("已选中文件，请在设置里用「从文件导入」完成导入");
  };

  return (
    <div className="settings-page memory-page">
      {stats ? (
        <div className="memory-stats">
          <span>{stats.total} 条</span>
          <span>活跃 {stats.active}</span>
          {stats.archived > 0 ? <span>归档 {stats.archived}</span> : null}
          {stats.invalidated ? <span>已失效 {stats.invalidated}</span> : null}
          <span>访问 {stats.totalAccess}</span>
        </div>
      ) : null}

      <MemoryGraph api={api} />

      <div className="memory-search">
        <Icon name="search" size={15} />
        <input
          value={query}
          placeholder="搜索记忆（与模型召回同一套排序）"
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
      <div className="settings-actions">
        <button type="button" className="settings-btn settings-btn-primary" disabled={busy || !draft.trim()} onClick={() => void add()}>
          记住
        </button>
        <button type="button" className="settings-btn settings-btn-ghost" onClick={() => void importFromFile()}>
          <Icon name="upload" size={14} />
          从文件导入
        </button>
        {selected.length >= 2 ? (
          <button type="button" className="settings-btn settings-btn-primary" disabled={busy} onClick={() => void mergeSelected()}>
            合并所选（{selected.length}）
          </button>
        ) : null}
      </div>

      {error ? <div className="settings-err" onClick={() => setError(null)}>{error}</div> : null}

      {items === null ? (
        <div className="settings-muted">读取中…</div>
      ) : items.length === 0 ? (
        <div className="settings-muted">{query.trim() ? "没有命中" : "还没有记忆。对话里说「记住…」或在这里手动添加。"}</div>
      ) : (
        <ul className="memory-list">
          {items.map((item) => (
            <li key={item.id} className={"memory-item" + (selected.includes(item.id) ? " memory-item-selected" : "")}>
              <div className="memory-item-text">{item.text}</div>
              <div className="memory-item-meta">
                <span className="memory-item-cat">{item.category}</span>
                {item.reasons && item.reasons.length > 0 ? (
                  <span className="memory-item-reasons">
                    {item.reasons.map((reason) => REASON_LABEL[reason] ?? reason).join(" · ")}
                  </span>
                ) : null}
                <span>{new Date(item.createdAt).toLocaleDateString()}</span>
                <button
                  type="button"
                  className="memory-item-del"
                  aria-label="选择以合并"
                  onClick={() =>
                    setSelected((prev) => (prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id]))
                  }
                >
                  <Icon name="check" size={13} />
                </button>
                <button
                  type="button"
                  className="memory-item-del"
                  aria-label="编辑"
                  onClick={() => setEditing({ id: item.id, text: item.text, category: item.category ?? "fact", importance: 5 })}
                >
                  <Icon name="edit" size={13} />
                </button>
                <button type="button" className="memory-item-del" onClick={() => void remove(item.id)} aria-label="删除">
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {editing ? (
        <div className="sheet-backdrop" onClick={() => setEditing(null)}>
          <div className="sheet" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-title">编辑记忆</div>
            <textarea
              className="settings-input memory-draft"
              rows={4}
              value={editing.text}
              onChange={(event) => setEditing({ ...editing, text: event.target.value })}
            />
            <input
              className="sheet-input"
              value={editing.category}
              placeholder="分类（fact / preference / lesson …）"
              onChange={(event) => setEditing({ ...editing, category: event.target.value })}
            />
            <label className="settings-field">
              <span className="settings-label">重要度 {editing.importance}</span>
              <input
                type="range"
                min={1}
                max={10}
                value={editing.importance}
                onChange={(event) => setEditing({ ...editing, importance: Number(event.target.value) })}
              />
            </label>
            <button type="button" className="sheet-item" onClick={() => void commitEdit()}>
              保存
            </button>
            <button type="button" className="sheet-cancel" onClick={() => setEditing(null)}>
              取消
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
