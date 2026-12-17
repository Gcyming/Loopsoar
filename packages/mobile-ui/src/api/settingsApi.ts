/**
 * 设置 / 健康：GET-PUT /api/settings、POST /api/settings/test、GET /api/health。
 *
 * 宿主没实现 v2 路由时（老版本）这里会抛 HTTP 错误，页面据此显示"接口暂不可用"，
 * 表单仍可编辑但保存/测试会给出可读失败，不白屏。
 */
import type { HostHttp } from "./http.js";
import { asBoolean, asNumber, asRecord, asString } from "./frames.js";
import type {
  HealthInfo,
  PermissionDecision,
  PermissionSettings,
  ModelProfile,
  ProviderConfig,
  ProviderModel,
  PublicSettings,
  SettingsPatch,
  SettingsTestPayload,
  SettingsTestResult,
} from "./types.js";

export interface SettingsApi {
  get(): Promise<PublicSettings>;
  save(patch: SettingsPatch): Promise<PublicSettings>;
  test(payload: SettingsTestPayload): Promise<SettingsTestResult>;
  health(): Promise<HealthInfo>;
}

const MODES = ["demo", "openai", "anthropic"] as const;
const FORMATS = ["auto", "openai", "anthropic"] as const;

function asMode(value: unknown): PublicSettings["llm"]["mode"] {
  return value === "openai" || value === "anthropic" || value === "demo" ? value : "demo";
}

function asFormat(value: unknown): PublicSettings["llm"]["apiFormat"] {
  return value === "openai" || value === "anthropic" ? value : "auto";
}

function asDecision(value: unknown, fallback: PermissionDecision): PermissionDecision {
  return value === "allow" || value === "confirm" || value === "deny" ? value : fallback;
}

function asNullableNumber(value: unknown): number | null {
  const num = asNumber(value);
  return num === undefined ? null : num;
}

/** 宽容解析：缺字段给默认值，坏字段回落到默认，保证设置页永远能渲染。 */
export function asPublicSettings(value: unknown): PublicSettings {
  const record = asRecord(value);
  const llm = asRecord(record?.llm);
  const permissions = asRecord(record?.permissions);
  const result: PublicSettings = {
    llm: {
      mode: asMode(llm?.mode),
      baseUrl: asString(llm?.baseUrl) ?? "",
      model: asString(llm?.model) ?? "",
      apiFormat: asFormat(llm?.apiFormat),
      // providers / headers / modelProfiles 必须原样透传。
      // 上一版这里只挑了四个字段，导致"保存成功但列表永远是空的"——
      // 宿主存进去了，前端解析时又把它们丢了。
      ...(asString(llm?.headers) !== undefined ? { headers: asString(llm?.headers) } : {}),
      ...(asRecord(llm?.modelProfiles) !== undefined
        ? { modelProfiles: asRecord(llm?.modelProfiles) as Record<string, ModelProfile> }
        : {}),
      ...(Array.isArray(llm?.providers) ? { providers: asProviders(llm?.providers) } : {}),
      ...(asString(llm?.activeProviderId) !== undefined
        ? { activeProviderId: asString(llm?.activeProviderId) }
        : {}),
    },
    secretSet: asBoolean(record?.secretSet) ?? false,
    workspaceRoot: asString(record?.workspaceRoot) ?? "",
    permissions: {
      read: asDecision(permissions?.read, "allow"),
      write: asDecision(permissions?.write, "confirm"),
      terminal: asDecision(permissions?.terminal, "confirm"),
      network: asDecision(permissions?.network, "confirm"),
      confirmDangerousAlways: asBoolean(permissions?.confirmDangerousAlways) ?? true,
      ...(permissions?.mode === "full" || permissions?.mode === "auto" || permissions?.mode === "manual" || permissions?.mode === "custom"
        ? { mode: permissions.mode }
        : {}),
    },
    contextWindow: asNullableNumber(record?.contextWindow),
    maxOutputTokens: asNullableNumber(record?.maxOutputTokens),
    compressRatio: asNullableNumber(record?.compressRatio),
    retryLimit: asNullableNumber(record?.retryLimit),
    searchEngine: record?.searchEngine === "duckduckgo" ? "duckduckgo" : "bing",
    soulEnabled: asBoolean(record?.soulEnabled) ?? false,
  };
  return result;
}

/**
 * 供应商解析：逐字段兜底，坏行丢掉而不是整页崩。
 *
 * 为什么不直接用 asRecord：providers 是数组套对象再套数组，
 * 任何一层是脏数据都会让 `.map` 抛错，整块设置页白屏。
 */
