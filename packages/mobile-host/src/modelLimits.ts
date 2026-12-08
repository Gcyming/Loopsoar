/**
 * 当前模型的窗口/输出上限（请求参数的唯一来源）。
 *
 * 为什么单独成文件：这两个值决定"压缩什么时候触发"和"max_tokens 传不传"，
 * 是对话质量的关键参数；放在 server.ts 里它们只是两个内部函数，难被单独测试。
 * 这里做成纯函数（输入是设置快照），可以直接用假设置断言行为。
 */
import { inferModelCapabilities } from "loopsoar-core/modelCapabilities";
import type { ProviderConfig } from "./settings.js";

export interface LimitsSettings {
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  llm: {
    model: string;
    baseUrl?: string;
    activeProviderId?: string;
    providers?: ProviderConfig[];
  };
}

/** 当前供应商里被选中的那条模型（没有供应商时 undefined）。 */
function activeModel(current: LimitsSettings) {
  return (current.llm.providers ?? [])
    .find((provider) => provider.id === current.llm.activeProviderId)
    ?.models.find((model) => model.id === current.llm.model);
}

/**
 * 上下文窗口：设置 > 供应商声明 > 名字推断 > 32k。
 *
 * 声明优先于推断：拉模型列表时已经从上游带回了窗口，
 * 用它才不会把 4M 上下文的模型按 128k 压缩（白丢压缩机会、还多花 token）。
 */
export function resolveContextWindow(current: LimitsSettings): number {
  if (current.contextWindow) return current.contextWindow;
  const declared = activeModel(current)?.contextWindow;
  if (typeof declared === "number" && declared > 0) return declared;
  return inferModelCapabilities(current.llm.model, { baseUrl: current.llm.baseUrl }).contextWindow ?? 32_000;
}

/**
 * 请求 max_tokens：只认**显式**声明，推断值不用。
 *
 * 与 PC 一致（shell/index.ts 的 getMaxOutputTokens 只读 active spec）：
 * 显式值超过上游真实允许值会 400；低于真实值反而**制造**截断——
 * 模型写到一半被 max_tokens 掐断，用户看到"思考到一半突然不输出了"。
 * 未知就不传，长度上限交给 finish_reason=length 的同轮续写兜底。
 */
export function resolveMaxOutput(current: LimitsSettings): number | undefined {
  if (current.maxOutputTokens) return current.maxOutputTokens;
  const declared = activeModel(current)?.maxOutputTokens;
  return typeof declared === "number" && declared > 0 ? declared : undefined;
}
