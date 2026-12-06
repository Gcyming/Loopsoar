/**
 * 供应商编辑页（新建 / 已有）。
 *
 * 与上一版 ModelConfigPage 的区别：
 *   · 删掉"演示"档——真机上演示模型毫无意义，只会让人以为有个能用的东西；
 *   · 请求头说明从一大段缩成两行以内；
 *   · 原先"当前状态"占位改成**获取模型列表**：点一下拉列表 → 弹窗挑选 → 回到本页，
 *     已选模型列在下方；
 *   · 保存后才回到供应商列表（不在中途落盘半成品）。
 *
 * 为什么拉列表要用草稿参数而不是已保存设置：此时 Key 只在内存里。
 * 若强制"先保存再拉取"，一旦 Key 写错，磁盘上就留了一份坏配置。
 */
import { useMemo, useState } from "react";
import { Icon } from "../icons/index.js";
import { Segmented } from "../components/Segmented.js";
import { ModelPickerDialog, type ModelOption } from "../components/ModelPickerDialog.js";
import type { ModelsApi } from "../api/modelsApi.js";
import type { ProviderConfig, ProviderModel } from "../api/types.js";
import type { SettingsHandle } from "../hooks/useSettings.js";

export interface ProviderFormPageProps {
  settings: SettingsHandle;
  modelsApi: ModelsApi;
  /** null = 新建。 */
  provider: ProviderConfig | null;
  onDone: () => void;
}

const EFFORTS = ["低", "中", "高", "超高", "最高"];

function blankProvider(): ProviderConfig {
  return {
    id: "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: "",
    baseUrl: "",
    apiFormat: "auto",
    hasKey: false,
    models: [],
  };
}

