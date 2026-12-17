/**
 * 移动端设置存储（<dataDir>/settings.json，0600）。
 *
 * 为什么宿主自己存一份而不是读桌面配置：APK 是独立进程、独立数据目录，
 * 读不到 Electron 的 userData；「一套设置两端共用」需要网盘/同步，不属于本版。
 *
 * 密钥处理：Node 在 Android 上没有可用的系统密钥库，API Key 只能落盘；
 *   · 文件权限 0600 且位于应用私有目录（/data/data/<pkg>/files/…）；
 *   · 任何响应/日志/横幅都不回显明文，只有 secretSet 布尔位；
 *   · 这是明确的取舍，写在 docs/mobile-api-v2.md 与设置页脚注里，不假装已加密。
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRateLimiter } from "./rateLimit.js";
import { createAnthropicClient, createOpenAiClient, inferApiFormat, type LlmClient } from "loopsoar-core/llm";
import { DEFAULT_PERMISSIONS, mergePermissions, type Permissions } from "loopsoar-core/permissions";
import {
  providerDefaultHeaders,
  renderHeaderTemplates,
} from "./headerTemplates.js";
import type {
  MobileLlmMode,
  PublicSettings,
  SettingsPatch,
  SettingsTestRequest,
  SettingsTestResponse,
} from "./protocol.js";

/**
 * 可用的搜索引擎。
 *
 * 之前只有 bing / duckduckgo，而设置面板（照抄 PC）还给了 google / baidu，
 * 于是用户选 google 或 baidu 会被**静默改写成 bing**——界面显示一个、实际用另一个。
 * 现在 baidu 真正实现（百度 HTML 解析在 core/searchResults），google 从选项里去掉：
 * 在本机 DNS 环境下 google 不可达，摆一个选了就坏掉的选项比没有更糟。
 */
export type SearchEngine = "bing" | "baidu" | "duckduckgo";
export type ApiFormat = "auto" | "openai" | "anthropic";

export interface LlmSettings {
  mode: MobileLlmMode;
  baseUrl: string;
  model: string;
  apiFormat: ApiFormat;
  /**
   * 自定义请求头（"Name: Value" 每行一条）。
   *
   * 为什么要有：带 Agent 性质的客户端几乎一定会被上游要求额外的身份/路由头
   * （OpenCode 要 x-opencode-session、网关要 x-tenant、部分中转要 User-Agent）。
   * 没有这个入口时，用户只能看着 400 无从下手——实测报错原文就是
   * "Request is missing x-opencode-session and cannot be routed efficiently"。
   *
   * 默认值（DEFAULT_HEADERS）永远先合并进来，这里只做增量覆盖：
   * 用户不必为了改一个 UA 把整套头抄一遍。
   */
  headers?: string;
  /** 每个模型单独的能力覆盖（上下文/输出/是否支持图片/思考档位）。 */
  modelProfiles?: Record<string, ModelProfile>;
  /**
   * 用户自己添加的供应商（0.0.5 起的主模型）。
   *
   * 为什么不再有"内置目录 / 演示"：内置清单必然过期，演示模型在真机上毫无意义，
   * 两者混在一起只会让人分不清"哪些是我配的、哪些是程序自带却用不了的"。
   * 现在空就是空，用户加一个才有一个。
   */
  providers?: ProviderConfig[];
  /** 当前选中的供应商 id；缺省表示还没选。 */
  activeProviderId?: string;
}

/** 供应商里的一个模型。 */
export interface ProviderModel {
  id: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  vision?: boolean;
  thinking?: boolean;
  /** 该模型支持的思考档位（多选：不同档位是"支持哪些"，不是"选哪个"）。 */
  thinkingEfforts?: string[];
}

/** 一个用户添加的 API 供应商。 */
export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiFormat: ApiFormat;
  /** 该供应商自己的 Key（与全局 apiKey 分离，切供应商不用重填）。 */
  apiKey: string;
  models: ProviderModel[];
  /**
   * 手动限流（每分钟请求数）。0/缺省 = 不限。
   *
   * 为什么需要手动设：免费层与共享池的模型经常只给一个很小的 RPM（有的只有 3–5），
   * 而客户端并不知道——任务连续发几轮就被 429 打断。用户在设置里填上真实值后，
   * 宿主会在本地排队，宁可慢一点也不中途报错。
   */
  rpm?: number | null;
}

/** 模型能力覆盖：留空表示按名字自动推断。 */
export interface ModelProfile {
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  vision?: boolean;
  thinking?: boolean;
  thinkingEffort?: string | null;
}

