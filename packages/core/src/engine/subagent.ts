/**
 * 子代理内核策略（纯逻辑）：谁能被委派、能拿到多少时间与工具、结果怎么回。
 *
 * 现状：这些规则散在壳层 `subagentTools.ts` 的常量与三个 allowlist 构造器里，
 * 只能通过跑真实的子会话验证；而它们恰恰是最需要"一眼看清边界"的安全策略。
 *
 * 四条语义（与 dsh 的 subagent 一致，且都能直接单测）：
 *   ① **深度上限**：根代理 depth=0；子代理 1、孙代理 2；超过上限直接拒绝委派（防递归爆炸）；
 *   ② **工具面只减不增**：子代理的工具集必须是父集合的子集，且 read 模式再砍掉所有副作用工具；
 *   ③ **预算按份继承**：子代理拿到的是**父剩余量的一份**（不是全额），且永不超过父的剩余；
 *   ④ **结果有界**：回灌父上下文的结果必须截断（子代理的输出不能反向撑爆父上下文）。
 *
 * 纯函数 / 纯数据：不 spawn、不 IO，宿主负责真正启动子会话。
 */
import type { ToolPermissionShape } from "./toolBatch-types.js";

/** 子代理运行模式：read=只读调研；write=可写（权限确认仍在父会话界面弹）。 */
export type SubagentMode = "read" | "write";

/** 结果投递方式：parent=回到父模型上下文；caller=只回调用方（不进父上下文）。 */
export type SubagentDelivery = "parent" | "caller";

export interface SubagentPolicy {
  /** 允许的最大深度（默认 2：根 0 → 子 1 → 孙 2）。 */
  maxDepth?: number;
  /** 单个子代理默认超时（ms；read 60s / write 180s 是壳层历史值）。 */
  readTimeoutMs?: number;
  writeTimeoutMs?: number;
  /** 回灌父上下文的结果上限（字符，默认 12000）。 */
  maxResultChars?: number;
  /** 并行委派上限（条数与并发）。 */
  maxParallelTasks?: number;
  maxParallelConcurrency?: number;
}

export interface SubagentRequest {
  /** 调用方深度（根代理 0）。 */
  depth: number;
  mode?: SubagentMode;
  /** 父剩余预算（tokens）；未提供则不限制。 */
  parentRemainingTokens?: number;
}

export interface SubagentDecision {
  allowed: boolean;
  /** 拒绝原因（allowed=false 时必填，直接进工具结果）。 */
  reason?: string;
  /** 子代理实际深度（= 调用方 depth + 1）。 */
  depth: number;
  timeoutMs: number;
  /** 子代理可用工具（由父工具面过滤而来；空数组 = 一个都不能用）。 */
  tools: string[];
  /** 本次允许消耗的 token 上限（未提供父预算时为 undefined）。 */
  tokenBudget?: number;
  /** 结果回灌上限。 */
  maxResultChars: number;
  delivery: SubagentDelivery;
}

/** 永不可被委派的工具：委派原语自身（防递归）、回滚父工作、向用户提问、改平台配置。 */
export const NEVER_DELEGATE_TOOLS: readonly string[] = [
  "delegate_research",
  "delegate_parallel",
  "delegate_tree",
  "delegate_child",
  "delegate_work",
  "subagent_tasks",
  "subagent_read",
  "subagent_resume",
  "checkpoint_restore",
  "ask_user",
  "screen_operate",
  "loopsoar",
];

/** 有副作用的权限位：read 模式下必须全部剔除。 */
const SIDE_EFFECT_FLAGS = ["write", "terminal", "network", "browser"] as const;

/**
 * 从父工具面派生子代理工具面。
 *
 * @param parentTools 父代理当前可见的工具（名字）
 * @param permissionsOf 取某工具声明的权限（未注册返回 undefined → 视为不可委派）
 * @param mode read 模式剔除一切副作用工具；write 模式只剔除 NEVER_DELEGATE_TOOLS
 */
