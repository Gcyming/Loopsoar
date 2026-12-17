/**
 * 执行者切换（智能体交接）。
 *
 * 背景：Loopsoar 里同时存在两类执行者——
 *   ① 内置智能体：用 Loopsoar 自己配置的模型供应商（free 层/付费层都由供应商决定）；
 *   ② 外部 CLI 智能体：Claude Code / Codex / OpenCode / Hermes 等，只能用它们自己进程里的
 *      模型与额度（各自的订阅/免费层在它们内部解析，Loopsoar 不介入也不会额外扣费）。
 * 用户在同一段对话里换执行者时，必须看见「谁来接手」——这就是交接提示。
 *
 * 交接提示的时机（用户明确要求）：
 *   · 空闲：立即插入消息流；
 *   · 正在生成：等这一轮结束（或用户点停止）之后再插入，绝不打断正在输出的正文。
 */
import * as React from "react";
import type { AgentSummary, LoopsoarAPI } from "./types.js";
import { appendNotice, type ChatMessage } from "./chatStreamState.js";

export interface UseExecutorSwitchOptions {
  api: LoopsoarAPI | null;
  currentSession: string | null;
  /** 是否正在生成（决定交接提示立即插入还是排队）。 */
  busy: boolean;
  /** 当前智能体列表（选择模型时需要读档案字段）。 */
  agents?: AgentSummary[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  setAgents: (agents: AgentSummary[]) => void;
  setNotice: (text: string) => void;
  nextId: () => string;
}

export interface ExecutorSwitch {
  /** 切到某个智能体（写 preferences.agentId），并插入交接提示。 */
  switchAgent: (agentId: string) => void;
  /**
   * 选某个外部 CLI 的模型：把该模型记进档案（cliModel）+ 切为默认执行者。
   * 顺序很重要——先落模型再切执行者，否则这一轮可能用旧模型跑（菜单点完立刻发消息）。
   */
  chooseAgentModel: (agentId: string, modelId: string) => void;
  /** 重新拉一次智能体列表（菜单里接入新 CLI 后立刻可见）。 */
  reloadAgents: () => void;
  /** 排队中的交接提示条数（诊断用）。 */
  pendingHandoffs: number;
}

/** 交接提示的正文：说清「谁接手 + 它用谁的模型」。 */
export function handoffText(agent: AgentSummary): string {
  if (agent.cliKind) {
    const label = agent.name || agent.id;
    return `已交接给 ${label}：接下来由它的进程执行，模型与额度走 ${label} 自己的（Loopsoar 不介入）。`;
  }
  return `已交接给 ${agent.name || agent.id}：接下来回到 Loopsoar 内置执行，模型用你在「供应商」里配置的那一条。`;
}

export function useExecutorSwitch(options: UseExecutorSwitchOptions): ExecutorSwitch {
  const { api, currentSession, busy, setMessages, setAgents, setNotice, nextId } = options;
  const agents = options.agents ?? [];
  /**
   * 排队中的交接提示。
   * 用 ref 而不是 state：它只在「这一轮结束」时被消费，中间的变化不需要触发渲染。
   */
  const queueRef = React.useRef<string[]>([]);
  const [pendingHandoffs, setPendingHandoffs] = React.useState(0);
  /** 智能体列表的最新快照（chooseAgentModel 要读 cliKind/cliBin 等档案字段）。 */
  const agentsRef = React.useRef<AgentSummary[]>([]);
  agentsRef.current = agents;

  const push = React.useCallback(
    (text: string): void => {
      setMessages((prev) => appendNotice(prev, { id: nextId(), text, now: Date.now() }));
    },
    [setMessages, nextId],
  );

  const switchAgent = React.useCallback(
    (agentId: string): void => {
      if (!api) return;
      void api.agents
        .setDefault({ id: agentId })
        .then(async (result) => {
          if (!result.ok) {
            setNotice(result.error ?? "切换智能体失败");
            return;
          }
          const list = await api.agents.list().catch(() => null);
          if (list) setAgents(list.agents);
          const target = list?.agents.find((agent) => agent.id === agentId) ?? null;
          const text = target
            ? handoffText(target)
            : `已交接给智能体 ${agentId}。`;
          // 正在生成：先排队，等本轮结束后再插进消息流（不打断正文输出）。
          if (busy) {
            queueRef.current.push(text);
            setPendingHandoffs(queueRef.current.length);
            setNotice("已安排交接：本轮回答结束后生效");
            return;
          }
          push(text);
        })
        .catch((err: unknown) => setNotice(`切换智能体失败：${err instanceof Error ? err.message : String(err)}`));
    },
    [api, busy, push, setAgents, setNotice],
  );

  // 这一轮结束（busy 从 true 落回 false）= 消费排队中的交接提示。
  const wasBusyRef = React.useRef(busy);
  React.useEffect(() => {
    if (wasBusyRef.current && !busy && queueRef.current.length > 0) {
      const texts = queueRef.current;
      queueRef.current = [];
      setPendingHandoffs(0);
      // 一次性插入（appendNotice 会插在最后一条 streaming 之前，此时已经没有 streaming）。
      setMessages((prev) => texts.reduce((acc, text) => appendNotice(acc, { id: nextId(), text, now: Date.now() }), prev));
    }
    wasBusyRef.current = busy;
  }, [busy, currentSession, nextId, setMessages]);

  /** 选外部 CLI 的模型：先写档案（cliModel），再走普通切换流程。 */
  const chooseAgentModel = React.useCallback(
    (agentId: string, modelId: string): void => {
      if (!api) return;
      const agent = agentsRef.current.find((item) => item.id === agentId);
      if (!agent) return;
      void api.agents
        .save({
          profile: {
            id: agent.id,
            name: agent.name,
            role: agent.role,
            ...(agent.description ? { description: agent.description } : {}),
            ...(agent.loopId ? { loopId: agent.loopId } : {}),
            ...(agent.systemPromptAppend ? { systemPromptAppend: agent.systemPromptAppend } : {}),
            ...(typeof agent.maxRounds === "number" ? { maxRounds: agent.maxRounds } : {}),
            ...(agent.workspaceRoot ? { workspaceRoot: agent.workspaceRoot } : {}),
            ...(agent.cliKind ? { cliKind: agent.cliKind } : {}),
            ...(agent.cliBin ? { cliBin: agent.cliBin } : {}),
            ...(modelId ? { cliModel: modelId } : {}),
          },
        })
        .then((result) => {
          if (!result.ok) {
            setNotice(result.error ?? "保存模型选择失败");
            return;
          }
          switchAgent(agentId);
        })
        .catch((err: unknown) => setNotice(`保存模型选择失败：${err instanceof Error ? err.message : String(err)}`));
    },
    [api, setNotice, switchAgent],
  );

  const reloadAgents = React.useCallback(
    (): void => {
      if (!api) return;
      void api.agents
        .list()
        .then((list) => setAgents(list.agents))
        .catch(() => undefined);
    },
    [api, setAgents],
  );

  return { switchAgent, chooseAgentModel, reloadAgents, pendingHandoffs };
}
