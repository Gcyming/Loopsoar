/**
 * 移动端宿主的真模型装配（fail-fast，绝不静默降级）。
 *
 * 与 scripts/kernel-headless-llm.ts 同一套三件套（LOOPSOAR_LIVE_BASE_URL/MODEL/API_KEY）：
 *   · 缺配置 → 返回可读 error（含启用方式），CLI 退出码 2，不悄悄退回 mock；
 *   · 本机端点（127.0.0.1/localhost/[::1]）免密钥，便于本地假上游联调；
 *   · baseUrl 含 anthropic/claude → Anthropic 客户端，否则 OpenAI 兼容客户端。
 */
import { formatLiveEvalPlan, resolveLiveEvalConfig } from "loopsoar-core/engine";
import { createAnthropicClient, createOpenAiClient, type LlmClient } from "loopsoar-core/llm";
import { DEFAULT_RETRY_LIMIT } from "./settings.js";

export type LlmFromEnv = { llm: LlmClient } | { error: string };

export function buildLlmFromEnv(env: Record<string, string | undefined>): LlmFromEnv {
  const live = resolveLiveEvalConfig(env);
  if (!live.configured) {
    return { error: "移动端宿主缺少真模型配置，拒绝启动（不静默降级）。" + "\n" + formatLiveEvalPlan(live) };
  }
  const llm =
    live.format === "anthropic"
      ? createAnthropicClient({
          baseUrl: live.baseUrl,
          model: live.model,
          // AnthropicClientOptions.apiKey 是必填 string；本机假上游可无 key（resolveLiveEvalConfig 已判定 local）
          apiKey: live.apiKey ?? "",
        })
      : createOpenAiClient({
          baseUrl: live.baseUrl,
          model: live.model,
          ...(live.apiKey ? { apiKey: live.apiKey } : {}),
          maxRetries: DEFAULT_RETRY_LIMIT,
          idleTimeoutMs: 180_000,
          firstByteTimeoutMs: 90_000,
        });
  return { llm };
}