function asProviders(value: unknown): ProviderConfig[] {
  if (!Array.isArray(value)) return [];
  const out: ProviderConfig[] = [];
  for (const item of value) {
    const row = asRecord(item);
    const id = asString(row?.id);
    const name = asString(row?.name);
    const baseUrl = asString(row?.baseUrl);
    if (!id || !name || !baseUrl) continue;
    const models: ProviderModel[] = [];
    if (Array.isArray(row?.models)) {
      for (const m of row.models) {
        const rec = asRecord(m);
        const modelId = asString(rec?.id);
        if (!modelId) continue;
        models.push({
          id: modelId,
          ...(asNullableNumber(rec?.contextWindow) !== null ? { contextWindow: asNullableNumber(rec?.contextWindow) } : {}),
          ...(asNullableNumber(rec?.maxOutputTokens) !== null
            ? { maxOutputTokens: asNullableNumber(rec?.maxOutputTokens) }
            : {}),
          ...(asBoolean(rec?.vision) !== undefined ? { vision: asBoolean(rec?.vision) } : {}),
          ...(asBoolean(rec?.thinking) !== undefined ? { thinking: asBoolean(rec?.thinking) } : {}),
          ...(Array.isArray(rec?.thinkingEfforts)
            ? { thinkingEfforts: (rec.thinkingEfforts as unknown[]).filter((x): x is string => typeof x === "string") }
            : {}),
        });
      }
    }
    out.push({
      id,
      name,
      baseUrl,
      apiFormat: asFormat(row?.apiFormat),
      hasKey: asBoolean(row?.hasKey) ?? false,
      rpm: asNullableNumber(row?.rpm),
      models,
    });
  }
  return out;
}

/** 权限三态白名单（与宿主 PermissionDecision 对齐，供关于页/调试复用）。 */
export const PERMISSION_DECISIONS: readonly PermissionDecision[] = ["allow", "confirm", "deny"];
export const PERMISSION_KEYS = ["read", "write", "terminal", "network"] as const;
export const LLM_MODES = MODES;
export const API_FORMATS = FORMATS;

function asTestResult(value: unknown): SettingsTestResult {
  const record = asRecord(value);
  const result: SettingsTestResult = { ok: asBoolean(record?.ok) ?? false };
  const model = asString(record?.model);
  const latencyMs = asNumber(record?.latencyMs);
  const error = asString(record?.error);
  if (model !== undefined) result.model = model;
  if (latencyMs !== undefined) result.latencyMs = latencyMs;
  if (error !== undefined) result.error = error;
  return result;
}

function asHealth(value: unknown): HealthInfo {
  const record = asRecord(value);
  const llm = asRecord(record?.llm);
  const soul = asRecord(record?.soul);
  const health: HealthInfo = {
    ok: asBoolean(record?.ok) ?? false,
    llm: {
      mode: asMode(llm?.mode) === "demo" ? "mock" : asMode(llm?.mode),
      configured: asBoolean(llm?.configured) ?? false,
    },
  };
  const model = asString(llm?.model);
  const baseUrl = asString(llm?.baseUrl);
  if (model !== undefined && model.length > 0) health.llm.model = model;
  if (baseUrl !== undefined && baseUrl.length > 0) health.llm.baseUrl = baseUrl;
  if (soul) {
    health.soul = { enabled: asBoolean(soul.enabled) ?? false };
    const reason = asString(soul.reason);
    if (reason !== undefined) health.soul.reason = reason;
  }
  const service = asString(record?.service);
  const instanceId = asString(record?.instanceId);
  const workspace = asString(record?.workspace);
  const dataDir = asString(record?.dataDir);
  const version = asString(record?.version);
  if (service !== undefined) health.service = service;
  if (instanceId !== undefined) health.instanceId = instanceId;
  if (workspace !== undefined) health.workspace = workspace;
  if (dataDir !== undefined) health.dataDir = dataDir;
  if (version !== undefined) health.version = version;
  const protocol = asNumber(record?.protocol);
  const sessions = asNumber(record?.sessions);
  const tools = asNumber(record?.tools);
  if (protocol !== undefined) health.protocol = protocol;
  if (sessions !== undefined) health.sessions = sessions;
  if (tools !== undefined) health.tools = tools;
  return health;
}

export function createSettingsApi(http: HostHttp): SettingsApi {
  const put = async (path: string, body: unknown): Promise<unknown> => {
    const method = http.putJson;
    if (!method) throw new Error("宿主通道不支持 PUT，请升级宿主");
    return method.call(http, path, body);
  };

  return {
    get: async () => {
      const data = await http.getJson<unknown>("/api/settings");
      return asPublicSettings(asRecord(data)?.settings);
    },

    save: async (patch) => {
      const data = await put("/api/settings", patch);
      const record = asRecord(data);
      return asPublicSettings(record?.settings ?? record);
    },

    test: async (payload) => {
      const data = await http.postJson<unknown>("/api/settings/test", payload);
      return asTestResult(data);
    },

    health: async () => {
      const data = await http.getJson<unknown>("/api/health");
      return asHealth(data);
    },
  };
}

/** 设置项默认值（宿主字段缺失时的空表单）。 */
export function emptySettings(): PublicSettings {
  const permissions: PermissionSettings = {
    read: "allow",
    write: "confirm",
    terminal: "confirm",
    network: "confirm",
    confirmDangerousAlways: true,
    mode: "manual",
  };
  return {
    llm: { mode: "demo", baseUrl: "", model: "", apiFormat: "auto" },
    secretSet: false,
    workspaceRoot: "",
    permissions,
    contextWindow: null,
    maxOutputTokens: null,
    retryLimit: null,
    compressRatio: null,
    searchEngine: "bing",
    soulEnabled: false,
  };
}
