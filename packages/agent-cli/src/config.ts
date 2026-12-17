/**
 * CLI 的配置发现层：**读桌面端同一份数据目录**，不另建一套配置。
 *
 * 为什么必须同源：智能体档案（agents/*.json）、工作区偏好（preferences.json）、
 * 模型服务（providers.json）、规则（AGENTS.md）、技能（skills/）都只有一份真身；
 * CLI 若自己再存一份，用户在桌面改完发现 CLI 不生效，就会变成第二个「配置到底是哪份」的坑。
 *
 * 密钥纪律：桌面端把 API Key 存在 safeStorage 加密库里，**CLI 绝不尝试解密**（那等于把
 * 加密边界搬到命令行进程）。CLI 只从环境变量读：LOOPSOAR_API_KEY / OPENAI_API_KEY。
 */
import fs from "node:fs";
import path from "node:path";
import { createAnthropicClient, createOpenAiClient, inferApiFormat, type LlmClient } from "loopsoar-core/llm";
import { resolveApiKeyFromEnv, type ProviderConfig } from "loopsoar-core/provider";
import { CLAUDE_COMPAT_FILE_NAME, RULES_FILE_NAME } from "loopsoar-core/rules";

/** 供应商条目（与桌面 providers.json 同构；只取 CLI 需要的字段）。 */
export interface ProviderItem {
  id: string;
  provider: string;
  baseUrl: string;
  model: string;
  apiFormat?: "auto" | "openai" | "anthropic";
  headers?: Record<string, string>;
}

export interface CliConfig {
  dataDir: string;
  configDir: string;
  workspaceRoot: string;
  agentsDir: string;
  /** 当前活跃供应商（可能为空：用户没配）。 */
  provider: ProviderItem | null;
  /** providers.json 是否存在：决定 doctor 里「没配」和「读不到」的说法。 */
  providersFileFound: boolean;
  /** 密钥来源（只报来源，不回传值）。 */
  apiKeySource: "LOOPSOAR_API_KEY" | "OPENAI_API_KEY" | null;
  /** 桌面偏好（preferences.json）；读不到就是空对象。 */
  preferences: Record<string, unknown>;
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/** 数据目录：--data-dir > LOOPSOAR_DATA_DIR > 平台默认（与桌面一致）。 */
export function resolveDataDir(explicit?: string): string {
  const fromFlag = explicit?.trim();
  if (fromFlag) return path.resolve(fromFlag);
  const fromEnv = process.env.LOOPSOAR_DATA_DIR?.trim();
  if (fromEnv) return path.resolve(fromEnv);
  const appData = process.env.APPDATA || process.env.XDG_CONFIG_HOME || process.env.HOME;
  if (!appData) return path.resolve(".loopsoar");
  return path.join(appData, "loopsoar");
}

/** 工作区根：--workspace > LOOPSOAR_WORKSPACE > 智能体档案里的 workspaceRoot > 当前目录。 */
export function resolveWorkspaceRoot(explicit: string | undefined, fromAgent: string | undefined, cwd: string): string {
  const picked = explicit?.trim() || process.env.LOOPSOAR_WORKSPACE?.trim() || fromAgent?.trim() || cwd;
  return path.resolve(picked);
}

/** 读 providers.json（含旧版 provider.json 的兼容读取）。 */
function loadProvider(configDir: string): { item: ProviderItem | null; found: boolean } {
  const file = path.join(configDir, "providers.json");
  const raw = readJson(file) as { activeId?: unknown; items?: unknown } | null;
  if (raw && Array.isArray(raw.items)) {
    const items = raw.items.filter((row): row is ProviderItem => {
      if (!row || typeof row !== "object") return false;
      const value = row as Record<string, unknown>;
      return typeof value.baseUrl === "string" && typeof value.model === "string" && typeof value.provider === "string";
    });
    if (items.length === 0) return { item: null, found: true };
    const activeId = typeof raw.activeId === "string" ? raw.activeId : null;
    const active = items.find((row) => row.id === activeId) ?? items[0] ?? null;
    return { item: active, found: true };
  }
  // 旧版单配置：provider.json（{ provider, baseUrl, model }）
  const legacy = readJson(path.join(configDir, "provider.json")) as Partial<ProviderConfig> | null;
  if (legacy && typeof legacy.baseUrl === "string" && typeof legacy.model === "string" && typeof legacy.provider === "string") {
    return { item: { id: "legacy", provider: legacy.provider, baseUrl: legacy.baseUrl, model: legacy.model }, found: true };
  }
  return { item: null, found: false };
}

export function loadCliConfig(input: { dataDir?: string; workspaceRoot?: string; agentWorkspaceRoot?: string }): CliConfig {
  const dataDir = resolveDataDir(input.dataDir);
  const configDir = path.join(dataDir, "config");
  const preferences = (readJson(path.join(configDir, "preferences.json")) as Record<string, unknown> | null) ?? {};
  const { item: provider, found } = loadProvider(configDir);
  const apiKey = resolveApiKeyFromEnv(process.env);
  const apiKeySource: CliConfig["apiKeySource"] = process.env.LOOPSOAR_API_KEY
    ? "LOOPSOAR_API_KEY"
    : process.env.OPENAI_API_KEY
      ? "OPENAI_API_KEY"
      : null;
  void apiKey;
  return {
    dataDir,
    configDir,
    workspaceRoot: resolveWorkspaceRoot(input.workspaceRoot, input.agentWorkspaceRoot, process.cwd()),
    agentsDir: path.join(dataDir, "agents"),
    provider,
    providersFileFound: found,
    apiKeySource,
    preferences,
  };
}

/**
 * 由配置构建 LLM 客户端。
 * 返回 null 表示「配置不全」——调用方据此给出可行动提示（缺哪一项），而不是抛栈。
 */
export function buildLlm(config: CliConfig): { client: LlmClient | null; reason?: string } {
  if (!config.provider) {
    return {
      client: null,
      reason: config.providersFileFound
        ? "providers.json 里没有可用的模型服务（在桌面「设置 · 供应商」里添加）"
        : "找不到模型服务配置：先在桌面端「设置 · 供应商」里添加一条（CLI 与桌面共用同一份配置）",
    };
  }
  const apiKey = resolveApiKeyFromEnv(process.env);
  if (!apiKey) {
    return { client: null, reason: "缺少 API Key：设置环境变量 LOOPSOAR_API_KEY（或 OPENAI_API_KEY）后重试" };
  }
  const item = config.provider;
  const format = item.apiFormat && item.apiFormat !== "auto" ? item.apiFormat : inferApiFormat(item.baseUrl);
  const headers = item.headers && Object.keys(item.headers).length > 0 ? item.headers : undefined;
  const client =
    format === "anthropic"
      ? createAnthropicClient({
          baseUrl: item.baseUrl.replace(/\/v1$/, ""),
          apiKey,
          model: item.model,
          ...(headers ? { headers } : {}),
        })
      : createOpenAiClient({ baseUrl: item.baseUrl, apiKey, model: item.model, ...(headers ? { headers } : {}) });
  return { client };
}

/** 读工作区规则（AGENTS.md，兼容 CLAUDE.md）；与桌面同一套文件名与上限。 */
export function readWorkspaceRules(root: string): { text: string; file: string | null } {
  for (const name of [RULES_FILE_NAME, CLAUDE_COMPAT_FILE_NAME]) {
    const file = path.join(root, name);
    try {
      if (!fs.existsSync(file)) continue;
      return { text: fs.readFileSync(file, "utf8").slice(0, 32 * 1024), file };
    } catch {
      // 读不到就试下一个候选
    }
  }
  return { text: "", file: null };
}
