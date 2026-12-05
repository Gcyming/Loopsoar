/**
 * 真实模型评测的公共件（供 scripts/kernel-live-eval.ts 与单测共用）。
 *
 * 为什么单独成模块：真模型评测的**失败模式**和离线评测完全不同——
 *   · 没配密钥/端点（不该算"通过"，也不该算"失败"，必须显式 reported as skipped）；
 *   · 模型不按预期调工具（要能看到"是它没调"还是"内核没记"）；
 *   · 上游抖动（超时要独立于断言）。
 * 这些判断必须可单测，所以不写在脚本里。
 */
import type { KernelEvent } from "./events.js";

/** 真模型评测的端点配置（全部来自环境变量/显式参数，绝不隐式读用户设置文件）。 */
export interface LiveEvalConfig {
  configured: boolean;
  /** 未配置时的可执行原因（含具体环境变量名）。 */
  reason: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  format: "openai" | "anthropic";
  /** 单场景超时（默认 180s：真模型的工具轮动辄几十秒）。 */
  timeoutMs: number;
  /** 端点看起来像本机（跳过密钥要求，便于本地假上游联调）。 */
  local: boolean;
}

export interface LiveEvalOverrides {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  format?: "openai" | "anthropic" | "auto";
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 180_000;

/** 从环境变量解析配置（纯函数：同一个 env 永远得到同一结论，便于单测与 --dry-run）。 */
export function resolveLiveEvalConfig(
  env: Record<string, string | undefined>,
  overrides: LiveEvalOverrides = {},
): LiveEvalConfig {
  const baseUrl = (overrides.baseUrl ?? env.LOOPSOAR_LIVE_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const model = (overrides.model ?? env.LOOPSOAR_LIVE_MODEL ?? "").trim();
  const apiKey = (overrides.apiKey ?? env.LOOPSOAR_LIVE_API_KEY ?? "").trim() || undefined;
  const timeoutMs =
    Number.isFinite(overrides.timeoutMs) && (overrides.timeoutMs ?? 0) > 0 ? overrides.timeoutMs! : DEFAULT_TIMEOUT_MS;
  const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(baseUrl);
  const format =
    overrides.format === "openai" || overrides.format === "anthropic"
      ? overrides.format
      : /anthropic|claude/i.test(baseUrl)
        ? "anthropic"
        : "openai";

  if (!baseUrl) {
    return {
      configured: false,
      reason:
        "未配置端点：设 LOOPSOAR_LIVE_BASE_URL（OpenAI 兼容，例如 https://api.deepseek.com/v1）" +
        " 或传 --base-url=…",
      baseUrl,
      model,
      ...(apiKey ? { apiKey } : {}),
      format,
      timeoutMs,
      local,
    };
  }
  if (!/^https?:\/\//i.test(baseUrl)) {
    return {
      configured: false,
      reason: `端点必须是 http(s) 绝对地址，当前是「${baseUrl}」`,
      baseUrl,
      model,
      ...(apiKey ? { apiKey } : {}),
      format,
      timeoutMs,
      local,
    };
  }
  if (!model) {
    return {
      configured: false,
      reason: "未配置模型：设 LOOPSOAR_LIVE_MODEL（例如 deepseek-chat）或传 --model=…",
      baseUrl,
      model,
      ...(apiKey ? { apiKey } : {}),
      format,
      timeoutMs,
      local,
    };
  }
  // 本机端点不要求密钥（自建 vLLM/假上游），远端端点没有密钥时明确拒绝而不是等 401。
  if (!apiKey && !local) {
    return {
      configured: false,
      reason: "缺少密钥：设 LOOPSOAR_LIVE_API_KEY 或传 --api-key=…（本机端点可省略）",
      baseUrl,
      model,
      format,
      timeoutMs,
      local,
    };
  }
  return {
    configured: true,
    reason: "",
    baseUrl,
    model,
    ...(apiKey ? { apiKey } : {}),
    format,
    timeoutMs,
    local,
  };
}

/** 未配置时打印的「怎么打开」说明（含可直接复制的命令），避免出现静默通过。 */
export function formatLiveEvalPlan(config: LiveEvalConfig): string {
  const lines = [
    "真实模型评测：未运行（配置不完整）",
    `原因：${config.reason}`,
    "启用方式（任一）：",
    "  1) 环境变量：LOOPSOAR_LIVE_BASE_URL / LOOPSOAR_LIVE_MODEL / LOOPSOAR_LIVE_API_KEY",
    "  2) 命令行：  --base-url=… --model=… --api-key=…",
    "  3) 本机假上游：node node_modules/tsx/dist/cli.mjs scripts/fake-openai.ts 然后 --base-url=http://127.0.0.1:PORT --model=fake",
    "本脚本的存在意义：把「内核能在真模型下跑完整轮次」变成可重复的 CI 判据；未配置时明确 skip（退出码 0），",
    "需要强制时加 --require（未配置则退出码 2），避免 CI 把 skip 当成通过。",
  ];
  return lines.join("\n");
}

/** 日志完整性统计：真模型跑完后最容易被忽略的是「事件少了/断号」。 */
export interface LiveLogIntegrity {
  events: number;
  firstSeq: number;
  lastSeq: number;
  /** 断号区间（[缺的第一个, 缺的最后一个]）。 */
  gaps: Array<[number, number]>;
  turns: number;
  toolCalls: number;
  toolResults: number;
  /** 有调用但从未收到结果的工具 id（崩溃/中止的痕迹）。 */
  danglingToolCalls: string[];
  status: string;
  finalTextChars: number;
}

export function analyzeLiveLog(events: readonly KernelEvent[], sessionId?: string): LiveLogIntegrity {
  const scoped = sessionId ? events.filter((event) => event.sessionId === sessionId) : [...events];
  const sorted = scoped.slice().sort((a, b) => a.seq - b.seq);
  const gaps: Array<[number, number]> = [];
  let prev: number | null = null;
  const called = new Set<string>();
  const finished = new Set<string>();
  let turns = 0;
  let status = "idle";
  let finalTextChars = 0;

  for (const event of sorted) {
    if (prev !== null && event.seq > prev + 1) gaps.push([prev + 1, event.seq - 1]);
    prev = event.seq;
    if (event.type === "turn/start") turns += 1;
    if (event.type === "tool/call") {
      const id = (event.data as { toolCallId?: unknown } | undefined)?.toolCallId;
      if (typeof id === "string") called.add(id);
    }
    if (event.type === "tool/result") {
      const id = (event.data as { toolCallId?: unknown } | undefined)?.toolCallId;
      if (typeof id === "string") finished.add(id);
    }
    if (event.type === "turn/end") {
      const data = event.data as { status?: unknown; finalText?: unknown } | undefined;
      status = typeof data?.status === "string" ? data.status : status;
      finalTextChars = typeof data?.finalText === "string" ? data.finalText.length : finalTextChars;
    }
  }

  return {
    events: sorted.length,
    firstSeq: sorted[0]?.seq ?? 0,
    lastSeq: sorted[sorted.length - 1]?.seq ?? 0,
    gaps,
    turns,
    toolCalls: called.size,
    toolResults: finished.size,
    danglingToolCalls: [...called].filter((id) => !finished.has(id)),
    status,
    finalTextChars,
  };
}