/** 供应商 id：时间戳 + 随机，避免同一毫秒重复。 */
export function newProviderId(): string {
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

/** 落盘/读盘共用的供应商归一：丢掉坏行，修剪字符串，补 id。 */
export function normalizeProviders(raw: unknown): ProviderConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: ProviderConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const baseUrl = typeof row.baseUrl === "string" ? row.baseUrl.trim() : "";
    const name = typeof row.name === "string" && row.name.trim() ? row.name.trim() : "";
    if (!baseUrl || !name) continue;
    const models: ProviderModel[] = [];
    if (Array.isArray(row.models)) {
      for (const m of row.models) {
        const rec = typeof m === "string" ? { id: m } : (m as Record<string, unknown> | null);
        const id = rec && typeof rec.id === "string" ? rec.id.trim() : "";
        if (!id) continue;
        models.push({
          id,
          ...(typeof rec?.contextWindow === "number" ? { contextWindow: rec.contextWindow } : {}),
          ...(typeof rec?.maxOutputTokens === "number" ? { maxOutputTokens: rec.maxOutputTokens } : {}),
          ...(typeof rec?.vision === "boolean" ? { vision: rec.vision } : {}),
          ...(typeof rec?.thinking === "boolean" ? { thinking: rec.thinking } : {}),
          ...(Array.isArray(rec?.thinkingEfforts)
            ? { thinkingEfforts: rec.thinkingEfforts.filter((x): x is string => typeof x === "string") }
            : {}),
        });
      }
    }
    // rpm：正整数才算；0 / 缺省 / 非法都归成"不限"（undefined）。
    const rpmRaw = typeof row.rpm === "number" ? row.rpm : Number(row.rpm);
    const rpm = Number.isFinite(rpmRaw) && rpmRaw > 0 ? Math.min(6000, Math.floor(rpmRaw)) : undefined;
    out.push({
      id: typeof row.id === "string" && row.id ? row.id : newProviderId(),
      name,
      baseUrl,
      ...(rpm !== undefined ? { rpm } : {}),
      apiFormat: normalizeFormat(row.apiFormat as ApiFormat | undefined),
      apiKey: typeof row.apiKey === "string" ? row.apiKey : "",
      models,
    });
  }
  return out;
}

export interface StoredSettings {
  version: 1;
  llm: LlmSettings;
  apiKey: string;
  permissions: Permissions;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  compressRatio: number | null;
  searchEngine: SearchEngine;
  soulEnabled: boolean;
  /**
   * 失败重连次数（模型调用层）：上游断流/网络瞬断时，同一轮内最多重试几次。
   *
   * 为什么做成可调：手机网络质量差异极大——地铁里 5 次都不嫌多，家里 Wi-Fi 下 1 次就够。
   * 写死一个值必然两头都不讨好。默认 3（与 core 的缺省一致）。
   */
  retryLimit: number | null;
}

export interface SettingsSeed {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  format?: ApiFormat;
}

/**
 * 默认请求头。
 *
 * 这些不是装饰：多数 OpenAI 兼容网关会检查 UA / Accept，个别还要求
 * `HTTP-Referer` 或 `X-Title` 才放行；缺了它们，症状是"能用 curl 跑通、
 * 应用里 400"，极难自查。放进默认值，用户只在需要时追加。
 */
/**
 * 移动端 LLM 超时策略（与 PC 的差别只有两处，都是网络形态决定的）。
 *
 * · idle 180s（PC 120s）：手机上切基站、进电梯、5G 回落都会让流停顿几十秒；
 *   120s 判死太紧，表现是"思考到一半突然不输出了"——其实是把正常停顿当成了卡死。
 * · firstByte 90s（PC 120s）：首包超时的语义是"根本没连上"，早点告诉用户更有用；
 *   真慢的上游连 90s 都没响应头，等满 120s 也只是白白多等 30 秒。
 * 硬总超时保持不设（PC 同）：它会掐断正常的长输出。
 */
export const MOBILE_LLM_TIMEOUTS = { idleTimeoutMs: 180_000, firstByteTimeoutMs: 90_000 } as const;

/**
 * 失败重连次数的最终取值。
 *
 * 这里曾经硬写 `maxRetries: 0`——移动端"为了不让用户干等"直接关掉了重试。
 * 但手机网络的瞬时故障（terminated / ECONNRESET / 切基站）是**常态**而不是异常，
 * 0 次重试等于把每一次网络抖动都变成"这一轮失败了"。用户看到的正是"做着做着就报错"。
 *
 * 现在默认 3 次（与 core 缺省一致），可在设置里改（0–8）。
 */
export const DEFAULT_RETRY_LIMIT = 3;

export function resolveRetryLimit(stored: number | null | undefined): number {
  if (typeof stored !== "number" || !Number.isFinite(stored)) return DEFAULT_RETRY_LIMIT;
  return Math.min(8, Math.max(0, Math.floor(stored)));
}

