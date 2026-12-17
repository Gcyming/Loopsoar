/**
 * 智能体档案：解析（CLI 用）+ `agents` 子命令。
 *
 * 与桌面共用同一份 <dataDir>/agents/<id>.json（core/agentProfile.ts 的存储实现）。
 * 解析顺序：--agent > LOOPSOAR_AGENT > 偏好里的 agentId > 注册表默认。
 * 找不到就明确报错并列出可选项 —— 静默回落到内置 Agent 会让「为什么我的定制没生效」变成谜。
 */
import { BUILTIN_AGENT, AgentRegistry } from "loopsoar-core/agent";
import { AgentProfileStore, type AgentProfile } from "loopsoar-core/agentProfile";
import type { CliConfig } from "./config.js";

export interface AgentResolution {
  agent: AgentProfile | null;
  /** 解析不到的明确原因（调用方决定是报错还是提示）。 */
  error?: string;
}

export function createRegistry(config: CliConfig): AgentRegistry {
  const registry = new AgentRegistry();
  registry.registerBuiltin(BUILTIN_AGENT);
  const store = new AgentProfileStore(config.dataDir);
  for (const profile of store.list()) {
    if (registry.get(profile.id)) continue;
    try {
      registry.register({ ...profile, builtin: false });
    } catch {
      // 非法档案跳过（doctor 会报出来）。
    }
  }
  return registry;
}

export function resolveAgent(config: CliConfig, explicitId?: string): AgentResolution {
  const desired =
    explicitId?.trim() ||
    process.env.LOOPSOAR_AGENT?.trim() ||
    (typeof config.preferences.agentId === "string" ? config.preferences.agentId.trim() : "");
  const store = new AgentProfileStore(config.dataDir);
  const registry = createRegistry(config);

  if (desired) {
    const fromRegistry = registry.get(desired) as AgentProfile | undefined;
    if (fromRegistry) return { agent: fromRegistry };
    const fromStore = store.get(desired);
    if (fromStore) return { agent: fromStore };
    return { agent: null, error: `智能体 ${desired} 不存在（用 loopsoar-agent agents list 查看可用项）` };
  }
  // 未指定：用偏好里的默认；再退回内置 Agent（CLI 必须能在零配置下跑起来）。
  const fallback = registry.defaultAgent() as AgentProfile | undefined;
  if (fallback) return { agent: fallback };
  return { agent: null, error: "没有可用的智能体（内置 Agent 注册失败）" };
}

/** 列出全部智能体（内置 + 自定义），供 `agents list` 与 shell 补全用。 */
export function listAgents(config: CliConfig): AgentProfile[] {
  const store = new AgentProfileStore(config.dataDir);
  const registry = createRegistry(config);
  const rows: AgentProfile[] = [];
  const seen = new Set<string>();
  for (const agent of registry.list()) {
    rows.push(agent as AgentProfile);
    seen.add(agent.id);
  }
  for (const profile of store.list()) {
    if (seen.has(profile.id)) continue;
    rows.push(profile);
  }
  return rows;
}
