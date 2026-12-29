/** Vibecoding 控制条：模型、推理等级、build/plan、工作区与附件。 */
import * as React from "react";
import AttachedMenu from "./AttachedMenu.js";
import { ConnectedSelect } from "./ConnectedSelect.js";
import {
  StableWidthLabel,
  CHIP_LABEL_MAX_WIDTH,
  WORKSPACE_LABEL_MAX_WIDTH,
} from "./StableWidthLabel.js";
import { useAttachedTrigger } from "./attachedMenuHook.js";
import { Icon } from "./Icon.js";
import { useT } from "./i18n.js";
import { styles } from "./startPageStyles.js";
import { shortModelName, type ModelGroup } from "./modelGroups.js";
import type { AgentSummary, CliModelOption, LoopsoarAPI, WorkspaceRecord } from "./types.js";
import CliModelList from "./CliModelList.js";
import MenuEmptyAction from "./MenuEmptyAction.js";
import { useLoopsoarApi } from "./useLoopsoarApi.js";
import { applyPermissionMode, PERMISSION_MODE_META } from "loopsoar-contracts/schemas";
import type { PermissionsState } from "./types.js";
import { chooseBuiltinModel } from "./modelSelection.js";

/**
 * Vibecoding 的模型胶囊：与输入区共用同一份数据与形状 —— 智能体是第一层，模型是第二层。
 * 之前这里只列内部供应商的模型，于是同一个入口给出的选项集不一样（搜索栏有 OpenCode，这里没有）。
 */