export function ProviderFormPage({ settings, modelsApi, provider, onDone }: ProviderFormPageProps) {
  const [form, setForm] = useState<ProviderConfig>(provider ?? blankProvider());
  const [apiKey, setApiKey] = useState("");
  const [headers, setHeaders] = useState(settings.draft?.headers ?? "");
  const [picking, setPicking] = useState(false);
  const [options, setOptions] = useState<ModelOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** 展开在编辑能力的那个模型 id。 */
  const [editingModel, setEditingModel] = useState<string | null>(null);

  const patch = (next: Partial<ProviderConfig>) => setForm((prev) => ({ ...prev, ...next }));

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; latencyMs?: number; error?: string } | null>(null);

  const canFetch = form.baseUrl.trim().length > 0;

  const testConnection = async () => {
    const modelId = form.models[0]?.id;
    if (!modelId) return;
    setTesting(true);
    setTestResult(null);
    try {
      const result = await settings.testWith({
        baseUrl: form.baseUrl.trim(),
        model: modelId,
        apiFormat: form.apiFormat,
        headers,
        ...(apiKey ? { apiKey } : {}),
      });
      setTestResult(result);
    } finally {
      setTesting(false);
    }
  };

  const fetchModels = async () => {
    if (!canFetch) {
      setError("先填 Base URL");
      return;
    }
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const result = await modelsApi.fetch({
        baseUrl: form.baseUrl.trim(),
        ...(apiKey ? { apiKey } : {}),
        apiFormat: form.apiFormat,
        headers,
      });
      if (!result.supported && result.models.length === 0) {
        setError(result.reason ?? "上游没有返回模型列表");
        // 不能列出时给一条手动输入的路：很多中转/自建网关就是没有 /models。
        setOptions([]);
        setPicking(true);
        return;
      }
      setOptions(result.models.map((row) => ({ id: row.id })));
      setNotice(`拉到 ${result.models.length} 个模型`);
      setPicking(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const confirmPick = (ids: string[]) => {
    setForm((prev) => {
      const existing = new Map(prev.models.map((m) => [m.id, m]));
      const models: ProviderModel[] = ids.map((id) => existing.get(id) ?? { id });
      return { ...prev, models };
    });
    setPicking(false);
  };

  const save = async (): Promise<void> => {
    if (!form.name.trim()) {
      setError("给这家供应商起个名字");
      return;
    }
    if (!form.baseUrl.trim()) {
      setError("填 Base URL");
      return;
    }
    if (form.models.length === 0) {
      setError("至少添加一个模型");
      return;
    }
    const saved: ProviderConfig = {
      ...form,
      name: form.name.trim(),
      baseUrl: form.baseUrl.trim().replace(/\/+$/, ""),
      hasKey: form.hasKey || apiKey.length > 0,
    };
    const existing = settings.draft?.providers ?? [];
    const index = existing.findIndex((x) => x.id === saved.id);
    const providers = index >= 0 ? existing.map((x) => (x.id === saved.id ? saved : x)) : [...existing, saved];
    const first = saved.models[0]!.id;
    const isFirstProvider = providers.length === 1;
    const activeId = settings.draft?.activeProviderId;

    if (apiKey) settings.setApiKey(apiKey);
    // 一次性合并 + 保存：请求头是全局设置（描述"这台设备发出的所有请求"），
    // 新建第一家时顺手把第一个模型设为当前，省掉"配好了却还是未配置"的困惑。
    const ok = await settings.saveNow({
      providers,
      headers,
      ...(isFirstProvider || !activeId ? { activeProviderId: saved.id, model: first } : {}),
      ...(isFirstProvider || !activeId ? { baseUrl: saved.baseUrl, apiFormat: saved.apiFormat } : {}),
    });
    if (ok) onDone();
  };

  const firstModel = useMemo(() => form.models[0]?.id ?? "", [form.models]);

  return (
    <div className="settings-page provider-form">
      <section className="settings-section">
        <h2 className="settings-title">
          <Icon name="plug" size={14} />
          连接
        </h2>

        <label className="settings-field">
          <span className="settings-label">名称</span>
          <input
            className="settings-input"
            value={form.name}
            placeholder="例如：OpenCode 中转"
            onChange={(event) => patch({ name: event.target.value })}
          />
        </label>

        <label className="settings-field">
          <span className="settings-label">Base URL</span>
          <input
            className="settings-input"
            value={form.baseUrl}
            placeholder="https://api.example.com/v1"
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => patch({ baseUrl: event.target.value })}
          />
        </label>

        <label className="settings-field">
          <span className="settings-label">API Key</span>
          <input
            className="settings-input"
            value={apiKey}
            placeholder={form.hasKey ? "已保存，留空则不修改" : "sk-…"}
            type="password"
            autoCapitalize="off"
            autoCorrect="off"
            onChange={(event) => setApiKey(event.target.value)}
          />
        </label>

        <div className="settings-field">
          <span className="settings-label">协议</span>
          <Segmented
            ariaLabel="协议"
            value={form.apiFormat}
            options={[
              { value: "auto", label: "自动" },
              { value: "openai", label: "OpenAI" },
              { value: "anthropic", label: "Anthropic" },
            ]}
            onChange={(value) => patch({ apiFormat: value })}
          />
        </div>

        <label className="settings-field">
          <span className="settings-label">自定义请求头</span>
          <textarea
            className="settings-input provider-headers"
            value={headers}
            rows={3}
            placeholder={"x-opencode-session: xxx\nHTTP-Referer: https://example.com"}
            onChange={(event) => setHeaders(event.target.value)}
          />
          <span className="settings-hint">每行一条 Name: Value，会覆盖同名默认头。</span>
        </label>
      </section>

      <section className="settings-section">
        <h2 className="settings-title">
          <Icon name="layers" size={14} />
          模型
        </h2>

        <div className="provider-fetch">
          <button
            type="button"
            className="settings-btn settings-btn-primary"
            onClick={() => void fetchModels()}
            disabled={loading || !canFetch}
          >
            {loading ? "正在拉取…" : "获取模型列表"}
          </button>
          {form.models.length > 0 ? (
            <span className="provider-fetch-count">{form.models.length} 个</span>
          ) : null}
        </div>

        {/* 测试连接：用**同一条**草稿配置（含自定义请求头）打一次最小请求。
            没有它，用户只能"保存 → 回列表 → 发一句话 → 看 400"。 */}
        <button
          type="button"
          className="settings-btn settings-btn-ghost provider-test"
          onClick={() => void testConnection()}
          disabled={testing || !canFetch || form.models.length === 0}
        >
          {testing ? "正在测试…" : "测试连接"}
        </button>
        {testResult ? (
          <div className={testResult.ok ? "settings-notice" : "settings-err"}>
            {testResult.ok ? `连接正常（${testResult.latencyMs ?? 0}ms）` : `连接失败：${testResult.error ?? "未知错误"}`}
          </div>
        ) : null}

        {form.models.length > 0 ? (
          <ul className="provider-models">
            {form.models.map((model) => {
              const open = editingModel === model.id;
              const isCurrent = settings.draft?.activeProviderId === form.id && settings.draft?.model === model.id;
              return (
                <li key={model.id} className="provider-model">
                  <div className="provider-model-line">
                    <button
                      type="button"
                      className="provider-model-row"
                      onClick={() => setEditingModel(open ? null : model.id)}
                      aria-expanded={open}
                    >
                      <span className="provider-model-name">{model.id}</span>
                      {isCurrent ? <span className="provider-model-tag">当前</span> : null}
                    </button>
                    {isCurrent ? null : (
                      <button
                        type="button"
                        className="provider-model-use"
                        onClick={() => {
                          // 选为当前 = 改 activeProviderId + model，并立即落盘：
                          // 这是"我要用它"，不是草稿的一部分，不该等保存按钮。
                          settings.upsertProvider({ ...form, models: form.models });
                          void settings.saveNow({ activeProviderId: form.id, model: model.id, baseUrl: form.baseUrl, apiFormat: form.apiFormat });
                        }}
                      >
                        设为当前
                      </button>
                    )}
                  </div>
                  {open ? (
                    <div className="provider-model-body">
                      <div className="settings-label settings-label-inline">上下文 / 最大输出</div>
                      <div className="provider-model-nums">
                        <input
                          className="settings-input"
                          inputMode="numeric"
                          placeholder="上下文"
                          value={String(model.contextWindow ?? "")}
                          onChange={(event) =>
                            patch({
                              models: form.models.map((m) =>
                                m.id === model.id
                                  ? { ...m, contextWindow: event.target.value ? Number(event.target.value.replace(/[^0-9]/g, "")) : null }
                                  : m,
                              ),
                            })
                          }
                        />
                        <input
                          className="settings-input"
                          inputMode="numeric"
                          placeholder="最大输出"
                          value={String(model.maxOutputTokens ?? "")}
                          onChange={(event) =>
                            patch({
                              models: form.models.map((m) =>
                                m.id === model.id
                                  ? { ...m, maxOutputTokens: event.target.value ? Number(event.target.value.replace(/[^0-9]/g, "")) : null }
                                  : m,
                              ),
                            })
                          }
                        />
                      </div>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={model.vision === true}
                        className={"settings-switch" + (model.vision ? " settings-switch-on" : "")}
                        onClick={() =>
                          patch({
                            models: form.models.map((m) => (m.id === model.id ? { ...m, vision: !m.vision } : m)),
                          })
                        }
                      >
                        <span className="settings-switch-track"><span className="settings-switch-knob" /></span>
                        <span>支持图片</span>
                      </button>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={model.thinking === true}
                        className={"settings-switch" + (model.thinking ? " settings-switch-on" : "")}
                        onClick={() =>
                          patch({
                            models: form.models.map((m) => (m.id === model.id ? { ...m, thinking: !m.thinking } : m)),
                          })
                        }
                      >
                        <span className="settings-switch-track"><span className="settings-switch-knob" /></span>
                        <span>支持思考</span>
                      </button>

                      {model.thinking ? (
                        <>
                          <div className="settings-hint">支持哪些档位（可多选）</div>
                          <div className="model-effort-grid">
                            {EFFORTS.map((item) => {
                              const list = model.thinkingEfforts ?? [];
                              const on = list.includes(item);
                              return (
                                <button
                                  key={item}
                                  type="button"
                                  aria-pressed={on}
                                  className={"model-effort-chip" + (on ? " is-on" : "")}
                                  onClick={() =>
                                    patch({
                                      models: form.models.map((m) =>
                                        m.id === model.id
                                          ? {
                                              ...m,
                                              thinkingEfforts: on
                                                ? list.filter((x) => x !== item)
                                                : [...list, item],
                                            }
                                          : m,
                                      ),
                                    })
                                  }
                                >
                                  <span className={"model-effort-box" + (on ? " is-on" : "")}>
                                    {on ? <Icon name="check" size={12} /> : null}
                                  </span>
                                  {item}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="settings-muted">还没有模型：点上方「获取模型列表」挑选。</div>
        )}
      </section>

      {error ? <div className="settings-err" onClick={() => setError(null)}>{error}</div> : null}
      {notice && !error ? <div className="settings-notice">{notice}</div> : null}

      <button type="button" className="settings-btn settings-btn-primary settings-save-wide" onClick={() => void save()}>
        保存
      </button>

      {picking ? (
        <ModelPickerDialog
          options={options}
          initialSelected={form.models.map((m) => m.id)}
          onCancel={() => setPicking(false)}
          onConfirm={confirmPick}
        />
      ) : null}
    </div>
  );
}
