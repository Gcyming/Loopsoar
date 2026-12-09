/**
 * 设置表单状态：GET 装载 → 本地草稿编辑 → PUT 保存 / POST 测试。
 *
 * 草稿与线上设置分离：编辑时不打断顶部模型 chip，保存成功后才回写 settings；
 * 数字项用字符串保存，空串表示 null（宿主 = 自动推断）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { emptySettings, type SettingsApi } from "../api/settingsApi.js";
import type {
  LlmSettings,
  PermissionDecision,
  PublicSettings,
  SettingsPatch,
  SettingsTestResult,
  ModelProfile,
  ProviderConfig,
  ProviderModel,
} from "../api/types.js";

export interface SettingsDraft {
  mode: LlmSettings["mode"];
  baseUrl: string;
  model: string;
  apiFormat: LlmSettings["apiFormat"];
  read: PermissionDecision;
  write: PermissionDecision;
  terminal: PermissionDecision;
  network: PermissionDecision;
  confirmDangerousAlways: boolean;
  contextWindow: string;
  maxOutputTokens: string;
  compressRatio: string;
  retryLimit: string;
  searchEngine: "bing" | "baidu" | "duckduckgo";
  soulEnabled: boolean;
  /** 自定义请求头（每行一条）。 */
  headers: string;
  /** 按模型 id 的能力覆盖（旧字段）。 */
  modelProfiles: Record<string, ModelProfile>;
  /** 用户添加的供应商。 */
  providers: ProviderConfig[];
  /** 当前选中的供应商 id。 */
  activeProviderId?: string;
}

function asText(value: number | null): string {
  return value === null ? "" : String(value);
}

export function draftFromSettings(settings: PublicSettings): SettingsDraft {
  return {
    mode: settings.llm.mode,
    baseUrl: settings.llm.baseUrl,
    model: settings.llm.model,
    apiFormat: settings.llm.apiFormat,
    read: settings.permissions.read,
    write: settings.permissions.write,
    terminal: settings.permissions.terminal,
    network: settings.permissions.network,
    confirmDangerousAlways: settings.permissions.confirmDangerousAlways,
    contextWindow: asText(settings.contextWindow),
    maxOutputTokens: asText(settings.maxOutputTokens),
    compressRatio: asText(settings.compressRatio),
    retryLimit: asText(settings.retryLimit),
    searchEngine: settings.searchEngine,
    soulEnabled: settings.soulEnabled,
    headers: settings.llm.headers ?? "",
    modelProfiles: settings.llm.modelProfiles ?? {},
    providers: settings.llm.providers ?? [],
    ...(settings.llm.activeProviderId ? { activeProviderId: settings.llm.activeProviderId } : {}),
  };
}

function asNumberField(value: string): number | null {
  const text = value.trim();
  if (!text) return null;
  const num = Number(text);
  return Number.isFinite(num) ? num : null;
}

