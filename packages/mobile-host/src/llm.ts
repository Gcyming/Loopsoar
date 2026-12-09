/**
 * 真模型解析：复用 core 的 liveEval 三件套，不在宿主里重新发明环境变量。
 *
 * 为什么必须 fail-fast：移动端最终要连真模型；配置缺失却静默启动，
 * 用户看到的是"会话一直转圈"，而不是"缺 LOOPSOAR_LIVE_BASE_URL"。
 */
import { formatLiveEvalPlan, resolveLiveEvalConfig, type LiveEvalConfig } from "loopsoar-core/engine";
import { createAnthropicClient, createOpenAiClient, type LlmClient } from "loopsoar-core/llm";
import type { MobileLlmInfo } from "./protocol.js";
import { DEFAULT_RETRY_LIMIT } from "./settings.js";

export interface MobileLlmOptions {
  /** 直接注入客户端（测试用：MockLlmClient）。 */
  client?: LlmClient;
  /** 覆盖环境变量（测试用）。 */
  env?: Record<string, string | undefined>;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  format?: "openai" | "anthropic" | "auto";
}

export interface ResolvedMobileLlm {
  ok: boolean;
  client?: LlmClient;
  info: MobileLlmInfo;
  /** ok=false 时可直接打印/回给前端的可执行说明。 */
  error?: string;
  config?: LiveEvalConfig;
}

/** 真模型信息（health/日志用；不含密钥）。 */
export function mobileLlmInfo(mode: MobileLlmInfo["mode"], config?: LiveEvalConfig): MobileLlmInfo {
  if (mode === "mock") return { mode, configured: true };
  return {
    mode,
    ...(config?.model ? { model: config.model } : {}),
    ...(config?.baseUrl ? { baseUrl: config.baseUrl } : {}),
    configured: config?.configured ?? false,
  };
}

/**
 * 解析宿主使用的 LLM。优先级：显式注入 client（测试）> 环境变量（LOOPSOAR_LIVE_*）> 失败。
 * 绝不隐式读用户设置文件——宿主是独立进程，读不到 Electron 的配置。
 */
export function resolveMobileLlm(opts: MobileLlmOptions = {}): ResolvedMobileLlm {
  if (opts.client) {
    return { ok: true, client: opts.client, info: { mode: "mock", configured: true } };
  }
  const config = resolveLiveEvalConfig(opts.env ?? process.env, {
    ...(opts.baseUrl !== undefined ? { baseUrl: opts.baseUrl } : {}),
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(opts.apiKey !== undefined ? { apiKey: opts.apiKey } : {}),
    ...(opts.format !== undefined ? { format: opts.format } : {}),
  });
  if (!config.configured) {
    return { ok: false, info: mobileLlmInfo(config.format, config), error: formatLiveEvalPlan(config), config };
  }
  if (config.format === "anthropic" && !config.apiKey) {
    return {
      ok: false,
      info: mobileLlmInfo("anthropic", config),
      error: "Anthropic 端点必须配置 LOOPSOAR_LIVE_API_KEY（本机假上游请用 openai 兼容格式）。",
      config,
    };
  }
  const client =
    config.format === "anthropic"
      ? createAnthropicClient({
          baseUrl: config.baseUrl,
          apiKey: config.apiKey ?? "",
          model: config.model,
          // 重试是手机网络的基本需求（瞬时断流是常态），不再硬关（见 settings.resolveRetryLimit）。
          maxRetries: DEFAULT_RETRY_LIMIT,
          // 手机网络：空闲判死放宽到 180s（见 settings.ts MOBILE_LLM_TIMEOUTS）。
          idleTimeoutMs: 180_000,
        })
      : createOpenAiClient({
          baseUrl: config.baseUrl,
          ...(config.apiKey ? { apiKey: config.apiKey } : {}),
          model: config.model,
          maxRetries: DEFAULT_RETRY_LIMIT,
          idleTimeoutMs: 180_000,
          firstByteTimeoutMs: 90_000,
        });
  return { ok: true, client, info: mobileLlmInfo(config.format, config), config };
}

/** 启动日志一行：绝不打印 apiKey。 */
export function describeMobileLlm(info: MobileLlmInfo): string {
  if (info.mode === "mock") return "LLM mode=mock（测试注入）";
  const parts = ["LLM mode=" + info.mode];
  if (info.model) parts.push("model=" + info.model);
  if (info.baseUrl) parts.push("baseUrl=" + info.baseUrl);
  return parts.join(" ");
}
