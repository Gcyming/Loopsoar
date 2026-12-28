/**
 * 执行者目录（模型菜单里的第一层）：按「智能体」分组，展开后才是它自己能用的模型。
 *
 * 为什么改成这个形状（用户明确要求）：
 *   · 模型是**智能体的属性**，不是与智能体并列的另一类东西——
 *     内置智能体只能用 Loopsoar 配置的供应商模型；OpenCode 只能用 OpenCode 的模型；
 *   · 并列展示会诱导用户选出一个「组合不成立」的状态（比如选了 Loopsoar 智能体 + OpenCode 的模型）；
 *   · 两层结构下，点哪个模型就隐含了「用哪个执行者」，不存在矛盾组合。
 *
 * 数据来源：
 *   · 内置智能体 → 模型来自 Loopsoar 的供应商清单（由父组件传入 groups）；
 *   · 外部 CLI → 走 agents:cliModels 现取（OpenCode 跑 `models`，Claude 读它自己的别名映射）。
 */
import * as React from "react";
import { BRAND } from "./theme.js";
import { Icon } from "./Icon.js";
import { useT } from "./i18n.js";
import type { AgentSummary, CliModelOption, LoopsoarAPI } from "./types.js";
import CliModelList from "./CliModelList.js";
import MenuEmptyAction from "./MenuEmptyAction.js";

export interface ExecutorGroupProps {
  api: LoopsoarAPI | null;
  agents: AgentSummary[];
  /** 切到某个智能体（写 preferences.agentId）。 */
  onChooseAgent: (agentId: string) => void;
  /** 选完模型后同步该 CLI 的 cliModel，并让该智能体成为默认执行者。 */
  onChooseAgentModel: (agentId: string, modelId: string) => void;
  /** 内置智能体的模型条目（来自供应商清单；由 Composer 传入渲染函数）。 */
  renderBuiltinModels?: (agentId: string) => React.ReactNode;
  /** 接入成功后回调（父组件刷新智能体列表）。 */
  onCliConnected?: () => void;
  /** 没有任何智能体时，空态直接开到供应商设置。 */
  onManage?: () => void;
  /** 搜索词：同时过滤智能体名与模型名。 */
  query?: string;
  itemStyle: React.CSSProperties;
  activeItemStyle: React.CSSProperties;
  nameStyle: React.CSSProperties;
  badgeStyle: React.CSSProperties;
}

interface CliModelState {
  models: CliModelOption[];
  note: string;
  loading: boolean;
  error?: string;
  /** 同一个智能体可能被编辑成另一条命令；旧请求的结果不能贴到新连接上。 */
  signature: string;
}

function connectionSignature(agent: AgentSummary): string {
  return JSON.stringify([agent.cliKind ?? "", agent.cliBin ?? "", agent.cliArgs ?? []]);
}