/** 草稿 → PUT 增量体；apiKey 空串不写入（宿主约定 "" 表示保持不变）。 */
export function patchFromDraft(draft: SettingsDraft, apiKey: string): SettingsPatch {
  const ratio = asNumberField(draft.compressRatio);
  const retries = asNumberField(draft.retryLimit);
  const patch: SettingsPatch = {
    llm: {
      mode: draft.mode,
      baseUrl: draft.baseUrl.trim(),
      model: draft.model.trim(),
      apiFormat: draft.apiFormat,
      headers: draft.headers,
      modelProfiles: draft.modelProfiles,
      providers: draft.providers,
      ...(draft.activeProviderId ? { activeProviderId: draft.activeProviderId } : {}),
    },
    permissions: {
      read: draft.read,
      write: draft.write,
      terminal: draft.terminal,
      network: draft.network,
      confirmDangerousAlways: draft.confirmDangerousAlways,
    },
    contextWindow: asNumberField(draft.contextWindow),
    maxOutputTokens: asNumberField(draft.maxOutputTokens),
    compressRatio: ratio === null ? null : Math.min(0.95, Math.max(0.5, ratio)),
    // 0 允许（完全不重试），上限 8：再多只会让用户干等，而手机网络抖动通常 1–2 次就恢复。
    retryLimit: retries === null ? null : Math.min(8, Math.max(0, Math.floor(retries))),
    searchEngine: draft.searchEngine,
    soulEnabled: draft.soulEnabled,
  };
  const key = apiKey.trim();
  if (key) patch.apiKey = key;
  return patch;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export interface UseSettingsOptions {
  api: SettingsApi | null;
  enabled: boolean;
  /** 保存成功后通知外部（刷新 health、更新模型 chip）。 */
  onSaved?: (settings: PublicSettings) => void;
}

export interface SettingsHandle {
  settings: PublicSettings | null;
  draft: SettingsDraft | null;
  apiKey: string;
  secretSet: boolean;
  loading: boolean;
  saving: boolean;
  testing: boolean;
  error: string | null;
  notice: string | null;
  testResult: SettingsTestResult | null;
  update: (patch: Partial<SettingsDraft>) => void;
  setApiKey: (value: string) => void;
  reload: () => Promise<void>;
  save: () => Promise<boolean>;
  test: () => Promise<void>;
  clearKey: () => Promise<void>;
  clearNotice: () => void;
  /** 新增或整体替换一家供应商（按 id 匹配）。 */
  upsertProvider: (provider: ProviderConfig) => void;
  /** 删除一家供应商；删的是当前供应商时一起清掉 activeProviderId。 */
  removeProvider: (providerId: string) => void;
  /** 改某家下面的某个模型的能力。 */
  updateProviderModel: (providerId: string, modelId: string, patch: Partial<ProviderModel>) => void;
  /** 选中某家的某个模型（同时把它设为当前供应商）。 */
  selectModel: (providerId: string, modelId: string) => void;
  /**
   * 合并一批草稿字段后立刻保存。
   *
   * 为什么需要它：`update` 是异步的 setState，紧接着调用 `save` 拿到的是**上一帧**的 draft，
   * 于是"刚加的供应商没被保存"——表单看起来提交了，回列表却是空的。
   * 这里从 ref 取最新草稿再合并，绕开闭包捕获旧值的问题。
   */
  saveNow: (patch: Partial<SettingsDraft>, keyOverride?: string) => Promise<boolean>;
  /**
   * 用任意一份草稿参数测连接（不改当前选择的供应商）。
   *
   * 与 `test()` 的区别：`test()` 测的是"当前表单里的 baseUrl/model"，
   * 而供应商编辑页里可能同时在编别家——用 `testWith` 传参最不容易搞错。
   */
  testWith: (payload: {
    baseUrl: string;
    model: string;
    apiFormat: "auto" | "openai" | "anthropic";
    headers?: string;
    apiKey?: string;
  }) => Promise<{ ok: boolean; latencyMs?: number; error?: string }>;
}

export function useSettings(options: UseSettingsOptions): SettingsHandle {
  const { api, enabled } = options;
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [draft, setDraft] = useState<SettingsDraft | null>(null);
  const [apiKey, setApiKeyState] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<SettingsTestResult | null>(null);

  const onSavedRef = useRef(options.onSaved);
  onSavedRef.current = options.onSaved;

  const reload = useCallback(async () => {
    if (!api) return;
    setLoading(true);
    setError(null);
    try {
      const next = await api.get();
      setSettings(next);
      setDraft(draftFromSettings(next));
      setApiKeyState("");
    } catch (err) {
      // 宿主未实现 v2 路由时仍给出默认表单，避免只剩一行错误。
      setDraft((prev) => prev ?? draftFromSettings(emptySettings()));
      setError(`设置读取失败：${message(err)}`);
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    if (!enabled || !api) return;
    void reload();
  }, [enabled, api, reload]);

  /**
   * 草稿的"最新值"镜像。
   *
   * 为什么要镜像：`save` 是 useCallback，依赖里只有 draft —— 同一次事件里先 update 再 save，
   * save 闭包里还是旧 draft。用 ref 存一份，saveNow 就能拿到当前真实值。
   */
  const draftRef = useRef<SettingsDraft | null>(null);
  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);
  /**
   * 输入框里的 Key 的"最新值"镜像。
   *
   * 为什么需要：`setApiKey` 是 setState，同一个事件里紧接着调保存，
   * hook 闭包里的 `apiKey` 还是上一帧的空串——Key 因此从来没被写进配置，
   * 表现就是"Key 填了、保存了、一说话就 401 未提供令牌"。
   */
  const keyRef = useRef("");

  const update = useCallback((patch: Partial<SettingsDraft>) => {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const setApiKey = useCallback((value: string) => {
    keyRef.current = value;
    setApiKeyState(value);
  }, []);

  const upsertProvider = useCallback((provider: ProviderConfig) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const list = prev.providers ?? [];
      const index = list.findIndex((x) => x.id === provider.id);
      const providers = index >= 0 ? list.map((x) => (x.id === provider.id ? provider : x)) : [...list, provider];
      return { ...prev, providers };
    });
  }, []);

  const removeProvider = useCallback((providerId: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const providers = (prev.providers ?? []).filter((x) => x.id !== providerId);
      const next = { ...prev, providers };
      if (prev.activeProviderId === providerId) delete next.activeProviderId;
      return next;
    });
  }, []);

  const updateProviderModel = useCallback((providerId: string, modelId: string, patch: Partial<ProviderModel>) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const providers = (prev.providers ?? []).map((provider) =>
        provider.id !== providerId
          ? provider
          : {
              ...provider,
              models: provider.models.map((model) =>
                model.id === modelId ? { ...model, ...patch } : model,
              ),
            },
      );
      return { ...prev, providers };
    });
  }, []);

  const selectModel = useCallback((providerId: string, modelId: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const provider = (prev.providers ?? []).find((x) => x.id === providerId);
      if (!provider) return prev;
      return {
        ...prev,
        activeProviderId: providerId,
        model: modelId,
        baseUrl: provider.baseUrl,
        apiFormat: provider.apiFormat,
        // 没有独立 Key 时沿用全局 Key，避免"填了 Key 却不生效"。
        ...(provider.hasKey ? {} : {}),
      };
    });
  }, []);

  const save = useCallback(async (): Promise<boolean> => {
    if (!api || !draft) return false;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const next = await api.save(patchFromDraft(draft, apiKey));
      setSettings(next);
      setDraft(draftFromSettings(next));
      setApiKeyState("");
      setNotice("设置已保存");
      onSavedRef.current?.(next);
      return true;
    } catch (err) {
      setError(`保存失败：${message(err)}`);
      return false;
    } finally {
      setSaving(false);
    }
  }, [api, draft, apiKey]);

  const saveNow = useCallback(
    async (patch: Partial<SettingsDraft>, keyOverride?: string): Promise<boolean> => {
      if (!api) return false;
      const base = draftRef.current;
      if (!base) return false;
      const merged: SettingsDraft = { ...base, ...patch };
      draftRef.current = merged;
      setDraft(merged);
      setSaving(true);
      setError(null);
      setNotice(null);
      try {
        // Key 优先用调用方显式传入的（刚敲进输入框、还没进 state 的那个）。
        const next = await api.save(patchFromDraft(merged, keyOverride ?? keyRef.current));
        setSettings(next);
        setDraft(draftFromSettings(next));
        keyRef.current = "";
        setApiKeyState("");
        setNotice("设置已保存");
        onSavedRef.current?.(next);
        return true;
      } catch (err) {
        setError(`保存失败：${message(err)}`);
        return false;
      } finally {
        setSaving(false);
      }
    },
    [api],
  );

  const test = useCallback(async () => {
    if (!api || !draft) return;
    setTesting(true);
    setError(null);
    setTestResult(null);
    try {
      const key = apiKey.trim();
      setTestResult(
        await api.test({
          baseUrl: draft.baseUrl.trim(),
          model: draft.model.trim(),
          apiFormat: draft.apiFormat,
          ...(key ? { apiKey: key } : {}),
        }),
      );
    } catch (err) {
      setTestResult({ ok: false, error: message(err) });
    } finally {
      setTesting(false);
    }
  }, [api, draft, apiKey]);

  const clearKey = useCallback(async () => {
    if (!api) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const next = await api.save({ clearApiKey: true });
      setSettings(next);
      setDraft(draftFromSettings(next));
      setApiKeyState("");
      setNotice("已清除 API Key");
      onSavedRef.current?.(next);
    } catch (err) {
      setError(`清除失败：${message(err)}`);
    } finally {
      setSaving(false);
    }
  }, [api]);

  const clearNotice = useCallback(() => {
    setNotice(null);
    setError(null);
  }, []);

  return {
    settings,
    draft,
    apiKey,
    secretSet: settings?.secretSet ?? false,
    loading,
    saving,
    testing,
    error,
    notice,
    testResult,
    update,
    setApiKey,
    reload,
    save,
    test,
    clearKey,
    clearNotice,
    upsertProvider,
    removeProvider,
    updateProviderModel,
    selectModel,
    saveNow,
    testWith: useCallback(
      async (payload) => {
        if (!api) return { ok: false, error: "设置接口不可用" };
        try {
          return await api.test(payload);
        } catch (err) {
          return { ok: false, error: message(err) };
        }
      },
      [api],
    ),
  };
}