export const DEFAULT_HEADERS = [
  "User-Agent: Loopsoar-Mobile/0.0.2",
  "Accept: application/json",
  "X-Title: Loopsoar",
].join("\n");

/** 把 "Name: Value" 多行文本解析成对象；空行与 # 开头的注释跳过。 */
export function parseHeaders(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of (raw ?? "").split("\n")) {
    const text = line.trim();
    if (!text || text.startsWith("#")) continue;
    const at = text.indexOf(":");
    if (at <= 0) continue;
    const name = text.slice(0, at).trim();
    const value = text.slice(at + 1).trim();
    if (name) out[name] = value;
  }
  return out;
}

const DEFAULTS: StoredSettings = {
  version: 1,
  llm: { mode: "demo", baseUrl: "", model: "", apiFormat: "auto", headers: DEFAULT_HEADERS, modelProfiles: {} },
  apiKey: "",
  permissions: { ...DEFAULT_PERMISSIONS },
  contextWindow: null,
  maxOutputTokens: null,
  compressRatio: null,
  searchEngine: "bing",
  soulEnabled: true,
  retryLimit: null,
};

function cloneDefaults(): StoredSettings {
  return {
    ...DEFAULTS,
    llm: { ...DEFAULTS.llm },
    permissions: { ...DEFAULTS.permissions, workspaceRoots: [] },
  };
}

function normalizeMode(raw: unknown): MobileLlmMode {
  return raw === "openai" || raw === "anthropic" || raw === "demo" ? raw : "demo";
}

function normalizeFormat(raw: unknown): ApiFormat {
  return raw === "openai" || raw === "anthropic" ? raw : "auto";
}

/** 重试次数边界：0 允许（完全不重试），上限 8（再多只会让用户干等）。 */
function normalizeRetryLimit(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(8, Math.max(0, Math.floor(n)));
}

function normalizeEngine(raw: unknown): SearchEngine {
  // 只做"未知值回落 bing"，不再把合法的 baidu 改写成 bing。
  // 旧配置里可能存着 google：那是不可达的引擎，明确落到 bing 并在设置页提示用户改。
  if (raw === "duckduckgo") return "duckduckgo";
  if (raw === "baidu") return "baidu";
  return "bing";
}

/** 数字边界收敛：null/undefined = 自动，其余按合理区间夹紧。 */
function normalizePositive(raw: unknown, min: number, max: number): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function normalizeRatio(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n)) return null;
  return Math.min(0.95, Math.max(0.3, Math.round(n * 100) / 100));
}

export class SettingsStore {
  readonly file: string;
  private cache: StoredSettings;
  private cacheKey = "";
  private readonly listeners = new Set<(next: StoredSettings) => void>();

  constructor(
    private readonly dataDir: string,
    seed: SettingsSeed = {},
  ) {
    this.file = path.join(dataDir, "settings.json");
    this.cache = this.load(seed);
  }

  private seedFromEnv(seed: SettingsSeed): StoredSettings {
    const base = cloneDefaults();
    const baseUrl = (seed.baseUrl ?? process.env.LOOPSOAR_LIVE_BASE_URL ?? "").trim();
    const model = (seed.model ?? process.env.LOOPSOAR_LIVE_MODEL ?? "").trim();
    const apiKey = (seed.apiKey ?? process.env.LOOPSOAR_LIVE_API_KEY ?? "").trim();
    const format = seed.format ?? "auto";
    if (baseUrl || model) {
      base.llm = {
        mode: baseUrl.includes("127.0.0.1") || baseUrl.includes("localhost") ? "demo" : "openai",
        baseUrl,
        model,
        apiFormat: format,
      };
      base.apiKey = apiKey;
    }
    return base;
  }

  private load(seed: SettingsSeed): StoredSettings {
    try {
      const stat = fs.statSync(this.file);
      const raw = fs.readFileSync(this.file, "utf8");
      this.cacheKey = stat.size + ":" + stat.mtimeMs;
      const parsed = JSON.parse(raw) as Partial<StoredSettings>;
      return this.validate(parsed, this.seedFromEnv(seed));
    } catch {
      // 首次启动：用环境变量（APK 的启动参数）做种子，但没有就保持空配置，
      // 让用户在设置页里填——宿主不因为「没配模型」而拒绝启动。
      const seeded = this.seedFromEnv(seed);
      this.cacheKey = "";
      return seeded;
    }
  }

