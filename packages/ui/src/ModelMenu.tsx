/**
 * 模型菜单的内容（从 Composer 抽出）：搜索栏 → 推理档位 → 智能体目录 → 管理入口。
 *
 * 为什么独立：Composer 有 1400 行体量守卫，而这块只依赖 props，与输入区状态无关。
 * 顺序是用户明确要求的：推理档位固定在最上面第一屏，不能被模型列表压下去；
 * 搜索栏占据原来的标题位置（模型多起来后标题是浪费的一行）。
 */
import * as React from "react";
import ExecutorGroup from "./ExecutorGroup.js";
import ProviderModelList from "./ProviderModelList.js";
import { useT } from "./i18n.js";
import { BRAND } from "./theme.js";
import type { AgentSummary, LoopsoarAPI, ProviderStatus } from "./types.js";
import type { ModelGroup } from "./modelGroups.js";
import { chooseBuiltinModel } from "./modelSelection.js";

export interface ModelMenuProps {
  api: LoopsoarAPI | null;
  agents: AgentSummary[];
  modelGroups: ModelGroup[] | null;
  provider: ProviderStatus | null;
  effortOptions: string[];
  reasoningEffort: string;
  effortLabel: (value: string) => string;
  effortStatus?: "loading" | "ready" | "unsupported" | "error";
  effortError?: string;
  retryEffort?: () => void;
  onReasoningEffortChange: (effort: string) => void;
  onChooseModel: (modelId: string, providerId: string) => void;
  onChooseAgent?: (agentId: string) => void;
  onChooseAgentModel?: (agentId: string, modelId: string) => void;
  onManage: () => void;
  /** 接入新 CLI 后刷新智能体列表。 */
  onCliConnected?: () => void;
  styles: Record<string, React.CSSProperties>;
}