export function deriveSubagentTools(
  parentTools: readonly string[],
  permissionsOf: (name: string) => ToolPermissionShape | undefined,
  mode: SubagentMode = "read",
): string[] {
  const deny = new Set(NEVER_DELEGATE_TOOLS);
  return parentTools.filter((name) => {
    if (deny.has(name)) return false;
    const permissions = permissionsOf(name);
    if (!permissions) return false;
    if (mode === "read") {
      if (permissions.read !== true) return false;
      for (const flag of SIDE_EFFECT_FLAGS) if (permissions[flag]) return false;
    }
    return true;
  });
}

/**
 * 判定一次委派是否允许，并给出子代理的运行参数。
 *
 * 拒绝优先于降级：深度超限直接拒绝（不是"降级为只读"）——因为调用方已经决定了要委派，
 * 悄悄改模式会让它拿到与预期不符的结果却无从得知。
 */
export function decideSubagent(
  request: SubagentRequest,
  parentTools: readonly string[],
  permissionsOf: (name: string) => ToolPermissionShape | undefined,
  policy: SubagentPolicy = {},
): SubagentDecision {
  const maxDepth = Math.max(0, Math.floor(policy.maxDepth ?? 2));
  const mode: SubagentMode = request.mode === "write" ? "write" : "read";
  const depth = Math.max(0, Math.floor(request.depth)) + 1;
  const timeoutMs = mode === "write" ? (policy.writeTimeoutMs ?? 180_000) : (policy.readTimeoutMs ?? 60_000);
  const maxResultChars = Math.max(500, Math.floor(policy.maxResultChars ?? 12_000));
  const tools = deriveSubagentTools(parentTools, permissionsOf, mode);
  const base: SubagentDecision = {
    allowed: true,
    depth,
    timeoutMs,
    tools,
    maxResultChars,
    delivery: "parent",
  };
  if (depth > maxDepth) {
    return {
      ...base,
      allowed: false,
      reason: `委派深度已达上限（当前 ${request.depth}，最多 ${maxDepth} 层）。请自己完成，或让上层拆解任务。`,
      tools: [],
    };
  }
  if (tools.length === 0) {
    return { ...base, allowed: false, reason: "没有可委派的工具（子代理无工具可用，委派没有意义）" };
  }
  if (typeof request.parentRemainingTokens === "number") {
    // 预算按份继承：子代理拿父剩余的一半，且至少留 1（不让子代理拿到 0 后立刻失败）。
    const share = Math.max(1, Math.floor(request.parentRemainingTokens / 2));
    return { ...base, tokenBudget: Math.min(share, Math.max(1, Math.floor(request.parentRemainingTokens))) };
  }
  return base;
}

/** 截断子代理结果（回灌父上下文前调用）。 */
export function clipSubagentResult(text: string, maxResultChars = 12_000): string {
  const value = typeof text === "string" ? text : "";
  const limit = Math.max(1, Math.floor(maxResultChars));
  if (value.length <= limit) return value;
  const head = Math.floor(limit * 0.8);
  const tail = limit - head;
  return `${value.slice(0, head)}\n…（子代理结果过长已截断，共 ${value.length} 字符；完整内容见子任务记录）…\n${value.slice(value.length - tail)}`;
}

/** 并行委派的实际并发度（任务数、上限、并发三者取小，且至少 1）。 */
export function parallelConcurrency(taskCount: number, policy: SubagentPolicy = {}): { tasks: number; concurrency: number } {
  const maxTasks = Math.max(1, Math.floor(policy.maxParallelTasks ?? 4));
  const maxConcurrency = Math.max(1, Math.floor(policy.maxParallelConcurrency ?? 3));
  const tasks = Math.max(0, Math.min(Math.floor(taskCount), maxTasks));
  return { tasks, concurrency: Math.max(1, Math.min(tasks || 1, maxConcurrency)) };
}