  private validate(parsed: Partial<StoredSettings>, fallback: StoredSettings): StoredSettings {
    // 供应商落盘前一律过一遍：手改 settings.json 写坏了不该让应用起不来。
    // 这里不做 zod——结构简单，逐字段兜底比引入校验器更直观。
    const merged: StoredSettings = {
      version: 1,
      llm: {
        mode: normalizeMode(parsed.llm?.mode ?? fallback.llm.mode),
        baseUrl: String(parsed.llm?.baseUrl ?? fallback.llm.baseUrl ?? "").trim(),
        model: String(parsed.llm?.model ?? fallback.llm.model ?? "").trim(),
        apiFormat: normalizeFormat(parsed.llm?.apiFormat ?? fallback.llm.apiFormat),
        headers: typeof parsed.llm?.headers === "string" ? parsed.llm.headers : fallback.llm.headers,
        modelProfiles:
          parsed.llm?.modelProfiles && typeof parsed.llm.modelProfiles === "object"
            ? parsed.llm.modelProfiles
            : fallback.llm.modelProfiles,
        providers: normalizeProviders(parsed.llm?.providers),
        ...(typeof parsed.llm?.activeProviderId === "string"
          ? { activeProviderId: parsed.llm.activeProviderId }
          : {}),
      },
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : fallback.apiKey,
      permissions: fallback.permissions,
      contextWindow: normalizePositive(parsed.contextWindow ?? fallback.contextWindow, 1024, 4_000_000),
      maxOutputTokens: normalizePositive(parsed.maxOutputTokens ?? fallback.maxOutputTokens, 64, 200_000),
      compressRatio: normalizeRatio(parsed.compressRatio ?? fallback.compressRatio),
      retryLimit: normalizeRetryLimit(parsed.retryLimit ?? fallback.retryLimit),
      searchEngine: normalizeEngine(parsed.searchEngine ?? fallback.searchEngine),
      soulEnabled: typeof parsed.soulEnabled === "boolean" ? parsed.soulEnabled : fallback.soulEnabled,
    };
    try {
      merged.permissions = parsed.permissions ? mergePermissions(parsed.permissions) : fallback.permissions;
    } catch {
      merged.permissions = fallback.permissions;
    }
    return merged;
  }

  /** 当前设置（带 mtime 缓存；外部改文件也能被感知）。 */
  read(): StoredSettings {
    try {
      const stat = fs.statSync(this.file);
      const key = stat.size + ":" + stat.mtimeMs;
      if (key !== this.cacheKey) {
        this.cacheKey = key;
        this.cache = this.validate(
          JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<StoredSettings>,
          cloneDefaults(),
        );
      }
    } catch {
      // 文件不存在：返回内存值（首次 patch 时才落盘）
    }
    return this.cache;
  }

  onChange(listener: (next: StoredSettings) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private persist(next: StoredSettings): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    try {
      fs.chmodSync(this.file, 0o600);
    } catch {
      // 某些平台不支持 chmod（如 proot）：文件仍在应用私有目录内
    }
    this.cache = next;
    try {
      const stat = fs.statSync(this.file);
      this.cacheKey = stat.size + ":" + stat.mtimeMs;
    } catch {
      this.cacheKey = "";
    }
  }

  /** 局部更新；返回落盘后的完整设置。 */
  patch(patch: SettingsPatch): StoredSettings {
    const current = this.read();
    const next: StoredSettings = {
      ...current,
      llm: { ...current.llm },
      permissions: { ...current.permissions },
    };
    if (patch.llm) {
      if (patch.llm.mode !== undefined) next.llm.mode = normalizeMode(patch.llm.mode);
      if (patch.llm.baseUrl !== undefined) next.llm.baseUrl = String(patch.llm.baseUrl).trim();
      if (patch.llm.model !== undefined) next.llm.model = String(patch.llm.model).trim();
      if (patch.llm.apiFormat !== undefined) next.llm.apiFormat = normalizeFormat(patch.llm.apiFormat);
      if (patch.llm.headers !== undefined) next.llm.headers = String(patch.llm.headers);
      if (patch.llm.modelProfiles !== undefined) next.llm.modelProfiles = patch.llm.modelProfiles;
      if (patch.llm.providers !== undefined) {
        // 前端拿不到明文 Key（toPublic 只回 hasKey），所以「再保存一次」时传回来的
        // provider 没有 apiKey 字段。这里按 id 继承旧 Key —— 否则改个模型名就会把
        // Key 清空，表现成「配好了却一直 401」。
        const previous = new Map((current.llm.providers ?? []).map((p) => [p.id, p.apiKey]));
        next.llm.providers = normalizeProviders(patch.llm.providers).map((provider) =>
          provider.apiKey.length > 0 ? provider : { ...provider, apiKey: previous.get(provider.id) ?? "" },
        );
      }
      if ("activeProviderId" in patch.llm) {
        if (typeof patch.llm.activeProviderId === "string") next.llm.activeProviderId = patch.llm.activeProviderId;
        else delete next.llm.activeProviderId;
      }
    }
    if (patch.clearApiKey === true) next.apiKey = "";
    else if (typeof patch.apiKey === "string" && patch.apiKey.length > 0) next.apiKey = patch.apiKey.trim();
    if (patch.permissions) {
      // mergePermissions 会做 zod 校验；非法输入直接抛（fail-closed，不写坏文件）
      next.permissions = mergePermissions({ ...next.permissions, ...patch.permissions });
    }
    if (patch.contextWindow !== undefined) next.contextWindow = normalizePositive(patch.contextWindow, 1024, 4_000_000);
    if (patch.maxOutputTokens !== undefined) next.maxOutputTokens = normalizePositive(patch.maxOutputTokens, 64, 200_000);
    if (patch.compressRatio !== undefined) next.compressRatio = normalizeRatio(patch.compressRatio);
    if (patch.retryLimit !== undefined) next.retryLimit = normalizeRetryLimit(patch.retryLimit);
    if (patch.searchEngine !== undefined) next.searchEngine = normalizeEngine(patch.searchEngine);
    if (patch.soulEnabled !== undefined) next.soulEnabled = patch.soulEnabled === true;
    this.persist(next);
    for (const listener of this.listeners) {
      try {
        listener(next);
      } catch {
        // 监听方失败不影响设置写入
      }
    }
    return next;
  }