export default function ModelMenu(props: ModelMenuProps): React.ReactElement {
  const { api, agents, modelGroups, provider, effortOptions, reasoningEffort, effortLabel } = props;
  const tr = useT();
  const [query, setQuery] = React.useState("");
  /**
   * 搜索只做过滤，**不改任何选中态**。
   *
   * 上一版的问题：清空搜索后列表重排，用户看到的是「突然跳到了别家」——
   * 那其实是因为搜索期间点了别的 provider 直接切换了执行者。
   * 现在切换只发生在「用户明确点了那一行」时，清空搜索只是恢复完整列表。
   */

  return (
    <>
      {/*
        搜索栏 + 推理档位**钉在顶部**（sticky）。

        用户的原话是「展开模型列表后推理档位又被压下去了」——根因不是顺序，
        而是整个菜单可滚动：146 个模型的列表一滚，顶部那两行必然被推出视口。
        钉住才是正解：列表怎么滚，选执行者与选档位始终留在第一屏。
        背景必须与菜单底色一致，否则滚动的模型名会从下面透出来。
      */}
      <div style={{ position: "sticky", top: 0, zIndex: 2, background: BRAND.inkRaised, paddingBottom: 2 }}>
      {/* 搜索栏占据标题位置：模型多起来后（OpenCode 一家 146 个）标题是浪费的一行。 */}
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={tr("composer.modelMenuSearch")}
        aria-label={tr("composer.modelMenuSearch")}
        style={props.styles.modelSearch}
        data-testid="model-menu-search"
      />
      {/* 推理档位固定在第一屏：它属于「这一轮怎么跑」，不该被模型列表挤走。 */}
      <div style={props.styles.modelMenuHead}>{tr("composer.effortSection")}</div>
      {(props.effortStatus ?? "ready") === "loading" ? (
        <div role="status" aria-live="polite" data-testid="effort-status-loading" style={{ ...props.styles.modelMenuNote, paddingTop: 4 }}>
          {tr("composer.effortLoading")}
        </div>
      ) : props.effortStatus === "error" ? (
        <div role="alert" data-testid="effort-status-error" style={{ ...props.styles.modelMenuNote, paddingTop: 4, whiteSpace: "normal", overflowWrap: "anywhere" }}>
          <span>{tr("composer.effortUnavailable", { reason: props.effortError || tr("composer.effortNoDetail") })}</span>
          {props.retryEffort ? (
            <button
              type="button"
              className="chip"
              style={{ ...props.styles.chip, marginLeft: 8 }}
              onClick={props.retryEffort}
              data-testid="effort-retry"
            >
              {tr("composer.effortRetry")}
            </button>
          ) : null}
        </div>
      ) : props.effortStatus === "unsupported" ? (
        <div role="status" data-testid="effort-status-unsupported" style={{ ...props.styles.modelMenuNote, paddingTop: 4 }}>
          {tr("composer.effortUnsupported")}
        </div>
      ) : (
      <div style={props.styles.effortRow}>
        {["", ...effortOptions].map((effort) => (
          <button
            key={effort || "off"}
            type="button"
            className="chip"
            style={{ ...props.styles.chip, flexShrink: 0, whiteSpace: "nowrap", ...(reasoningEffort === effort ? props.styles.chipActive : {}) }}
            onClick={() => props.onReasoningEffortChange(effort)}
            title={effort || tr("composer.effortOff")}
          >
            {effortLabel(effort).replace(/^(推理：|Reasoning:\s*)/i, "")}
          </button>
        ))}
      </div>
      )}
      </div>
      {/*
        列表区**独立滚动 + 高度上限**。
        用户反馈：菜单高到超出视口，搜索框的可点区域与它看到的位置错位 ——
        那是「整块浮层一边被视口裁掉、一边还在滚动」的结果。
        现在把上限放在列表这一层：顶部两行永远钉住，列表在自己的盒子里滚，
        浮层本身不再需要滚动，点击位置就与视觉位置一一对应。
      */}
      <div
        style={{
          width: "100%",
          minWidth: 0,
          boxSizing: "border-box",
          maxHeight: "min(48vh, 380px)",
          overflowY: "auto",
          // 条目本来占满容器宽度；不能因为内容或百分比宽度+内边距再撑出横向滚动条。
          overflowX: "hidden",
          overscrollBehavior: "contain",
        }}
        data-testid="model-menu-scroll"
      >
      {/* 执行者目录：智能体是第一层，模型是它的第二层（模型属于智能体，不并列）。 */}
      {props.onChooseAgent ? (
        <div style={props.styles.modelGroup}>
          <ExecutorGroup
            api={api}
            agents={agents}
            query={query}
            onChooseAgent={props.onChooseAgent}
            onChooseAgentModel={props.onChooseAgentModel ?? (() => undefined)}
            onCliConnected={props.onCliConnected}
            onManage={props.onManage}
            renderBuiltinModels={(agentId) => (
              <ProviderModelList
                groups={modelGroups}
                provider={provider}
                onChooseModel={(modelId, providerId) =>
                  chooseBuiltinModel(
                    agentId,
                    modelId,
                    providerId,
                    {
                      onChooseAgent: props.onChooseAgent,
                      onChooseModel: props.onChooseModel,
                    },
                  )
                }
                styles={props.styles}
                query={query}
                onManage={props.onManage}
              />
            )}
            itemStyle={props.styles.modelMenuItem}
            activeItemStyle={props.styles.modelMenuItemActive}
            nameStyle={props.styles.modelItemName}
            badgeStyle={props.styles.modelBadge}
          />
        </div>
      ) : (
        <div style={props.styles.modelGroup}>
          <ProviderModelList
            groups={modelGroups}
            provider={provider}
            onChooseModel={props.onChooseModel}
            styles={props.styles}
            query={query}
            onManage={props.onManage}
          />
        </div>
      )}
      </div>
      <div
        role="button"
        tabIndex={0}
        className="model-item"
        style={{ ...props.styles.modelMenuItem, ...props.styles.modelMenuFoot }}
        onClick={props.onManage}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          props.onManage();
        }}
      >
        {tr("composer.modelMenuManage")}
      </div>
    </>
  );
}