export default function ExecutorGroup({
  api,
  agents,
  onChooseAgent,
  onChooseAgentModel,
  renderBuiltinModels,
  onCliConnected,
  onManage,
  query = "",
  itemStyle,
  activeItemStyle,
  nameStyle,
  badgeStyle,
}: ExecutorGroupProps): React.ReactElement | null {
  const tr = useT();
  /** 展开的智能体 id（同一时刻只展开一个：菜单高度有限）。 */
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const [cliModels, setCliModels] = React.useState<Record<string, CliModelState>>({});
  const modelRequests = React.useRef<Record<string, number>>({});
  /**
   * 「接入 CLI」的输入：用户只需要打**启动名**（claude / hermes / aider），
   * 与他在终端里敲的那一下完全一致 —— 不需要知道参数、路径、kind。
   */
  const [connectOpen, setConnectOpen] = React.useState(false);
  const [connectInput, setConnectInput] = React.useState("");
  const [connectError, setConnectError] = React.useState("");
  const [connecting, setConnecting] = React.useState(false);

  const connectCli = React.useCallback(
    (raw: string): void => {
      const command = raw.trim();
      if (!api || !command || connecting) return;
      setConnecting(true);
      setConnectError("");
      void api.agents
        .connect({ command, setDefault: true })
        .then((result) => {
          if (!result.ok) {
            setConnectError(result.error ?? tr("settings.agent.saveFailed"));
            return;
          }
          setConnectOpen(false);
          setConnectInput("");
          onCliConnected?.();
          if (result.agent?.id) onChooseAgent(result.agent.id);
        })
        .catch((err: unknown) => setConnectError(err instanceof Error ? err.message : String(err)))
        .finally(() => setConnecting(false));
    },
    [api, connecting, onChooseAgent, onCliConnected, tr],
  );

  /** 展开某个外部 CLI 时才拉它的模型（不在菜单打开时就预拉全部：那会 spawn 一堆进程）。 */
  const loadCliModels = React.useCallback(
    (agent: AgentSummary, force = false, automatic = false): void => {
      if (!api || !agent.cliKind) return;
      const signature = connectionSignature(agent);
      const cached = cliModels[agent.id];
      const known = cached?.signature === signature ? cached : undefined;
      if (!force && known && (known.loading || known.models.length > 0 || automatic)) return;
      const ticket = (modelRequests.current[agent.id] ?? 0) + 1;
      modelRequests.current[agent.id] = ticket;
      setCliModels((prev) => ({
        ...prev,
        [agent.id]: { models: known?.models ?? [], note: known?.note ?? "", loading: true, signature },
      }));
      void api.agents
        .cliModels({ kind: agent.cliKind, ...(agent.cliBin ? { bin: agent.cliBin } : {}) })
        .then((result) => {
          if (modelRequests.current[agent.id] !== ticket) return;
          setCliModels((prev) => ({
            ...prev,
            [agent.id]: {
              models: result.models ?? [],
              note: result.note ?? "",
              loading: false,
              signature,
              ...(!result.ok ? { error: result.note || tr("composer.executorModelFailed") } : {}),
            },
          }));
        })
        .catch((err: unknown) => {
          if (modelRequests.current[agent.id] !== ticket) return;
          setCliModels((prev) => ({
            ...prev,
            [agent.id]: {
              models: [],
              note: "",
              loading: false,
              error: err instanceof Error ? err.message : String(err),
              signature,
            },
          }));
        });
    },
    [api, cliModels, tr],
  );

  /**
   * 搜索：智能体名命中 → 整条保留；否则把它留给模型级过滤（各自列表里再筛）。
   * 过滤下放到每一层，是因为「搜 sonnet」应该命中 OpenCode 的 sonnet 模型，
   * 而不是因为「OpenCode 这个名字不含 sonnet」就把整个目录藏掉。
   */
  const q = query.trim().toLowerCase();
  const hitsAgent = (agent: AgentSummary): boolean =>
    Boolean(q) && (agent.name.toLowerCase().includes(q) || agent.id.toLowerCase().includes(q));
  /**
   * 搜索态**不强制展开所有智能体**（那是上一版的 bug 来源）：
   * 一展开所有目录，点别家就等于「点了没反应」，清空搜索又会突然跳过去。
   * 现在的规则：
   *   · 搜索命中智能体名 → 展开它（看它的模型）；
   *   · 搜索没命中名字 → 保持折叠，但**点它就直接切换执行者**（用户要的是换人，不是翻目录）。
   */
  const searching = Boolean(q);
  // 搜索命中智能体名时模型目录会直接展开；展开动作本身也要触发读取。
  // automatic 只读一次，空结果/失败后由用户点重试，绝不在渲染循环中反复启动 CLI。
  React.useEffect(() => {
    for (const agent of agents) {
      if (!agent.cliKind) continue;
      const isOpen = expanded === agent.id || (Boolean(q) && (agent.name.toLowerCase().includes(q) || agent.id.toLowerCase().includes(q)));
      if (isOpen) loadCliModels(agent, false, true);
    }
  }, [agents, expanded, q, loadCliModels]);
  if (agents.length === 0) {
    if (!onManage) return <div style={{ ...itemStyle, opacity: 0.6 }}>{tr("composer.modelMenuEmpty")}</div>;
    return (
      <MenuEmptyAction
        title={tr("composer.modelMenuEmptyTitle")}
        description={tr("composer.modelMenuEmpty")}
        actionLabel={tr("composer.modelMenuEmptyAction")}
        onAction={onManage}
        testId="model-menu-empty-action"
      />
    );
  }

  return (
    <div data-testid="executor-group">
      <div
        style={{
          ...nameStyle,
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "6px 8px 2px",
          fontSize: 11,
          letterSpacing: 0.4,
          color: BRAND.linenFaint,
          textTransform: "uppercase",
        }}
      >
        {tr("composer.executorGroup")}
      </div>
      {agents.map((agent) => {
        const isCurrent = agent.isDefault;
        const open = hitsAgent(agent) || expanded === agent.id;
        const rawState = cliModels[agent.id];
        const state = rawState?.signature === connectionSignature(agent) ? rawState : undefined;
        /** 搜索时把没命中名字的智能体淡化，但保持可点（点了就是换执行者）。 */
        const dimmed = searching && !hitsAgent(agent) && !isCurrent;
        return (
          <div key={agent.id}>
            <button
              type="button"
              className="model-item"
              style={{ ...itemStyle, ...(isCurrent && !open ? activeItemStyle : {}), ...(dimmed ? { opacity: 0.55 } : {}) }}
              onClick={() => {
                /**
                 * 外部 CLI 的两种点法：
                 *   · 搜索中 → **直接切换执行者**（用户此刻的诉求是换人，不是翻目录）；
                 *   · 非搜索 → 展开/收起它的模型目录；选模型时才算真正切换（避免误点就换人）。
                 * 内置智能体：模型来自供应商，直接切过去。
                 */
                if (searching) {
                  setExpanded(agent.id);
                  if (agent.cliKind) loadCliModels(agent);
                  onChooseAgent(agent.id);
                  return;
                }
                const next = open ? null : agent.id;
                setExpanded(next);
                if (agent.cliKind) {
                  if (next) loadCliModels(agent);
                  return;
                }
                if (next) onChooseAgent(agent.id);
              }}
              title={agent.role}
              data-testid="executor-item"
            >
              {/* 单行：名字与徽标不许换行（长名字用省略号，避免行高跳动）。 */}
              <span style={{ ...nameStyle, flex: 1, minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {agent.name}
                <span style={badgeStyle}>{agent.cliKind ? tr("composer.executorExternal") : tr("composer.executorBuiltin")}</span>
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                {isCurrent ? <Icon name="check" size={12} /> : null}
                <Icon name={open ? "chevron-down" : "chevron-right"} size={11} />
              </span>
            </button>
            {open ? (
              <div style={{ paddingLeft: 10 }} data-testid="executor-models">
                {agent.cliKind ? (
                  state?.loading || !state ? (
                    <div style={{ ...itemStyle, opacity: 0.6 }}>{tr("composer.executorModelLoading")}</div>
                  ) : (
                    <>
                      {state.error ? (
                        <div role="alert" style={{ ...itemStyle, color: "#e0574a" }}>{state.error}</div>
                      ) : (
                        <>
                          {/* 扁平列表：按提供商分类到智能体这一层就够了（用户明确要求）。 */}
                          <CliModelList
                            models={state.models}
                            selectedId={agent.cliModel}
                            onChoose={(modelId) => onChooseAgentModel(agent.id, modelId)}
                            query={q}
                            itemStyle={itemStyle}
                            activeItemStyle={activeItemStyle}
                            nameStyle={nameStyle}
                            badgeStyle={badgeStyle}
                          />
                          {state.note ? <div style={{ ...itemStyle, opacity: 0.5, fontSize: 11 }}>{state.note}</div> : null}
                        </>
                      )}
                      <button
                        type="button"
                        className="model-item"
                        style={{ ...itemStyle, opacity: 0.8, fontSize: 11 }}
                        onClick={() => loadCliModels(agent, true)}
                        data-testid="executor-model-refresh"
                      >
                        {state.error || state.models.length === 0 ? tr("composer.executorModelRetry") : tr("composer.executorModelRefresh")}
                      </button>
                    </>
                  )
                ) : (
                  <>{renderBuiltinModels ? renderBuiltinModels(agent.id) : null}</>
                )}
              </div>
            ) : null}
          </div>
        );
      })}
      {/*
        「直接输启动名就能接」—— 这是用户明确要的那一步：他在终端敲 `claude` 能开，
        这里敲 `claude` 就该接上。解析、找路径、认 kind、选传输全在壳层完成。
      */}
      {connectOpen ? (
        <div style={{ padding: "4px 6px 2px" }}>
          <input
            autoFocus
            value={connectInput}
            onChange={(event) => setConnectInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") connectCli(connectInput);
              if (event.key === "Escape") setConnectOpen(false);
            }}
            placeholder={tr("composer.connectCliPh")}
            aria-label={tr("composer.connectCli")}
            style={{
              width: "100%",
              boxSizing: "border-box",
              padding: "5px 8px",
              borderRadius: 6,
              border: `1px solid ${BRAND.border}`,
              background: "rgba(255,255,255,0.04)",
              color: "inherit",
              fontSize: 12,
              outline: "none",
            }}
            data-testid="executor-connect-input"
          />
          {connectError ? (
            <div style={{ ...badgeStyle, color: "#e0574a", border: "none", padding: "4px 0" }}>{connectError}</div>
          ) : null}
          {connecting ? <div style={{ ...badgeStyle, border: "none", padding: "4px 0" }}>{tr("settings.agent.connectBusy")}</div> : null}
        </div>
      ) : (
        <button
          type="button"
          className="model-item"
          style={{ ...itemStyle, opacity: 0.85 }}
          onClick={() => setConnectOpen(true)}
          data-testid="executor-connect-open"
        >
          <span style={nameStyle}>{tr("composer.connectCli")}</span>
        </button>
      )}
    </div>
  );
}
