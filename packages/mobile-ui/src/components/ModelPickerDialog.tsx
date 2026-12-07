/**
 * 模型选择弹窗：搜索 + 全选 + 列表 + 添加所选。
 *
 * 为什么做成弹窗而不是内联列表：上游可能有几十上百个模型，内联会把表单推到看不见的地方，
 * 而"选完就走"是一次性动作——弹窗天然带边界，用户知道从哪里来回哪里去。
 *
 * 全选是三态（全选/半选/未选）：只做二态的话，用户勾了两个之后就无法表达"我只要这两个"以外的意思，
 * 而真实需求恰恰是"在几十个里挑几个"。
 */
import { useMemo, useState } from "react";
import { Icon } from "../icons/index.js";
import { Portal } from "./Portal.js";

/**
 * 弹窗里的一行。
 *
 * 除 id 外还带宿主推断出的能力：选中时一并写进模型配置，
 * 用户进去改的是"不对的那一项"，而不是从空白开始填。
 */
export interface ModelOption {
  id: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  vision?: boolean;
  thinking?: boolean;
  thinkingEfforts?: string[];
  /** 已经在供应商里的模型：默认勾上，取消勾选即移除。 */
  existing?: boolean;
}

export interface ModelPickerDialogProps {
  options: ModelOption[];
  /** 已选中的 id（打开时默认勾上）。 */
  initialSelected: string[];
  onCancel: () => void;
  onConfirm: (ids: string[]) => void;
}

export function ModelPickerDialog({ options, initialSelected, onCancel, onConfirm }: ModelPickerDialogProps) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string[]>(initialSelected);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((row) => row.id.toLowerCase().includes(q));
  }, [options, query]);

  // 全选只作用于**当前可见**的行：搜索后点全选，语义是"把搜到的都选上"，
  // 而不是偷偷把看不见的 80 个也勾了。
  const visibleIds = visible.map((row) => row.id);
  const selectedVisible = visibleIds.filter((id) => selected.includes(id)).length;
  const allOn = visibleIds.length > 0 && selectedVisible === visibleIds.length;
  const someOn = selectedVisible > 0 && !allOn;

  const toggleAll = () => {
    setSelected((prev) => {
      if (allOn) return prev.filter((id) => !visibleIds.includes(id));
      const next = new Set(prev);
      for (const id of visibleIds) next.add(id);
      return [...next];
    });
  };

  const toggleOne = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <Portal>
    <div className="dialog-backdrop" onClick={onCancel} role="presentation">
      <div className="dialog model-picker" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
        <div className="model-picker-head">
          <button
            type="button"
            className={"model-picker-all" + (allOn ? " is-on" : someOn ? " is-half" : "")}
            onClick={toggleAll}
            aria-label={allOn ? "取消全选" : "全选"}
            aria-pressed={allOn}
          >
            <span className="model-effort-box is-lg">
              {allOn ? <Icon name="check" size={12} /> : someOn ? <span className="model-effort-dash" /> : null}
            </span>
          </button>
          <div className="model-picker-search">
            <Icon name="search" size={15} />
            <input
              value={query}
              placeholder="搜索模型"
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>

        <div className="model-picker-count">
          共 {visible.length} 个{query.trim() ? `（匹配「${query.trim()}」）` : ""} · 已选 {selected.length}
        </div>

        <ul className="model-picker-list">
          {visible.length === 0 ? (
            <li className="model-picker-empty">{options.length === 0 ? "上游没有返回任何模型" : "没有匹配的模型"}</li>
          ) : (
            visible.map((row) => {
              const on = selected.includes(row.id);
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    className={"model-picker-row" + (on ? " is-on" : "")}
                    onClick={() => toggleOne(row.id)}
                    role="checkbox"
                    aria-checked={on}
                  >
                    <span className={"model-effort-box" + (on ? " is-on" : "")}>
                      {on ? <Icon name="check" size={12} /> : null}
                    </span>
                    <span className="model-picker-name">{row.id}</span>
                  </button>
                </li>
              );
            })
          )}
        </ul>

        <div className="model-picker-foot">
          <button type="button" className="settings-btn settings-btn-ghost" onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="settings-btn settings-btn-primary"
            onClick={() => onConfirm(selected)}
            disabled={selected.length === 0}
          >
            添加所选{selected.length > 0 ? `（${selected.length}）` : ""}
          </button>
        </div>
      </div>
    </div>
    </Portal>
  );
}
