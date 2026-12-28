/**
 * 智能体接线（从 main/index.ts 拆出）：当前 Agent 解析 + agents 域注册。
 *
 * 为什么要拆：组合根有行数天花板守卫（只降不升），而这段逻辑是纯装配——
 * 不碰任何窗口/生命周期，放这里既能让入口变短，也让「当前 Agent 怎么选」有唯一出处。
 */
import type { AgentRegistry } from "loopsoar-core/agent";
import type { AgentProfile, AgentProfileStore } from "loopsoar-core/agentProfile";
import { registerAgentsDomain } from "./domains/agents.js";
import { canonicalAcpBin, setAcpBinHealedHandler } from "./acpRunner.js";
import type { ExternalSessionStore } from "./externalSessionStore.js";
import { loadPreferences, savePreferencesPatch } from "./domains/settings.js";
import type { TrustedIpcDeps } from "./trustedIpc.js";

export interface AgentWiringDeps extends TrustedIpcDeps {
  configDir: string;
  agents: AgentRegistry;
  agentStore: AgentProfileStore;
  /** 档案变更后重载注册表（保存/删除立即生效）。 */
  reloadAgentProfiles: () => void;
  /** 主进程 → 渲染层推送（agents:updated）。 */
  push: (event: string, payload: unknown) => void;
}

/**
 * 当前生效的智能体：每次现取，设置页改完立刻生效。
 * 取不存在的 id 时回落到注册表默认 Agent，绝不让「档案被删」把对话卡死。
 */
export function createCurrentAgent(deps: Pick<AgentWiringDeps, "configDir" | "agents">): () => AgentProfile | null {
  return () => {
    const id = loadPreferences(deps.configDir).agentId;
    const picked = (id ? deps.agents.get(id) : undefined) ?? deps.agents.defaultAgent();
    return (picked as AgentProfile | undefined) ?? null;
  };
}

/**
 * 外部 CLI 执行器接线：把「谁的轮次」+「外部会话 id 记忆」打包成 chat 域需要的那几个回调。
 *
 * 为什么收在这里：组合根只该写一行——`...externalCliWiring(...)`。
 * 这一段包含 4 个回调，散在入口里会让「这一轮到底由谁执行」更难一眼看清。
 */
export function externalCliWiring(input: {
  currentAgent: () => AgentProfile | null;
  sessions: ExternalSessionStore;
  resolveCwd: (sessionId: string) => string | undefined;
  /** 会话历史（交接上下文用）：首次交给外部 CLI 时把最近往来带过去。 */
  getHistory?: (sessionId: string) => { role: "user" | "assistant"; text: string; ts?: number }[];
  timeoutMs?: number;
}): {
  getExternalAgent: () => AgentProfile | null;
  resolveCwd: (sessionId: string) => string | undefined;
  getExternalSession: (sessionId: string) => string | undefined;
  setExternalSession: (sessionId: string, externalSessionId: string) => void;
  getSessionHistory?: (sessionId: string) => { role: "user" | "assistant"; text: string; ts?: number }[];
  externalTimeoutMs?: number;
} {
  return {
    getExternalAgent: () => {
      const active = input.currentAgent();
      return active?.cliKind ? active : null;
    },
    resolveCwd: input.resolveCwd,
    getExternalSession: (sessionId) => input.sessions.get(sessionId),
    setExternalSession: (sessionId, externalSessionId) => input.sessions.set(sessionId, externalSessionId),
    ...(input.getHistory ? { getSessionHistory: input.getHistory } : {}),
    ...(input.timeoutMs !== undefined ? { externalTimeoutMs: input.timeoutMs } : {}),
  };
}

export function installAgentsWiring(deps: AgentWiringDeps): void {
  registerAgentsDomain({
    ...deps,
    agents: deps.agents,
    agentStore: deps.agentStore,
    // 保存/删除后立即重载注册表：下一轮对话就用上新的身份段与工具面（无需重启）。
    onAgentsChanged: () => {
      deps.reloadAgentProfiles();
      deps.push("agents:updated", {});
    },
    getDefaultAgentId: () => loadPreferences(deps.configDir).agentId ?? "",
    setDefaultAgentId: (id) => {
      savePreferencesPatch(deps.configDir, { agentId: id });
    },
  });

  /**
   * ACP 自动切换入口后的配置自愈。
   *
   * Hermes 等 CLI 升级后旧入口可能失效（启动即退出），而 PATH 里还有可用入口。
   * 执行器握手成功后会通知这里；把仍指向旧入口的档案改写成实际可用路径，
   * 这样文本模式回退与下次启动也不会再撞坏入口。
   */
  setAcpBinHealedHandler(({ kind, previousBin, bin }) => {
    const previousCanon = canonicalAcpBin(previousBin);
    const nextCanon = canonicalAcpBin(bin);
    if (previousCanon === nextCanon) return;
    let changed = false;
    for (const profile of deps.agentStore.list()) {
      if (profile.cliKind !== kind || !profile.cliBin) continue;
      if (canonicalAcpBin(profile.cliBin) !== previousCanon) continue;
      try {
        deps.agentStore.save({ ...profile, cliBin: bin });
        changed = true;
      } catch {
        // 档案写回失败不影响本轮已找到的可用进程
      }
    }
    if (!changed) return;
    deps.reloadAgentProfiles();
    deps.push("agents:updated", {});
  });
}
