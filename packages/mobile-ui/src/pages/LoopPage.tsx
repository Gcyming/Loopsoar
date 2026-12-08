/**
 * Agent 循环（Loop）设置页：与 PC 的 LoopStudioSection 同构，裁到手机上可用的部分。
 *
 * 三件事：
 *   ① 选择当前生效的循环（内置 core-loop 永远在，且不可删改）；
 *   ② 编辑声明式配置：附加提示、轮次/工具调用上限、工具白名单、阶段开关；
 *   ③ **完全自定义**：手动编辑阶段数组（PC 的「完全自定义」就是这个），
 *      每个阶段可以自建 id、名字、工具集合、提示词。
 *
 * 为什么要露出「完全自定义」：预设阶段覆盖不了用户的真实工作流，
 * PC 允许用户自己写阶段；只给开关不给自定义，等于把能力砍掉一半。
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "../icons/index.js";
import type { LoopApi, LoopEntry, LoopStage, LoopState } from "../api/loopApi.js";

export interface LoopPageProps {
  api: LoopApi;
}

interface Draft {
  id: string;
  name: string;
  description: string;
  systemPromptAppend: string;
  maxRounds: string;
  maxToolCalls: string;
  allowedTools: string;
  customStages: boolean;
  stages: LoopStage[];
}

function emptyDraft(state: LoopState): Draft {
  return {
    id: "",
    name: "",
    description: "",
    systemPromptAppend: "",
    maxRounds: "",
    maxToolCalls: "",
    allowedTools: "",
    customStages: false,
    stages: state.catalog.map((stage) => ({ id: stage.id, enabled: true })),
  };
}

function draftOf(entry: LoopEntry, state: LoopState): Draft {
  const byId = new Map((entry.stages ?? []).map((stage) => [stage.id, stage]));
  const stages: LoopStage[] = state.catalog.map((stage) => {
    const saved = byId.get(stage.id);
    return { id: stage.id, enabled: saved ? saved.enabled : true };
  });
  // 自定义阶段（catalog 里没有的）原样保留
  for (const stage of entry.stages ?? []) {
    if (!state.catalog.some((item) => item.id === stage.id)) stages.push(stage);
  }
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description ?? "",
    systemPromptAppend: entry.systemPromptAppend ?? "",
    maxRounds: entry.maxRounds ? String(entry.maxRounds) : "",
    maxToolCalls: entry.maxToolCalls ? String(entry.maxToolCalls) : "",
    allowedTools: (entry.allowedTools ?? []).join(", "),
    customStages: stages.some((stage) => !state.catalog.some((item) => item.id === stage.id)),
    stages,
  };
}

export function LoopPage({ api }: LoopPageProps) {
  const [state, setState] = useState<LoopState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await api.state());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeEntry = useMemo(
    () => state?.loops.find((loop) => loop.id === state.activeId) ?? null,
    [state],
  );

  const startNew = () => {
    if (!state) return;
    setEditing("");
    setDraft(emptyDraft(state));
    setSaved(null);
  };

  const startEdit = (entry: LoopEntry) => {
    if (!state || entry.builtin) return;
    setEditing(entry.id);
    setDraft(draftOf(entry, state));
    setSaved(null);
  };

  const apply = async (next: LoopState) => {
    setState(next);
    setSaved("已保存");
  };

  const save = async () => {
    if (!draft || busy) return;
    setBusy(true);
    setError(null);
    try {
      /**
       * 阶段必须**整份发送**，包括 enabled:false 的那些。
       *
       * 上一版在非自定义模式下把关闭的阶段过滤掉了——宿主收不到 enabled:false，
       * 于是那个阶段的工具照样可见可执行，开关完全失效（配置成功、行为没变）。
       * 自定义模式下也一样：用户写的阶段可能故意关着，留着才能表达"关"。
       */
      const stages = draft.stages.map((stage) => ({
        id: stage.id,
        enabled: stage.enabled,
        ...(stage.name ? { name: stage.name } : {}),
        ...(stage.tools ? { tools: stage.tools } : {}),
        ...(stage.prompt ? { prompt: stage.prompt } : {}),
      }));
      const payload: Record<string, unknown> = {
        id: draft.id.trim().toLowerCase(),
        name: draft.name.trim(),
      };
      if (draft.description.trim()) payload.description = draft.description.trim();
      if (draft.systemPromptAppend.trim()) payload.systemPromptAppend = draft.systemPromptAppend;
      if (draft.maxRounds.trim()) payload.maxRounds = Number(draft.maxRounds);
      if (draft.maxToolCalls.trim()) payload.maxToolCalls = Number(draft.maxToolCalls);
      const tools = draft.allowedTools.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean);
      if (tools.length > 0) payload.allowedTools = tools;
      if (stages.length > 0) payload.stages = stages;
      await apply(await api.save(payload as never));
      setDraft(null);
      setEditing(null);
    } catch (err) {
      // 宿主的 400 带可读原因（id 非法 / 缺名称），直接显示给用户
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const activate = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await apply(await api.setActive(id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await apply(await api.remove(id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (error && !state) return <div className="settings-page"><div className="settings-err">{error}</div></div>;
  if (!state) return <div className="settings-page"><div className="settings-muted">读取中…</div></div>;

  if (draft) {
    const toggleStage = (id: string) => {
      setDraft((prev) =>
        prev
          ? { ...prev, stages: prev.stages.map((stage) => (stage.id === id ? { ...stage, enabled: !stage.enabled } : stage)) }
          : prev,
      );
    };
    return (
      <div className="settings-page">
        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="auto" size={14} />
            {editing ? "编辑循环" : "新建循环"}
          </h2>
          <label className="settings-field">
            <span className="settings-label">标识（小写字母/数字/连字符）</span>
            <input
              className="settings-input"
              value={draft.id}
              disabled={Boolean(editing)}
              placeholder="fast-research"
              onChange={(event) => setDraft({ ...draft, id: event.target.value })}
            />
          </label>
          <label className="settings-field">
            <span className="settings-label">名称</span>
            <input
              className="settings-input"
              value={draft.name}
              placeholder="快速调研"
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <label className="settings-field">
            <span className="settings-label">说明（可选）</span>
            <input
              className="settings-input"
              value={draft.description}
              onChange={(event) => setDraft({ ...draft, description: event.target.value })}
            />
          </label>
        </section>

        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="bulb" size={14} />
            行为
          </h2>
          <label className="settings-field">
            <span className="settings-label">附加提示（每轮追加在规则之后）</span>
            <textarea
              className="settings-textarea"
              rows={4}
              value={draft.systemPromptAppend}
              placeholder="例如：先列计划再动手；结论必须给出来源。"
              onChange={(event) => setDraft({ ...draft, systemPromptAppend: event.target.value })}
            />
          </label>
          <div className="settings-row2">
            <label className="settings-field">
              <span className="settings-label">最大轮数</span>
              <input
                className="settings-input"
                inputMode="numeric"
                value={draft.maxRounds}
                placeholder={`≤ ${state.hard.maxRounds}`}
                onChange={(event) => setDraft({ ...draft, maxRounds: event.target.value.replace(/[^0-9]/g, "") })}
              />
            </label>
            <label className="settings-field">
              <span className="settings-label">最大工具调用</span>
              <input
                className="settings-input"
                inputMode="numeric"
                value={draft.maxToolCalls}
                placeholder={`≤ ${state.hard.maxToolCalls}`}
                onChange={(event) => setDraft({ ...draft, maxToolCalls: event.target.value.replace(/[^0-9]/g, "") })}
              />
            </label>
          </div>
          <label className="settings-field">
            <span className="settings-label">工具白名单（逗号分隔，留空=不限制）</span>
            <input
              className="settings-input"
              value={draft.allowedTools}
              placeholder="ops_bash, web_search"
              onChange={(event) => setDraft({ ...draft, allowedTools: event.target.value })}
            />
          </label>
        </section>

        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="todo" size={14} />
            阶段
          </h2>
          <div className="settings-muted">
            关闭某个阶段 = 该阶段的工具对模型不可见、也不允许执行（只会收紧，不会放宽）。
          </div>
          {state.catalog.map((stage) => {
            const current = draft.stages.find((item) => item.id === stage.id);
            const on = current ? current.enabled : true;
            return (
              <button
                key={stage.id}
                type="button"
                role="switch"
                aria-checked={on}
                className={"settings-switch" + (on ? " settings-switch-on" : "")}
                onClick={() => toggleStage(stage.id)}
              >
                <span className="settings-switch-track">
                  <span className="settings-switch-knob" />
                </span>
                <span className="settings-switch-label">
                  {stage.name}
                  <span className="settings-switch-hint">{stage.description}</span>
                </span>
              </button>
            );
          })}
        </section>

        <section className="settings-section">
          <h2 className="settings-title">
            <Icon name="sparkle" size={14} />
            完全自定义阶段
          </h2>
          <button
            type="button"
            role="switch"
            aria-checked={draft.customStages}
            className={"settings-switch" + (draft.customStages ? " settings-switch-on" : "")}
            onClick={() => setDraft({ ...draft, customStages: !draft.customStages })}
          >
            <span className="settings-switch-track">
              <span className="settings-switch-knob" />
            </span>
            <span>自己定义阶段（不再使用上面的预设开关）</span>
          </button>

          {draft.customStages ? (
            <div className="loop-custom">
              {draft.stages
                .filter((stage) => !state.catalog.some((item) => item.id === stage.id))
                .map((stage, index) => {
                  const mutate = (patch: Partial<LoopStage>) => {
                    setDraft((prev) =>
                      prev
                        ? {
                            ...prev,
                            stages: prev.stages.map((item) =>
                              item.id === stage.id && item === prev.stages.find((x) => x.id === stage.id)
                                ? { ...item, ...patch }
                                : item,
                            ),
                          }
                        : prev,
                    );
                  };
                  return (
                    <div key={stage.id + index} className="loop-custom-stage">
                      <input
                        className="settings-input"
                        value={stage.id}
                        placeholder="阶段 id"
                        onChange={(event) => {
                          const next = event.target.value.trim().toLowerCase();
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  stages: prev.stages.map((item, i) =>
                                    i === prev.stages.indexOf(stage) ? { ...item, id: next } : item,
                                  ),
                                }
                              : prev,
                          );
                        }}
                      />
                      <input
                        className="settings-input"
                        value={stage.name ?? ""}
                        placeholder="阶段名称"
                        onChange={(event) => {
                          const value = event.target.value;
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  stages: prev.stages.map((item, i) =>
                                    i === prev.stages.indexOf(stage) ? { ...item, name: value } : item,
                                  ),
                                }
                              : prev,
                          );
                        }}
                      />
                      <input
                        className="settings-input"
                        value={(stage.tools ?? []).join(", ")}
                        placeholder="该阶段允许的工具（逗号分隔）"
                        onChange={(event) => {
                          const value = event.target.value;
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  stages: prev.stages.map((item, i) =>
                                    i === prev.stages.indexOf(stage)
                                      ? {
                                          ...item,
                                          tools: value.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean),
                                        }
                                      : item,
                                  ),
                                }
                              : prev,
                          );
                        }}
                      />
                      <textarea
                        className="settings-textarea"
                        rows={3}
                        value={stage.prompt ?? ""}
                        placeholder="该阶段的能力提示"
                        onChange={(event) => {
                          const value = event.target.value;
                          setDraft((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  stages: prev.stages.map((item, i) =>
                                    i === prev.stages.indexOf(stage) ? { ...item, prompt: value } : item,
                                  ),
                                }
                              : prev,
                          );
                        }}
                      />
                      <button
                        type="button"
                        className="settings-btn settings-btn-ghost"
                        onClick={() =>
                          setDraft((prev) =>
                            prev ? { ...prev, stages: prev.stages.filter((item) => item !== stage) } : prev,
                          )
                        }
                      >
                        删除这个阶段
                      </button>
                    </div>
                  );
                })}
              <button
                type="button"
                className="settings-btn"
                onClick={() =>
                  setDraft((prev) =>
                    prev
                      ? {
                          ...prev,
                          stages: [
                            ...prev.stages,
                            { id: "stage-" + (prev.stages.length + 1), enabled: true, name: "", tools: [], prompt: "" },
                          ],
                        }
                      : prev,
                  )
                }
              >
                添加阶段
              </button>
            </div>
          ) : null}
        </section>

        {error ? <div className="settings-err">{error}</div> : null}

        <div className="settings-actions">
          <button type="button" className="settings-btn" disabled={busy} onClick={() => void save()}>
            {busy ? "保存中…" : "保存"}
          </button>
          <button
            type="button"
            className="settings-btn settings-btn-ghost"
            onClick={() => {
              setDraft(null);
              setEditing(null);
            }}
          >
            取消
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="settings-page">
      <section className="settings-section">
        <h2 className="settings-title">
          <Icon name="auto" size={14} />
          当前循环
        </h2>
        <div className="settings-value">
          {activeEntry ? activeEntry.name : "标准循环"}
          {activeEntry?.builtin ? "（内置）" : ""}
        </div>
        {activeEntry?.systemPromptAppend ? (
          <div className="settings-muted">附加提示：{activeEntry.systemPromptAppend.slice(0, 120)}</div>
        ) : null}
        {activeEntry?.maxRounds || activeEntry?.maxToolCalls ? (
          <div className="settings-muted">
            上限：{activeEntry.maxRounds ?? "默认"} 轮 / {activeEntry.maxToolCalls ?? "默认"} 次工具调用
          </div>
        ) : null}
      </section>

      <section className="settings-section">
        <h2 className="settings-title">
          <Icon name="todo" size={14} />
          全部循环
        </h2>
        <ul className="loop-list">
          {state.loops.map((loop) => (
            <li key={loop.id} className={"loop-row" + (loop.active ? " is-active" : "")}>
              <button type="button" className="loop-row-main" onClick={() => void activate(loop.id)}>
                <span className="loop-row-name">
                  {loop.name}
                  {loop.builtin ? <span className="loop-badge">内置</span> : null}
                  {!loop.valid ? <span className="loop-badge loop-badge-err">配置有误</span> : null}
                </span>
                <span className="loop-row-desc">
                  {loop.description ?? (loop.builtin ? "规划 → 检索 → 执行 → 汇报" : loop.id)}
                </span>
                {loop.error ? <span className="loop-row-error">{loop.error}</span> : null}
              </button>
              {loop.builtin ? null : (
                <div className="loop-row-actions">
                  <button type="button" className="loop-icon" onClick={() => startEdit(loop)} aria-label="编辑">
                    <Icon name="edit" size={14} />
                  </button>
                  <button type="button" className="loop-icon" onClick={() => void remove(loop.id)} aria-label="删除">
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
        <button type="button" className="settings-btn" onClick={startNew}>
          新建循环
        </button>
        {saved ? <div className="settings-muted">{saved}</div> : null}
        {error ? <div className="settings-err">{error}</div> : null}
      </section>

      <section className="settings-section">
        <div className="settings-muted">
          循环决定模型"怎么做事"：附加提示改变策略，阶段开关收紧工具面，上限控制成本。
          内置「标准循环」永远可用，自定义循环配置坏了也不会影响它。
        </div>
      </section>
    </div>
  );
}