  /** 对外公开视图（绝不含密钥明文）。 */
  toPublic(workspaceRoot: string): PublicSettings {
    const current = this.read();
    const providers = (current.llm.providers ?? []).map((p) => ({
      id: p.id,
      name: p.name,
      baseUrl: p.baseUrl,
      apiFormat: p.apiFormat,
      hasKey: p.apiKey.length > 0,
      ...(p.rpm !== undefined ? { rpm: p.rpm } : {}),
      models: p.models,
    }));
    return {
      llm: {
        ...current.llm,
        // Key 永不回传：ProviderConfig.apiKey 换成 hasKey 布尔。
        providers,
      },
      secretSet: current.apiKey.length > 0,
      workspaceRoot,
      permissions: {
        read: current.permissions.read,
        write: current.permissions.write,
        terminal: current.permissions.terminal,
        network: current.permissions.network,
        confirmDangerousAlways: current.permissions.confirmDangerousAlways,
        ...(current.permissions.mode ? { mode: current.permissions.mode } : {}),
      },
      contextWindow: current.contextWindow,
      maxOutputTokens: current.maxOutputTokens,
      compressRatio: current.compressRatio,
      retryLimit: current.retryLimit,
      searchEngine: current.searchEngine,
      soulEnabled: current.soulEnabled,
    };
  }

  /** 真实端点是否已配齐（demo 模式由启动参数指向内置假上游，同样走这里）。 */
  isConfigured(): boolean {
    const current = this.read();
    const provider = (current.llm.providers ?? []).find((p) => p.id === current.llm.activeProviderId);
    if (provider) return provider.models.some((m) => m.id === current.llm.model);
    return current.llm.baseUrl.length > 0 && current.llm.model.length > 0;
  }