function VibeModelChip({
  modelLabel,
  modelGroups,
  agents = [],
  onChooseModel,
  onChooseAgent,
  onChooseAgentModel,
  onOpenSettings,
  compact,
}: {
  modelLabel: string;
  modelGroups: ModelGroup[] | null;
  agents?: AgentSummary[];
  onChooseModel: (modelId: string, providerId: string) => void;
  onChooseAgent?: (agentId: string) => void;
  /** 外部 CLI 下选它自己的模型（与输入区同一条通道）。 */
  onChooseAgentModel?: (agentId: string, modelId: string) => void;
  onOpenSettings?: (section?: string) => void;
  compact?: boolean;
}): React.JSX.Element {
  const tr = useT();
  const api = useLoopsoarApi();
  /**
   * 外部 CLI 执行者时，菜单要列**它自己的**模型，而不是内置供应商。
   *
   * 这是 Vibecoding 与输入区的最后一处不一致：之前这里恒列内置供应商，
   * 用户选了 OpenCode 却在菜单里看不到 OpenCode 的模型。
   */
  const activeAgent = (agents ?? []).find((agent) => agent.isDefault) ?? null;
  const [cliModels, setCliModels] = React.useState<CliModelOption[] | null>(null);
  React.useEffect(() => {
    if (!api || !activeAgent?.cliKind) {
      setCliModels(null);
      return;
    }
    let alive = true;
    void api.agents
      .cliModels({ kind: activeAgent.cliKind, ...(activeAgent.cliBin ? { bin: activeAgent.cliBin } : {}) })
      .then((result) => {
        if (alive) setCliModels(result.models ?? []);
      })
      .catch(() => {
        if (alive) setCliModels([]);
      });
    return () => {
      alive = false;
    };
  }, [api, activeAgent?.cliKind, activeAgent?.cliBin]);
  const [open, setOpen] = React.useState(false);
  const trigger = useAttachedTrigger("vibe-model-chip", open, setOpen);
  return (
    <span style={styles.modelChipWrap}>
      <button
        ref={trigger.triggerRef}
        type="button"
        className={trigger.triggerClass}
        style={{ ...styles.controlChip, ...(compact ? styles.controlChipCompact : null) }}
        onClick={() => setOpen(!open)}
        aria-haspopup="menu"
        aria-expanded={open}
        title={tr("browser.ntp.modelChipTitle", { model: modelLabel })}
        data-testid="vibe-model-chip"
        data-popover-trigger
      >
        <Icon name="bolt" size={11} style={styles.modelChipIcon} />
        <StableWidthLabel
          current={modelLabel}
          maxWidth={CHIP_LABEL_MAX_WIDTH}
          triggerSelector='[data-testid="vibe-model-chip"]'
          style={styles.controlChipText}
        />
      </button>
      <AttachedMenu
        anchorRef={trigger.triggerRef}
        open={open}
        onClose={() => setOpen(false)}
        onPlacementChange={trigger.onPlacementChange}
        minWidth={240}
        panelData={{ "data-vibe-model-menu": "true" }}
      >
          {/* 智能体目录（含外部 CLI）：与输入区菜单同形 —— 先选谁执行，再选它自己的模型。 */}
          {agents.length > 0 && onChooseAgent ? (
            <div style={styles.modelGroup}>
              <div style={styles.modelGroupHead}>
                <span>{tr("composer.executorGroup")}</span>
              </div>
              {agents.map((agent) => (
                <button
                  key={agent.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={agent.isDefault}
                  style={styles.modelItem}
                  onClick={() => {
                    onChooseAgent(agent.id);
                    setOpen(false);
                  }}
                >
                  {agent.isDefault ? <Icon name="check" size={11} style={{ marginRight: 6 }} /> : null}
                  {agent.name}
                </button>
              ))}
            </div>
          ) : null}
          {activeAgent?.cliKind ? (
            cliModels === null ? (
              <div style={styles.modelMenuNote}>{tr("browser.ntp.modelLoading")}</div>
            ) : (
              <div style={styles.modelGroup}>
                <CliModelList
                  models={cliModels}
                  selectedId={activeAgent.cliModel}
                  onChoose={(modelId) => {
                    onChooseAgentModel?.(activeAgent.id, modelId);
                    setOpen(false);
                  }}
                  query=""
                  itemStyle={styles.modelItem}
                  activeItemStyle={styles.modelItem}
                  nameStyle={{ flex: 1, minWidth: 0 }}
                  badgeStyle={styles.modelGroupPlan}
                />
              </div>
            )
          ) : modelGroups === null ? (
            <div style={styles.modelMenuNote}>{tr("browser.ntp.modelLoading")}</div>
          ) : modelGroups.length === 0 ? (
            <MenuEmptyAction
              title={tr("browser.ntp.modelEmptyTitle")}
              description={tr("browser.ntp.modelEmpty")}
              actionLabel={tr("browser.ntp.modelEmptyAction")}
              onAction={() => {
                setOpen(false);
                onOpenSettings?.("providers");
              }}
              testId="vibe-model-empty-action"
            />
          ) : (
            modelGroups.map((group) => (
              <div key={group.providerId} style={styles.modelGroup}>
                <div style={styles.modelGroupHead}>
                  <span>{group.provider}</span>
                  {group.plan ? <span style={styles.modelGroupPlan}>{group.plan === "go" ? "Go" : "Zen"}</span> : null}
                </div>
                {group.models.map((model) => (
                  <button
                    key={`${group.providerId}:${model.id}`}
                    type="button"
                    role="menuitemradio"
                    aria-checked={false}
                    style={styles.modelItem}
                    onClick={() => {
                      const builtinAgentId = activeAgent?.id ?? agents.find((agent) => agent.builtin)?.id;
                      if (builtinAgentId) {
                        chooseBuiltinModel(builtinAgentId, model.id, group.providerId, {
                          onChooseAgent,
                          onChooseModel,
                        });
                      } else {
                        onChooseModel(model.id, group.providerId);
                      }
                      setOpen(false);
                    }}
                  >
                    {model.id}
                  </button>
                ))}
              </div>
            ))
          )}
      </AttachedMenu>
    </span>
  );
}


/* ───────────────────────────── Vibecoding 控制条 ───────────────────────────── */

export interface VibeControlsProps {
  modelLabel: string;
  modelGroups: ModelGroup[] | null;
  /** 智能体目录（内置 + 外部 CLI）：与输入区菜单一致。 */
  agents?: AgentSummary[];
  onChooseAgent?: (agentId: string) => void;
  onChooseAgentModel?: (agentId: string, modelId: string) => void;
  onChooseModel: (modelId: string, providerId: string) => void;
  effortOptions: string[];
  reasoningEffort: string;
  onReasoningEffortChange: (value: string) => void;
  effortLabel: (value: string) => string;
  effortStatus?: "loading" | "ready" | "unsupported" | "error";
  effortError?: string;
  retryEffort?: () => void;
  chatBuildMode: "build" | "plan";
  onToggleBuildMode: () => void;
  workspaces: WorkspaceRecord[];
  activeWorkspaceId: string | null;
  onSelectWorkspace: (id: string) => void;
  onAddWorkspace: () => void;
  /** 选择附件后插入当前输入草稿。 */
  onAttach: () => void;
  /** 会话级「浏览器控制」开关（关闭时 browser_* 工具对模型不可见）。 */
  browserControl: boolean;
  onToggleBrowserControl: () => void;
  /** 工作区「更多」：打开详细工作区面板（WorkspacePanel）。 */
  onOpenWorkspacePanel?: () => void;
  /** 权限快照与切换（Vibecoding 控制条与 Composer 共用同一套四档模式）。 */
  permSummary?: PermissionsState | null;
  onPermissionChange?: (next: PermissionsState) => void;
  permissionLabel?: (state: PermissionsState) => string;
  onOpenSettings?: (section?: string) => void;
  compact?: boolean;
}

export function VibeControls(props: VibeControlsProps): React.JSX.Element {
  return (
    <span style={styles.controls} data-testid="vibe-controls">
      <PlusControl {...props} />
      <VibeModelChip modelLabel={props.modelLabel} modelGroups={props.modelGroups} agents={props.agents} onChooseAgent={props.onChooseAgent} onChooseAgentModel={props.onChooseAgentModel} onChooseModel={props.onChooseModel} onOpenSettings={props.onOpenSettings} compact={props.compact} />
      {props.effortStatus === "loading" || props.effortStatus === "error" || props.effortOptions.length > 0 ? <EffortControl {...props} /> : null}
      <ModeControl chatBuildMode={props.chatBuildMode} onToggleBuildMode={props.onToggleBuildMode} compact={props.compact} />
      {props.permSummary && props.onPermissionChange && props.permissionLabel ? (
        <VibePermissionChip
          permSummary={props.permSummary}
          permissionLabel={props.permissionLabel}
          onPermissionChange={props.onPermissionChange}
          onOpenSettings={props.onOpenSettings}
          compact={props.compact}
        />
      ) : null}
    </span>
  );
}

/**
 * Vibecoding 的权限胶囊：与 Composer 的权限 chip 同一份数据、同一套 PERMISSION_MODE_META，
 * 四档模式（完全放行/自动/手动/自定义）直接保存。之前 Vibe 控制条没有它，「权限: 完全放行」
 * 只是 Composer 里的展示，用户无法调整。
 */
function VibePermissionChip({
  permSummary,
  permissionLabel,
  onPermissionChange,
  onOpenSettings,
  compact,
}: {
  permSummary: PermissionsState;
  permissionLabel: (state: PermissionsState) => string;
  onPermissionChange: (next: PermissionsState) => void;
  onOpenSettings?: (section?: string) => void;
  compact?: boolean;
}): React.JSX.Element {
  const tr = useT();
  const [open, setOpen] = React.useState(false);
  const trigger = useAttachedTrigger("vibe-permission-chip", open, setOpen);
  return (
    <span style={styles.modelChipWrap}>
      <button
        ref={trigger.triggerRef}
        type="button"
        className={trigger.triggerClass}
        style={{ ...styles.controlChip, ...(compact ? styles.controlChipCompact : null) }}
        title={tr("composer.permChipTitle")}
        aria-label={tr("composer.permChipTitle")}
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="vibe-permission-chip"
        data-popover-trigger
        onClick={() => setOpen(!open)}
      >
        <Icon name="check" size={11} style={styles.modelChipIcon} />
        <StableWidthLabel
          current={permissionLabel(permSummary)}
          maxWidth={CHIP_LABEL_MAX_WIDTH}
          triggerSelector='[data-testid="vibe-permission-chip"]'
          style={styles.controlChipText}
        />
      </button>
      <AttachedMenu
        anchorRef={trigger.triggerRef}
        open={open}
        onClose={() => setOpen(false)}
        onPlacementChange={trigger.onPlacementChange}
        minWidth={260}
      >
        <div style={styles.modelGroupHead}>{tr("composer.permMenuTitle")}</div>
        {PERMISSION_MODE_META.map((item) => {
          const active = permSummary.permissions.mode === item.mode;
          return (
            <button
              key={item.mode}
              type="button"
              role="menuitemradio"
              aria-checked={active}
              className="perm-mode"
              style={styles.modelItem}
              title={tr(`composer.permMode.${item.mode}.desc`)}
              onClick={() => {
                onPermissionChange({
                  ...permSummary,
                  permissions: applyPermissionMode(permSummary.permissions, item.mode),
                });
                setOpen(false);
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                {active ? <Icon name="check" size={11} /> : null}
                <span>{tr(`composer.permMode.${item.mode}.label`)}</span>
              </span>
              <span style={{ fontSize: 11, opacity: 0.65, paddingLeft: active ? 17 : 0 }}>
                {tr(`composer.permMode.${item.mode}.desc`)}
              </span>
            </button>
          );
        })}
        <div style={{ fontSize: 11, opacity: 0.6, padding: "6px 8px" }}>{tr("composer.permModeCustomHint")}</div>
        {onOpenSettings ? (
          <button
            type="button"
            className="model-item"
            style={styles.modelItem}
            onClick={() => {
              setOpen(false);
              onOpenSettings("permissions");
            }}
          >
            {tr("composer.permOpenFull")}
          </button>
        ) : null}
      </AttachedMenu>
    </span>
  );
}

/**
 * 会话级「浏览器控制」开关胶囊：新标签页（工作区同行）与会话页发送栏共用同一实现
 * （用户 m06280 ⑥：开启会话后开关消失——会话页必须也渲染它）。
 */
export function VibeBrowserChip({
  browserControl,
  onToggleBrowserControl,
}: Pick<VibeControlsProps, "browserControl" | "onToggleBrowserControl">): React.JSX.Element {
  const tr = useT();
  return (
    <button
      type="button"
      style={{ ...styles.vibeBrowserChip, ...(browserControl ? styles.vibeBrowserChipOn : null) }}
      title={tr("composer.browserControlHint")}
      aria-pressed={browserControl}
      aria-label={browserControl ? tr("composer.browserControlOn") : tr("composer.browserControl")}
      data-testid="vibe-browser-chip"
      onClick={onToggleBrowserControl}
    >
      <Icon name="globe" size={11} style={{ marginRight: 4 }} />
      {tr("composer.browserControl")}
    </button>
  );
}

/** 输入框下方的工作区选择按钮（Vibecoding 页）：展开已有工作区 + 最下面「添加工作区」。 */
export function VibeWorkspacePicker({
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onAddWorkspace,
  onOpenWorkspacePanel,
}: Pick<VibeControlsProps, "workspaces" | "activeWorkspaceId" | "onSelectWorkspace" | "onAddWorkspace" | "onOpenWorkspacePanel">): React.JSX.Element {
  const tr = useT();
  const [open, setOpen] = React.useState(false);
  const trigger = useAttachedTrigger("vibe-workspace-picker", open, setOpen);
  const active = workspaces.find((item) => item.id === activeWorkspaceId) ?? null;
  return (
    <span style={styles.menuWrap}>
      <button
        ref={trigger.triggerRef}
        type="button"
        className={trigger.triggerClass}
        style={styles.workspacePickChip}
        data-popover-trigger
        title={active ? tr("browser.vibe.workspaceCurrent", { name: active.name }) : tr("browser.vibe.workspaceChoose")}
        aria-label={tr("browser.vibe.workspaceChoose")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        data-testid="vibe-workspace-picker"
      >
        <Icon name="folder" size={11} style={{ marginRight: 4 }} />
        {(() => {
          const current = active ? active.name : tr("browser.vibe.workspaceChoose");
          return (
            <StableWidthLabel
              current={current}
              maxWidth={WORKSPACE_LABEL_MAX_WIDTH}
              triggerSelector='[data-testid="vibe-workspace-picker"]'
              style={styles.workspacePickText}
            />
          );
        })()}
        <Icon name="chevron-down" size={10} style={{ marginLeft: 3, opacity: 0.65 }} />
      </button>
      <AttachedMenu
        anchorRef={trigger.triggerRef}
        open={open}
        onClose={() => setOpen(false)}
        onPlacementChange={trigger.onPlacementChange}
        minWidth={220}
      >
          <div style={styles.menuTitle}>{tr("browser.vibe.workspaceMenuTitle")}</div>
          {workspaces.map((workspace) => (
            <button
              key={workspace.id}
              type="button"
              style={styles.menuItem}
              title={workspace.root}
              onClick={() => {
                onSelectWorkspace(workspace.id);
                setOpen(false);
              }}
            >
              <Icon name={workspace.id === activeWorkspaceId ? "check" : "folder"} size={12} style={styles.menuItemIcon} />
              <span style={styles.menuItemText}>{workspace.name}</span>
            </button>
          ))}
          <div style={styles.menuDivider} />
          <button
            type="button"
            style={styles.menuItem}
            onClick={() => {
              setOpen(false);
              onAddWorkspace();
            }}
            data-testid="vibe-workspace-picker-add"
          >
            <Icon name="workspace-add" size={12} style={styles.menuItemIcon} />
            <span style={styles.menuItemText}>{tr("chat.addWorkspace")}</span>
          </button>
          <button
            type="button"
            style={styles.menuItem}
            onClick={() => {
              setOpen(false);
              onOpenWorkspacePanel?.();
            }}
            data-testid="vibe-workspace-picker-more"
          >
            <Icon name="more" size={12} style={styles.menuItemIcon} />
            <span style={styles.menuItemText}>{tr("browser.vibe.workspaceMore")}</span>
          </button>
      </AttachedMenu>
    </span>
  );
}

/**
 * 圆形「+」：与右侧会话输入区同款（Composer.plusBtn）；菜单 = 工作区（切换/选择文件夹）
 * + 更多操作（附件、会话级「浏览器控制」开关）。附件不再是独立按钮，统一折叠进这里。
 */
function PlusControl({
  workspaces,
  activeWorkspaceId,
  onSelectWorkspace,
  onAddWorkspace,
  onAttach,
}: VibeControlsProps): React.JSX.Element {
  const tr = useT();
  const [open, setOpen] = React.useState(false);
  const trigger = useAttachedTrigger("vibe-workspace-menu", open, setOpen);
  const active = workspaces.find((item) => item.id === activeWorkspaceId) ?? null;
  return (
    <span style={styles.menuWrap}>
      <button
        ref={trigger.triggerRef}
        type="button"
        className={`composer-plus vibe-plus ${trigger.triggerClass}`}
        style={styles.vibePlusBtn}
        data-popover-trigger
        title={active ? tr("browser.vibe.workspaceCurrent", { name: active.name }) : tr("browser.vibe.workspaceChoose")}
        aria-label={tr("browser.vibe.workspaceChoose")}
        onClick={() => setOpen(!open)}
        data-testid="vibe-plus"
      >
        <Icon name="plus" size={14} />
      </button>
      <AttachedMenu
        anchorRef={trigger.triggerRef}
        open={open}
        onClose={() => setOpen(false)}
        onPlacementChange={trigger.onPlacementChange}
        minWidth={220}
      >
          <div style={styles.menuTitle}>{tr("browser.vibe.workspaceMenuTitle")}</div>
          {workspaces.length === 0 ? <div style={styles.menuEmpty}>{tr("browser.vibe.workspaceEmpty")}</div> : null}
          {workspaces.map((workspace) => (
            <button
              key={workspace.id}
              type="button"
              style={styles.menuItem}
              title={workspace.root}
              onClick={() => {
                onSelectWorkspace(workspace.id);
                setOpen(false);
              }}
            >
              <Icon name={workspace.id === activeWorkspaceId ? "check" : "folder"} size={12} style={styles.menuItemIcon} />
              <span style={styles.menuItemText}>{workspace.name}</span>
            </button>
          ))}
          <button
            type="button"
            style={styles.menuItem}
            onClick={() => {
              setOpen(false);
              onAddWorkspace();
            }}
            data-testid="vibe-workspace-add"
          >
            <Icon name="folder" size={12} style={styles.menuItemIcon} />
            <span style={styles.menuItemText}>{tr("browser.vibe.workspaceAdd")}</span>
          </button>
          <div style={styles.menuDivider} />
          <div style={styles.menuTitle}>{tr("composer.moreActions")}</div>
          <button
            type="button"
            style={styles.menuItem}
            onClick={() => {
              setOpen(false);
              onAttach();
            }}
            data-testid="vibe-attach"
          >
            <Icon name="paperclip" size={12} style={styles.menuItemIcon} />
            <span style={styles.menuItemText}>{tr("composer.attachLabel")}</span>
          </button>
      </AttachedMenu>
    </span>
  );
}
function EffortControl({
  effortOptions,
  reasoningEffort,
  onReasoningEffortChange,
  effortLabel,
  effortStatus = "ready",
  effortError = "",
  retryEffort,
  compact,
}: VibeControlsProps): React.JSX.Element {
  const tr = useT();
  const chipStyle = { ...styles.controlChip, ...(compact ? styles.controlChipCompact : null), width: "auto", minWidth: 0 };
  if (effortStatus === "loading") {
    return (
      <span role="status" aria-label={tr("composer.effortLoading")} title={tr("composer.effortLoading")} style={{ ...chipStyle, opacity: 0.68 }} data-testid="vibe-effort-loading">
        <Icon name="bolt" size={11} />
        <span style={{ whiteSpace: "nowrap" }}>{tr("composer.effortLoading")}</span>
      </span>
    );
  }
  if (effortStatus === "error") {
    const reason = effortError || tr("composer.effortNoDetail");
    return (
      <button
        type="button"
        className="vibe-select-trigger"
        style={chipStyle}
        title={tr("composer.effortUnavailable", { reason })}
        aria-label={tr("composer.effortUnavailable", { reason })}
        disabled={!retryEffort}
        onClick={retryEffort}
        data-testid="vibe-effort-retry"
      >
        <Icon name="bolt" size={11} />
        <span style={{ whiteSpace: "nowrap" }}>{tr("composer.effortRetry")}</span>
      </button>
    );
  }
  return (
    <ConnectedSelect
      ariaLabel={tr("browser.vibe.effortTitle")}
      title={tr("browser.vibe.effortTitle")}
      value={reasoningEffort}
      onChange={onReasoningEffortChange}
      options={["", ...effortOptions].map((value) => ({ value, label: effortLabel(value) }))}
      triggerLeading={<Icon name="bolt" size={11} />}
      triggerClassName="vibe-select-trigger"
      centered
      style={{ ...styles.controlChip, ...(compact ? styles.controlChipCompact : null), width: "auto", minWidth: 0 }}
      testId="vibe-effort-chip"
    />
  );
}

function ModeControl({
  chatBuildMode,
  onToggleBuildMode,
  compact,
}: {
  chatBuildMode: "build" | "plan";
  onToggleBuildMode: () => void;
  compact?: boolean;
}): React.JSX.Element {
  const tr = useT();
  const isPlan = chatBuildMode === "plan";
  return (
    <button
      type="button"
      style={{ ...styles.controlChip, ...(compact ? styles.controlChipCompact : null) }}
      title={tr("browser.vibe.modeTitle", { mode: isPlan ? tr("browser.vibe.modePlan") : tr("browser.vibe.modeBuild") })}
      onClick={onToggleBuildMode}
      data-testid="vibe-mode-chip"
    >
      <Icon name={isPlan ? "notes" : "bolt"} size={11} />
      <StableWidthLabel
        current={isPlan ? tr("browser.vibe.modePlan") : tr("browser.vibe.modeBuild")}
        maxWidth={CHIP_LABEL_MAX_WIDTH}
        triggerSelector='[data-testid="vibe-mode-chip"]'
        style={styles.controlChipText}
      />
    </button>
  );
}