  /** 按设置构建 LLM 客户端；未配置返回 undefined（由 ChatService 回可读错误）。 */
  /**
   * 实际发出去的请求头（三处共用：对话、测试连接、拉模型列表）。
   *
   * 合并顺序：内置默认头 → 该供应商的已知必需头 → 用户自定义头。
   * 后写覆盖前写，所以用户永远能压掉任何一条。
   * 最后统一过一遍模板渲染：`{{sessionId}}` 这类占位替换成运行时值。
   *
   * 为什么要"供应商必需头"这一层：OpenCode Go 缺 `x-opencode-session` 直接 400，
   * 而用户不可能凭空知道要填这个模板——PC 端早就把它做成默认值了，这里对齐。
   */
  private headersFor(providerName: string, baseUrl: string, sessionId?: string): Record<string, string> {
    const current = this.read();
    const merged = {
      ...parseHeaders(DEFAULT_HEADERS),
      ...providerDefaultHeaders(providerName, baseUrl),
      ...parseHeaders(current.llm.headers),
    };
    return renderHeaderTemplates(merged, {
      ...(sessionId ? { sessionId } : {}),
      provider: providerName,
      model: current.llm.model,
      requestId: randomUUID(),
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * 构建对话客户端。
   *
   * `sessionId` 用来渲染 `{{sessionId}}` 这类模板头——同一台设备上两个会话
   * 不能共用同一个 session 头，否则上游会把它们当成同一个连接而互相顶掉。
   */
  buildClient(sessionId?: string, override?: { providerId?: string; model?: string }): LlmClient | undefined {
    const current = this.read();
    /**
     * 会话级模型覆盖优先于全局设置。
     *
     * 顺序：会话指定的 provider/model → 全局 activeProviderId/model。
     * 只覆盖"用哪个模型"，Key 与 baseUrl 仍然来自供应商配置（那是设备级凭据）。
     */
    const model = override?.model || current.llm.model;
    const activeProviderId = override?.providerId || current.llm.activeProviderId;
    // 优先走"当前供应商"：它的 baseUrl / Key / 协议是权威，
    // llm.baseUrl 只在没有供应商时（老配置）兜底。
    const provider = (current.llm.providers ?? []).find((p) => p.id === activeProviderId);
    /**
     * 本地限流：供应商配了 rpm 就把请求排队，而不是撞 429。
     * 每次都按当前设置现建（用户在设置里改完立刻生效，不需要重启/重连）。
     */
    const wrap = (client: LlmClient, rpm: number | null | undefined): LlmClient => {
      const limiter = createRateLimiter(rpm);
      if (limiter.limit() === 0) return client;
      return {
        invoke: (req) => (async function* () {
          await limiter.acquire(req.signal);
          yield* client.invoke(req);
        })(),
      } as LlmClient;
    };
    if (provider) {
      const headers = this.headersFor(provider.name, provider.baseUrl, sessionId);
      const format = provider.apiFormat === "auto" ? inferApiFormat(provider.baseUrl) : provider.apiFormat;
      const root = provider.baseUrl.replace(/\/+$/, "");
      // 供应商没填 Key 时回落到全局 Key：很多用户只在"设置"里填过一次，
      // 加供应商时不想再抄一遍；填了就以供应商自己的为准。
      const key = provider.apiKey || current.apiKey;
      if (format === "anthropic") {
        const baseUrl = /\/v1$/.test(root) ? root : root + "/v1";
        return wrap(
          createAnthropicClient({
            baseUrl,
            apiKey: key,
            model,
            maxRetries: resolveRetryLimit(current.retryLimit),
            headers,
          }),
          provider.rpm,
        );
      }
      return wrap(
        createOpenAiClient({
          baseUrl: root,
          ...(key ? { apiKey: key } : {}),
          model,
          maxRetries: resolveRetryLimit(current.retryLimit),
          headers,
          // 手机网络与桌面不同：切基站/进电梯/5G 回落都会让流停顿几十秒，
          // 120s 的空闲判死太紧（正常长思考被误杀就是"思考到一半突然不输出"）。
          // 首包仍保持较短：那是"连不上"，早点告诉用户比干等有用。
          ...MOBILE_LLM_TIMEOUTS,
        }),
        provider.rpm,
      );
    }
    if (!current.llm.baseUrl || !current.llm.model) return undefined;
    const format =
      current.llm.apiFormat === "auto" ? inferApiFormat(current.llm.baseUrl) : current.llm.apiFormat;
    // 没有供应商时（老配置）：默认头 + 用户自定义，同样过模板渲染。
    const headers = this.headersFor("", current.llm.baseUrl, sessionId);
    if (format === "anthropic") {
      const root = current.llm.baseUrl.replace(/\/+$/, "");
      const baseUrl = /\/v1$/.test(root) ? root : root + "/v1";
      return wrap(
        createAnthropicClient({
          baseUrl,
          apiKey: current.apiKey,
          model,
          maxRetries: resolveRetryLimit(current.retryLimit),
          headers,
        }),
        null,
      );
    }
    return wrap(
      createOpenAiClient({
        baseUrl: current.llm.baseUrl.replace(/\/+$/, ""),
        ...(current.apiKey ? { apiKey: current.apiKey } : {}),
        model,
        maxRetries: resolveRetryLimit(current.retryLimit),
        headers,
        ...MOBILE_LLM_TIMEOUTS,
      }),
      null,
    );
  }

  /** 供 health 摘要：只给 mode/model/baseUrl。 */
  summary(): { mode: MobileLlmMode; model?: string; baseUrl?: string } {
    const current = this.read();
    return {
      mode: current.llm.mode,
      ...(current.llm.model ? { model: current.llm.model } : {}),
      ...(current.llm.baseUrl ? { baseUrl: current.llm.baseUrl } : {}),
    };
  }
}

/**
 * 拉取上游模型列表（GET {baseUrl}/models）。
 *
 * 为什么需要：内置目录只能覆盖"长期可用"的一小撮；用户接的网关/中转往往有
 * 几十个模型（还有自家微调的私有 id），手打模型名几乎必错。
 * 这一步是"先看到能选什么，再决定选哪个"。
 *
 * 兼容性：OpenAI 兼容端点返回 { data: [{ id, owned_by }] }；
 * Anthropic 没有 /models（旧版），返回 supported=false + 可读原因，而不是报错。
 */
/**
 * 拉某个供应商的模型列表（**不落盘、不改设置**）。
 *
 * 为什么参数化而不是读已保存设置：供应商还在"填写中"阶段，此时 Key 与 Base URL
 * 只存在于表单草稿里。让用户"先保存再拉取"会在失败时留下一份坏配置。
 *
 * 请求头同样吃默认头 + 自定义头：拉列表和真实对话必须走同一套身份，
 * 否则会出现"列表能拉到、对话 400"的诡异局面。
 */
export async function fetchModelsFrom(
  input: { baseUrl: string; apiKey?: string; apiFormat?: ApiFormat; headers?: string },
  timeoutMs = 15_000,
): Promise<{
  supported: boolean;
  /** 原样保留上游的每一项：能力推断要用它（context_length / capabilities.reasoning.effort…）。 */
  models: { id: string; ownedBy?: string; raw?: Record<string, unknown> }[];
  reason?: string;
}> {
  const baseUrl = (input.baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!baseUrl) return { supported: false, models: [], reason: "还没有填 Base URL" };
  const format = !input.apiFormat || input.apiFormat === "auto" ? inferApiFormat(baseUrl) : input.apiFormat;
  if (format === "anthropic") {
    return {
      supported: false,
      models: [],
      reason: "Anthropic 没有模型列表端点；请直接用「手动输入模型名」添加",
    };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // 与真实对话同一套头：默认头 → 供应商必需头 → 用户自定义，最后渲染模板。
    // 少了"供应商必需头"这一层，OpenCode 这类网关连 /models 都会 400。
    const headers: Record<string, string> = renderHeaderTemplates(
      {
        ...parseHeaders(DEFAULT_HEADERS),
        ...providerDefaultHeaders("", baseUrl),
        ...parseHeaders(input.headers),
      },
      { requestId: randomUUID(), timestamp: new Date().toISOString(), model: "" },
    );
    if (input.apiKey) headers.authorization = "Bearer " + input.apiKey;
    const resp = await fetch(baseUrl + "/models", { method: "GET", headers, signal: controller.signal });
    const text = await resp.text();
    if (!resp.ok) {
      return { supported: false, models: [], reason: `HTTP ${resp.status}：${text.slice(0, 200)}` };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { supported: false, models: [], reason: "上游返回的不是 JSON" };
    }
    const rows = Array.isArray((parsed as { data?: unknown[] })?.data)
      ? ((parsed as { data: unknown[] }).data as unknown[])
      : Array.isArray(parsed)
        ? (parsed as unknown[])
        : [];
    const models: { id: string; ownedBy?: string; raw?: Record<string, unknown> }[] = [];
    for (const row of rows) {
      if (typeof row === "string") {
        models.push({ id: row });
        continue;
      }
      const record = row as Record<string, unknown>;
      const id = typeof record?.id === "string" ? record.id : typeof record?.name === "string" ? record.name : "";
      if (!id) continue;
      const ownedBy = typeof record?.owned_by === "string" ? record.owned_by : undefined;
      // raw 原样带出去：上下文 / 输出 / 图片 / 思考档位几乎都在上游元数据里，
      // 丢掉它就只能靠名字猜——"推理强度范围不对"就是这么来的。
      models.push({ id, ...(ownedBy ? { ownedBy } : {}), raw: record });
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    return { supported: true, models };
  } catch (err) {
    const message = err instanceof Error ? (err.name === "AbortError" ? "请求超时" : err.message) : String(err);
    return { supported: false, models: [], reason: message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 「当前会发出去的请求头」预览。
 *
 * 为什么要有它：默认头是隐式的，用户永远不知道自己少了什么、填的东西覆盖了哪一条。
 * 上一版只能靠 400 报错反推——把合并结果摊开给他看，比任何文档都直接。
 *
 * 返回值带 source，界面据此分组：内置默认 / 该供应商必需 / 你自己填的。
 */
export function previewHeaders(input: {
  baseUrl: string;
  providerName?: string;
  headers?: string;
}): { name: string; value: string; source: "default" | "provider" | "custom" }[] {
  const merged = new Map<string, { value: string; source: "default" | "provider" | "custom" }>();
  const put = (rows: Record<string, string>, source: "default" | "provider" | "custom") => {
    for (const [name, value] of Object.entries(rows)) {
      merged.set(name.toLowerCase(), { value, source });
    }
  };
  put(parseHeaders(DEFAULT_HEADERS), "default");
  put(providerDefaultHeaders(input.providerName ?? "", input.baseUrl), "provider");
  put(parseHeaders(input.headers), "custom");
  return [...merged.entries()]
    .map(([name, row]) => ({ name, value: row.value, source: row.source }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function fetchModelList(
  store: SettingsStore,
  timeoutMs = 15_000,
): Promise<{ supported: boolean; models: { id: string; ownedBy?: string }[]; reason?: string }> {
  const current = store.read();
  const baseUrl = current.llm.baseUrl.trim().replace(/\/+$/, "");
  if (!baseUrl) return { supported: false, models: [], reason: "还没有填 Base URL" };
  const format =
    current.llm.apiFormat === "auto" ? inferApiFormat(baseUrl) : current.llm.apiFormat;
  if (format === "anthropic") {
    return { supported: false, models: [], reason: "Anthropic 不提供模型列表端点，请手填模型名" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = { ...parseHeaders(DEFAULT_HEADERS), ...parseHeaders(current.llm.headers) };
    if (current.apiKey) headers.authorization = "Bearer " + current.apiKey;
    const resp = await fetch(baseUrl + "/models", { method: "GET", headers, signal: controller.signal });
    const text = await resp.text();
    if (!resp.ok) {
      return { supported: false, models: [], reason: `HTTP ${resp.status}：${text.slice(0, 200)}` };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { supported: false, models: [], reason: "上游返回的不是 JSON" };
    }
    const rows = Array.isArray((parsed as { data?: unknown[] })?.data)
      ? ((parsed as { data: unknown[] }).data as unknown[])
      : Array.isArray(parsed)
        ? (parsed as unknown[])
        : [];
    const models: { id: string; ownedBy?: string; raw?: Record<string, unknown> }[] = [];
    for (const row of rows) {
      if (typeof row === "string") {
        models.push({ id: row });
        continue;
      }
      const record = row as Record<string, unknown>;
      const id = typeof record?.id === "string" ? record.id : typeof record?.name === "string" ? record.name : "";
      if (!id) continue;
      const ownedBy = typeof record?.owned_by === "string" ? record.owned_by : undefined;
      // raw 原样带出去：上下文 / 输出 / 图片 / 思考档位几乎都在上游元数据里，
      // 丢掉它就只能靠名字猜——"推理强度范围不对"就是这么来的。
      models.push({ id, ...(ownedBy ? { ownedBy } : {}), raw: record });
    }
    models.sort((a, b) => a.id.localeCompare(b.id));
    return { supported: true, models };
  } catch (err) {
    const message = err instanceof Error ? (err.name === "AbortError" ? "请求超时" : err.message) : String(err);
    return { supported: false, models: [], reason: message };
  } finally {
    clearTimeout(timer);
  }
}

/** 测试连接：真实打一次最小请求，返回可读结果（不落盘）。 */
export async function testConnection(
  req: SettingsTestRequest,
  store: SettingsStore,
  timeoutMs = 20_000,
): Promise<SettingsTestResponse> {
  const current = store.read();
  const baseUrl = (req.baseUrl ?? current.llm.baseUrl ?? "").trim().replace(/\/+$/, "");
  const model = (req.model ?? current.llm.model ?? "").trim();
  const apiKey = typeof req.apiKey === "string" && req.apiKey.length > 0 ? req.apiKey.trim() : current.apiKey;
  const format = (req.apiFormat ?? current.llm.apiFormat ?? "auto") === "auto"
    ? inferApiFormat(baseUrl)
    : (req.apiFormat ?? current.llm.apiFormat);
  if (!baseUrl || !model) return { ok: false, error: "请先填写接口地址与模型名" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  try {
    const isAnthropic = format === "anthropic";
    const root = isAnthropic ? (/(^|\/)v1$/.test(baseUrl) ? baseUrl : baseUrl + "/v1") : baseUrl;
    const url = isAnthropic ? root + "/messages" : root + "/chat/completions";
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...renderHeaderTemplates(
        {
          ...parseHeaders(DEFAULT_HEADERS),
          ...providerDefaultHeaders("", baseUrl),
          ...parseHeaders(req.headers ?? current.llm.headers),
        },
        { requestId: randomUUID(), timestamp: new Date().toISOString(), model },
      ),
    };
    if (apiKey) {
      if (isAnthropic) {
        headers["x-api-key"] = apiKey;
        headers["anthropic-version"] = "2023-06-01";
      } else {
        headers.authorization = "Bearer " + apiKey;
      }
    }
    const body = isAnthropic
      ? { model, max_tokens: 16, messages: [{ role: "user", content: "ping" }] }
      : { model, max_tokens: 16, stream: false, messages: [{ role: "user", content: "ping" }] };
    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await resp.text();
    const latencyMs = Date.now() - startedAt;
    if (!resp.ok) {
      return { ok: false, latencyMs, model, error: `HTTP ${resp.status}：${text.slice(0, 300)}` };
    }
    return { ok: true, latencyMs, model };
  } catch (err) {
    const message = err instanceof Error ? (err.name === "AbortError" ? "请求超时" : err.message) : String(err);
    return { ok: false, model, error: message };
  } finally {
    clearTimeout(timer);
  }
}
