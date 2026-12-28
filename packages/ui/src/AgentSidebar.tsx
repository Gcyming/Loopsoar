/**
 * Agent 侧栏外壳（从 App 抽出）：侧栏头部（复制会话 / Agent 名 / 收起 / 小窗化）+
 * 工作区条 + 会话切换条（含会话历史下拉与删除）+ 插槽 children（消息列表 / 终端 / 输入区）。
 *
 * 两态（由 App 通过 preferences.sidebarMode 持久化，组件只受控渲染）：
 *   · docked    常驻右侧（默认）；根节点 data-mode="docked"
 *   · collapsed 收起为 48px 竖条，只显示右上角的星标开关方块（点开即展开）；内容**不卸载**，
 *               用 opacity 淡出 + 指针禁用，宽度与透明度同步过渡 → 展开时布局不跳变
 * 小窗化不是布局状态，而是 onModeChange("float") 发出的「打开独立 Agent 窗口」动作。
 *
 * 宽度所有权（避免「收起/展开位置反逻辑」）：
 *   · 外层 wrapper（App.tsx）拥有唯一可过渡的 width；本组件根节点恒为 width:100% 跟随父级，
 *     这样收起/展开时是父级裁切窗口在动，而不是组件内部宽度和父级各动一套（会被父级瞬间裁掉）。
 *   · 内容 `.agent-sidebar-inner` 固定为展开态基准宽度（`width` prop）并用 margin-left:auto 钉右缘：
 *     宽度变窄时裁掉左侧、内容不重排（slime 的不变式：右边栏始终钉住窗口右缘）。
 *   · 收起/展开开关 `.sidebar-toggle` 绝对定位在右上角，两态共用同一元素：
 *     收起 = 32×32 方块（仅星标）；展开 = 长方形（星标左移 + 右侧渐入收起箭头），
 *     宽度过渡时右缘固定，所以动作只有「向右展开 / 向左收起」一个方向。
 *
 * 约定类名（V1 主题任务按此写 CSS，组件只提供结构与内联骨架）：
 *   `.agent-sidebar[data-mode="docked|collapsed"]`、`.agent-sidebar.is-collapsed`、
 *   `.agent-sidebar-inner`、`.agent-sidebar-content`、`.sidebar-toggle`、`.sidebar-mode-btn`
 *
 * 纯展示 + 受控 props：所有业务动作（切换会话、新建、删除、复制、打开工作区面板、模式切换）由 App 实现；
 * 宽度拖拽仍由 App 的 splitter 控制。
 */
import * as React from "react";
import { LAYOUT } from "loopsoar-contracts/layout";
import { BRAND, MOTION, NO_DRAG_REGION, RADIUS } from "./theme.js";
import { Icon } from "./Icon.js";
import { usePopover } from "./popover.js";
import SessionListPanel from "./SessionListPanel.js";
import ErrorBoundary from "./ErrorBoundary.js";
import { getLanguage, useT } from "./i18n.js";
import type { ChatMessage } from "./chatStreamState.js";
import type { SessionMeta, SidebarMode, SidebarModeAction, WorkspaceRecord } from "./types.js";
import { RUN_PHASE_LABEL, type SessionRunMap } from "./sessionRunState.js";
import type { TimelineStep } from "./timeline.js";

export interface AgentSidebarProps {
  /**
   * 内容基准宽度（px）：展开态下会话栏内容的固定宽度（收起/展开过程中不重排）。
   * 传 0 表示铺满父容器（Agent 独立窗口 / mini 模式）。
   */
  width: number;
  /** 侧栏布局：docked 常驻 / collapsed 收起（只有这两态会被持久化）。 */
  mode: SidebarMode;
  /** 模式切换回调：收起/展开写偏好；float 是打开独立窗口的动作（App 负责持久化 + 原生视图宽度重算）。 */
  onModeChange: (mode: SidebarModeAction) => void;
  /** 默认 Agent 名称（状态栏与侧栏头部展示）。 */
  agentLabel: string;
  /** 当前会话消息：仅用于「复制整段会话为 Markdown」。 */
  messages: ChatMessage[];
  /** 会话列表工作区/会话操作（Vibe 内嵌列表与普通下拉共用）。 */
  onNewSessionInWorkspace?: (workspaceId: string) => void;
  onRenameWorkspace?: (workspaceId: string, name: string) => void;
  onRemoveWorkspace?: (workspaceId: string) => void;
  onOpenWorkspaceFolder?: (workspaceId: string) => void;
  sessions: SessionMeta[];
  currentSession: string | null;
  workspaces: WorkspaceRecord[];
  activeWorkspaceId: string | null;
  sessionOpen: boolean;
  /** 点会话 chip：刷新列表并切换下拉开合（App 侧组合两个动作）。 */
  onToggleSession: () => void;
  /** 收起会话历史下拉（usePopover 的点击外部 / dismissAllPopovers 统一收起时机回调）。 */
  onCloseSession: () => void;
  onNewSession: () => void;
  onSwitchSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onRenameSession?: (sessionId: string, title: string) => void;
  onForkSession?: (sessionId: string, keepCount: number) => void;
  onOpenWorkspacePanel: () => void;
  /** 会话列表底部「添加工作区」（原生文件夹选择器 → 新工作区 + 新会话）。 */
  onAddWorkspace?: () => void;
  onNotice: (text: string) => void;
  /** 新标签页/整页会话处于 Vibecoding：会话按钮平滑变成「会话列表」按钮。 */
  vibeMode?: boolean;
  /** 切换当前标签的 搜索/Vibecoding 模式（按标签页隔离，App 持有真正的状态）。 */
  onTabModeChange?: (mode: "search" | "vibe") => void;
  /** 收起态竖条：悬停足够久或点条目后，展开侧栏并打开会话列表。 */
  onExpandFromRail?: () => void;
  /** 外层宽度原子落位后，内容是否已经允许淡入。 */
  contentVisible?: boolean;
  /** 每个会话的运行态（呼吸灯）：会话列表与收起态竖条共用同一份。 */
  sessionRunState?: SessionRunMap;
  /** Agent 独立小窗口内嵌：隐藏「小窗化」这类只属于主窗口的入口。 */
  embeddedInAgentWindow?: boolean;
  /** 消息列表 / 终端抽屉 / 输入区（保留在 App 装配）。 */
  children: React.ReactNode;
}

/** useT 返回的翻译函数类型（组件内传入，避免纯函数直接依赖 hook）。 */
type Translate = (key: string, params?: Record<string, string | number>) => string;

/**
 * 收起态竖条悬停展开后：鼠标离开整个侧栏展开区域多久自动收回 collapsed（几十秒量级）。
 * 比 1s 的悬停展开判定长很多，避免刚展开、鼠标稍一移开就被立刻收起。
 */
const HOVER_LEAVE_COLLAPSE_MS = 20000;
const CONTENT_SWAP_MS = 140;

/** 把当前会话导出为 Markdown（用户/AI 气泡 + 引用式思考过程）。
 *  导出/复制必须使用消息的权威全文（m.text / 完整 think 文本），不得用任何 preview/截断字段。 */
export function conversationToMarkdown(messages: ChatMessage[], tr: Translate): string {
  return messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .map((m) => {
      const who = m.role === "user" ? tr("chat.user") : "Loopsoar";
      const thinkText = (m.timeline ?? [])
        .filter((step): step is Extract<TimelineStep, { kind: "think" }> => step.kind === "think")
        .map((step) => step.text)
        .join("\n");
      const think = thinkText ? `> ${tr("chat.thinkingPrefix")}${thinkText.replace(/\n/g, "\n> ")}\n\n` : "";
      return `### ${who}\n\n${think}${m.text}`;
    })
    .join("\n\n---\n\n");
}

/** 消息区局部兜底：渲染出错时只替换内容区，侧栏/会话切换仍可用。 */
function PanelError({ error, onRetry }: { error: Error; onRetry: () => void }): React.ReactElement {
  return (
    <div style={{ margin: "auto", padding: 24, color: "var(--ls-text-muted)", fontSize: 13, lineHeight: 1.7 }}>
      <div style={{ color: "var(--ls-text)", fontWeight: 600, marginBottom: 6 }}>消息区渲染出错</div>
      <div style={{ marginBottom: 12, wordBreak: "break-word" }}>{error.message}</div>
      <button type="button" className="btn-ghost" onClick={onRetry}>重试</button>
    </div>
  );
}

export default function AgentSidebar({
  width,
  mode,
  onModeChange,
  agentLabel,
  messages,
  sessions,
  currentSession,
  workspaces,
  sessionOpen,
  onToggleSession,
  onCloseSession,
  onNewSession,
  onNewSessionInWorkspace,
  onRenameWorkspace,
  onRemoveWorkspace,
  onOpenWorkspaceFolder,
  onSwitchSession,
  onDeleteSession,
  onRenameSession,
  onForkSession,
  onAddWorkspace,
  onNotice,
  vibeMode = false,
  onTabModeChange,
  onExpandFromRail,
  contentVisible = true,
  sessionRunState,
  embeddedInAgentWindow = false,
  children,
}: AgentSidebarProps): React.JSX.Element {
  const tr = useT();
  const isCollapsed = mode === "collapsed";
  // 会话历史下拉：走全局浮层协调（点击外部 / Esc / 其它浮层打开 / dismissAllPopovers 统一收起）。
  usePopover("app-session", sessionOpen, (next) => {
    if (!next) onCloseSession();
  });
  /** 收起态竖条悬停展开：判定时间刻意放长（1000ms），避免鼠标路过就弹开。 */
  const railTimerRef = React.useRef<number | null>(null);
  const cancelRailExpand = React.useCallback((): void => {
    if (railTimerRef.current !== null) {
      window.clearTimeout(railTimerRef.current);
      railTimerRef.current = null;
    }
  }, []);
  const scheduleRailExpand = React.useCallback((): void => {
    if (railTimerRef.current !== null) return;
    railTimerRef.current = window.setTimeout(() => {
      railTimerRef.current = null;
      hoverExpandedRef.current = true;
      onExpandFromRail?.();
    }, 1000);
  }, [onExpandFromRail]);
  React.useEffect(() => cancelRailExpand, [cancelRailExpand]);

  /**
   * 悬停展开后的自动收起：只有「收起态竖条悬停 1s 触发展开」的这次展开会在鼠标离开
   * 侧栏展开区域后开始计时（几十秒量级），到点仍未回到侧栏内就收回到 collapsed。
   * 手动点开的侧栏不走这条路径；鼠标重新进入侧栏立即取消计时。
   */
  const hoverExpandedRef = React.useRef(false);
  const leaveCollapseTimerRef = React.useRef<number | null>(null);
  const onModeChangeRef = React.useRef(onModeChange);
  onModeChangeRef.current = onModeChange;
  const cancelLeaveCollapse = React.useCallback((): void => {
    if (leaveCollapseTimerRef.current !== null) {
      window.clearTimeout(leaveCollapseTimerRef.current);
      leaveCollapseTimerRef.current = null;
    }
  }, []);
  const clearHoverExpanded = React.useCallback((): void => {
    hoverExpandedRef.current = false;
    cancelLeaveCollapse();
  }, [cancelLeaveCollapse]);
  React.useEffect(() => {
    // 已收起 / 铺满：悬停展开标记与计时都失效。
    if (isCollapsed || width <= 0) clearHoverExpanded();
  }, [isCollapsed, width, clearHoverExpanded]);
  React.useEffect(() => cancelLeaveCollapse, [cancelLeaveCollapse]);
  const scheduleLeaveCollapse = React.useCallback((): void => {
    if (isCollapsed || width <= 0 || !hoverExpandedRef.current) return;
    if (leaveCollapseTimerRef.current !== null) return;
    leaveCollapseTimerRef.current = window.setTimeout(() => {
      leaveCollapseTimerRef.current = null;
      if (!hoverExpandedRef.current) return;
      hoverExpandedRef.current = false;
      onModeChangeRef.current("collapsed");
    }, HOVER_LEAVE_COLLAPSE_MS);
  }, [isCollapsed, width]);
  /**
   * i18n 兜底：词典里还没有侧栏模式 key 时用中/英兜底文案（i18n 任务补 key 后自动切换）。
   * 不直接 tr(key) 是因为缺失 key 会回显 key 本身，界面上会很怪。
   */
  const localized = React.useCallback(
    (key: string, zh: string, en: string): string => {
      const text = tr(key);
      if (text !== key) return text;
      return getLanguage() === "en-US" ? en : zh;
    },
    [tr],
  );

  /** 记住收起前的布局态（expand 时回到 docked，而不是永远 docked）。 */
  const lastExpandedModeRef = React.useRef<SidebarMode>("docked");
  React.useEffect(() => {
    if (mode !== "collapsed") lastExpandedModeRef.current = mode;
  }, [mode]);

  const copyConversation = (): void => {
    const markdown = conversationToMarkdown(messages, tr);
    if (!markdown.trim()) {
      onNotice(tr("chat.copyConversationEmpty"));
      return;
    }
    void navigator.clipboard
      ?.writeText(markdown)
      .then(() => onNotice(tr("chat.copyConversationDone")))
      .catch(() => onNotice(tr("chat.copyFailed")));
  };

  const collapseLabel = localized("chat.sidebarCollapse", "收起会话栏", "Collapse sidebar");
  const expandLabel = localized("chat.sidebarExpand", "展开会话栏", "Expand sidebar");
  const floatLabel = localized("chat.sidebarFloat", "小窗化", "Float sidebar");

  const fill = width <= 0;
  /**
   * 模式（搜索 ↔ Vibecoding）切换时：内容先隐藏，外层宽度过渡完成后再淡入。
   * 为什么需要它：即使 inner 与 wrapper 同曲线变宽，中途宽度仍会让标题/正文在「半宽」下重排一帧；
   * 用户 m06108 仍能截到挤压换行。隐藏内容（而非冻结宽度）既不会出现宽栏窄内容，也不会出现换行帧。
   */
  const [modeSwitching, setModeSwitching] = React.useState(false);
  /** 搜索↔Vibecoding 切换时先藏内容，动画结束再淡入（侧栏宽度动画恢复内容可见）。 */
  const contentMasked = modeSwitching || !contentVisible;
  const prevVibeRef = React.useRef(vibeMode);
  // useLayoutEffect：必须在浏览器绘制前把内容藏起来。若用 useEffect，effect 在首帧 paint 之后才执行，
  // 某些调度时机下第一帧会带着「旧宽度内容 + 新宽度布局」被画出来（用户视频里概率出现的一帧挤压）。
  React.useLayoutEffect(() => {
    if (prevVibeRef.current === vibeMode) return;
    prevVibeRef.current = vibeMode;
    setModeSwitching(true);
    const timer = window.setTimeout(
      () => setModeSwitching(false),
      CONTENT_SWAP_MS,
    );
    return () => window.clearTimeout(timer);
  }, [vibeMode]);
  const rootClassName = `agent-sidebar${isCollapsed ? " is-collapsed" : ""}`;

  return (
    <aside
      className={rootClassName}
      data-mode={mode}
      style={styles.sidebar}
      onMouseEnter={cancelLeaveCollapse}
      onMouseLeave={scheduleLeaveCollapse}
    >
      {/* 收起/展开开关：同一个绝对定位元素在两态间连续变形（右缘钉住窗口右边）。
          收起 = 32×32 圆角方块（仅 Loopsoar 星标）；展开 = 长方形，星标随容器左扩平滑左移，
          右侧让出的空间渐入「收起」箭头。点击方块展开、点击箭头收起，不再有两个分散的按钮。 */}
      {fill ? null : isCollapsed ? (
        <button
          type="button"
          className="sidebar-toggle"
          data-expanded="false"
          style={{ ...styles.toggle, width: 32 }}
          title={expandLabel}
          aria-label={expandLabel}
          aria-expanded={false}
          onClick={() => {
            clearHoverExpanded();
            onModeChange(lastExpandedModeRef.current);
          }}
        >
          <span style={styles.toggleStar} aria-hidden="true">
            <span style={{ ...styles.toggleIconLayer, opacity: vibeMode ? 0 : 1, transform: vibeMode ? "scale(0.78)" : "scale(1)" }}>
              <Icon name="agent" size={16} />
            </span>
            <span
              style={{
                ...styles.toggleIconLayer,
                ...styles.toggleIconLayerOverlay,
                opacity: vibeMode ? 1 : 0,
                transform: vibeMode ? "scale(1)" : "scale(0.78)",
              }}
            >
              <Icon name="list-details" size={16} />
            </span>
          </span>
        </button>
      ) : (
        <div
          className="sidebar-toggle"
          data-expanded="true"
          style={{
            ...styles.toggle,
            width: 86,
            height: 28,
            top: 6,
            padding: "0 2px",
            borderRadius: 999,
            cursor: "default",
            justifyContent: "space-between",
          }}
        >
          <div style={styles.modeSwitch} role="group" aria-label={tr("browser.ntp.modeAria")}>
            <span
              aria-hidden="true"
              style={{ ...styles.modeThumb, transform: `translateX(${vibeMode ? 30 : 0}px)` }}
            />
            <button
              type="button"
              className="sidebar-mode-option"
              style={{ ...styles.modeOption, ...(!vibeMode ? styles.modeOptionActive : null) }}
              aria-pressed={!vibeMode}
              title={tr("browser.ntp.modeSearch")}
              onClick={() => onTabModeChange?.("search")}
            >
              <Icon name="search" size={12} />
            </button>
            <button
              type="button"
              className="sidebar-mode-option"
              style={{ ...styles.modeOption, ...(vibeMode ? styles.modeOptionActive : null) }}
              aria-pressed={vibeMode}
              title={tr("browser.ntp.modeVibe")}
              onClick={() => onTabModeChange?.("vibe")}
            >
              <Icon name="sparkle" size={12} />
            </button>
          </div>
          <button
            type="button"
            className="sidebar-collapse-btn"
            style={styles.collapseBtn}
            title={collapseLabel}
            aria-label={collapseLabel}
            aria-expanded={true}
            onClick={() => {
              clearHoverExpanded();
              onModeChange("collapsed");
            }}
          >
            <Icon name="forward" size={12} />
          </button>
        </div>
      )}

      {/* 收起态简易会话列表：占住原先右侧那条空白竖列；悬停 1s 自动展开侧栏并打开会话列表 */}
      {isCollapsed && !fill ? (
        <div
          className="sidebar-collapsed-rail"
          style={styles.collapsedRail}
          onMouseEnter={scheduleRailExpand}
          onMouseLeave={cancelRailExpand}
          data-testid="sidebar-collapsed-rail"
        >
          {/* 展开按钮与会话列表之间的分隔线：中间实、两端渐隐（用户 2026-11-14）。 */}
          <span className="sidebar-rail-separator" aria-hidden="true" />
          <div style={styles.railSessions}>
            {sessions.slice(0, 9).map((session) => (
              <button
                key={session.id}
                type="button"
                className={`rail-item${session.id === currentSession ? " is-active" : ""}`}
                style={styles.railItem}
                title={`${session.title}${session.preview ? ` · ${session.preview.slice(0, 32)}` : ""}`}
                aria-label={session.title}
                onClick={() => {
                  onSwitchSession(session.id);
                  onExpandFromRail?.();
                }}
                data-testid="rail-session"
              >
                <span style={styles.railAvatar}>{(session.title.trim().charAt(0) || "·").toUpperCase()}</span>
                {(() => {
                  const run = sessionRunState?.[session.id];
                  if (!run) return null;
                  return (
                    <span
                      className="session-run-dot rail-run-dot"
                      data-phase={run.phase}
                      title={RUN_PHASE_LABEL[run.phase]}
                      aria-label={RUN_PHASE_LABEL[run.phase]}
                      data-testid="rail-run-dot"
                    />
                  );
                })()}
              </button>
            ))}
          </div>
          <div style={styles.railSpacer} />
          <button
            type="button"
            className="icon-btn"
            style={styles.railAdd}
            title={tr("chat.newSession")}
            aria-label={tr("chat.newSession")}
            onClick={onNewSession}
            data-testid="rail-new"
          >
            <Icon name="plus" size={13} />
          </button>
        </div>
      ) : null}

      {/* collapsed 态整体 opacity:0 + pointer-events:none（常驻 DOM 不卸载） */}
      <div
        className="agent-sidebar-inner"
        style={{
          ...styles.inner,
          width: "100%",
          // 展开过渡期间内容保持隐藏，宽度到位后再淡入；收起时允许随裁切淡出，结束后停止排版。
          contentVisibility: modeSwitching || !contentVisible ? "hidden" : "visible",
          transform: contentMasked && !isCollapsed ? "translate3d(10px, 0, 0)" : "translate3d(0, 0, 0)",
          transition: contentMasked
            ? "opacity 0ms, transform 0ms"
            : `opacity 150ms ${MOTION.ease}, transform 180ms ${MOTION.ease}`,
          opacity: isCollapsed || contentMasked ? 0 : 1,
          pointerEvents: isCollapsed || contentMasked ? "none" : "auto",
        }}
      >
        <div className="agent-sidebar-content" style={styles.content} aria-hidden={isCollapsed || undefined}>
          <div className="agent-sidebar-header" style={styles.sidebarHeader}>
            {embeddedInAgentWindow ? (
              <span data-popover-trigger style={{ display: "inline-flex" }}>
                <button
                  type="button"
                  className="icon-btn"
                  style={styles.miniSessionToggle}
                  title={tr("chat.sessionListTitle")}
                  aria-label={tr("chat.sessionListTitle")}
                  aria-pressed={sessionOpen}
                  data-testid="agent-mini-session-toggle"
                  onClick={onToggleSession}
                >
                  <Icon name="list-details" size={15} />
                </button>
              </span>
            ) : (
              <>
                <span style={styles.headerLeft}>
                  {vibeMode ? null : (
                    <span data-popover-trigger style={{ display: "inline-flex" }}>
                      <button
                        type="button"
                        className="icon-btn"
                        style={styles.miniSessionToggle}
                        title={tr("chat.sessionListTitle")}
                        aria-label={tr("chat.sessionListTitle")}
                        aria-pressed={sessionOpen}
                        data-testid="agent-sidebar-session-toggle"
                        onClick={onToggleSession}
                      >
                        <Icon name="list-details" size={15} />
                      </button>
                    </span>
                  )}
                </span>
                <span style={styles.sidebarActions}>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: vibeMode ? 0 : 24,
                      opacity: vibeMode ? 0 : 1,
                      overflow: "hidden",
                      transition: `width 240ms ${MOTION.ease}, opacity 180ms ${MOTION.ease}`,
                      pointerEvents: vibeMode ? "none" : "auto",
                    }}
                    aria-hidden={vibeMode || undefined}
                    data-testid="sidebar-copy-slot"
                  >
                    <button type="button" className="icon-btn" title={tr("chat.copyConversationTitle")} onClick={copyConversation}>
                      <Icon name="copy" size={13} />
                    </button>
                  </span>
                  <span
                    style={{
                      display: embeddedInAgentWindow ? "none" : "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      width: vibeMode ? 0 : 26,
                      opacity: vibeMode ? 0 : 1,
                      overflow: "hidden",
                      transition: `width 240ms ${MOTION.ease}, opacity 180ms ${MOTION.ease}`,
                      pointerEvents: vibeMode ? "none" : "auto",
                    }}
                    aria-hidden={vibeMode || embeddedInAgentWindow || undefined}
                    data-testid="sidebar-float-slot"
                  >
                    <button
                      type="button"
                      className="icon-btn sidebar-mode-btn"
                      title={floatLabel}
                      aria-label={floatLabel}
                      aria-pressed={false}
                      onClick={() => onModeChange("float")}
                    >
                      <Icon name="float" size={13} />
                    </button>
                  </span>
                </span>
              </>
            )}
          </div>
          {embeddedInAgentWindow ? (
            <div style={styles.miniBody}>
              <ErrorBoundary
                resetKey={currentSession}
                fallback={(error, reset) => <PanelError error={error} onRetry={reset} />}
              >
                {children}
              </ErrorBoundary>
              {sessionOpen ? (
                <div
                  className="agent-mini-session-overlay"
                  style={styles.miniSessionOverlay}
                  data-popover
                  data-testid="agent-mini-session-list"
                >
                  <SessionListPanel
                    sessions={sessions}
                    workspaces={workspaces}
                    currentSession={currentSession}
                    onSwitchSession={(sessionId) => {
                      onSwitchSession(sessionId);
                      onCloseSession();
                    }}
                    onDeleteSession={onDeleteSession}
                    onRenameSession={onRenameSession}
                    onForkSession={onForkSession}
                    onNewSession={() => {
                      onNewSession();
                      onCloseSession();
                    }}
                    onNewSessionInWorkspace={
                      onNewSessionInWorkspace
                        ? (workspaceId) => {
                            onNewSessionInWorkspace(workspaceId);
                            onCloseSession();
                          }
                        : undefined
                    }
                    onRenameWorkspace={onRenameWorkspace}
                    onRemoveWorkspace={onRemoveWorkspace}
                    onOpenWorkspaceFolder={onOpenWorkspaceFolder}
                    onAddWorkspace={onAddWorkspace}
                    onNotice={onNotice}
                    sessionRunState={sessionRunState}
                    inline
                  />
                </div>
              ) : null}
            </div>
          ) : (
            <>
              {/*
                对话子树**始终挂载**：Vibecoding 只是把它藏起来（display:none）。

                旧实现在 vibeMode 下直接把 children 卸载、换成会话列表；切回搜索模式时
                整条历史要重新挂载并重新解析 Markdown —— 长对话就是「一点就卡」。
                常驻挂载的代价是保留一份 DOM，换来切换零成本（与收起态「不卸载」同一套取舍）。
              */}
              <div
                style={{
                  display: vibeMode ? "none" : "flex",
                  flexDirection: "column",
                  flex: 1,
                  minHeight: 0,
                  minWidth: 0,
                }}
              >
                <ErrorBoundary
                  resetKey={currentSession}
                  fallback={(error, reset) => <PanelError error={error} onRetry={reset} />}
                >
                  {children}
                </ErrorBoundary>
                {sessionOpen ? (
                  <div
                    className="agent-mini-session-overlay"
                    style={styles.sidebarSessionOverlay}
                    data-popover
                    data-testid="agent-sidebar-session-list"
                  >
                    <SessionListPanel
                      sessions={sessions}
                      workspaces={workspaces}
                      currentSession={currentSession}
                      onSwitchSession={(sessionId) => {
                        onSwitchSession(sessionId);
                        onCloseSession();
                      }}
                      onDeleteSession={onDeleteSession}
                      onRenameSession={onRenameSession}
                      onForkSession={onForkSession}
                      onNewSession={() => {
                        onNewSession();
                        onCloseSession();
                      }}
                      onNewSessionInWorkspace={
                        onNewSessionInWorkspace
                          ? (workspaceId) => {
                              onNewSessionInWorkspace(workspaceId);
                              onCloseSession();
                            }
                          : undefined
                      }
                      onRenameWorkspace={onRenameWorkspace}
                      onRemoveWorkspace={onRemoveWorkspace}
                      onOpenWorkspaceFolder={onOpenWorkspaceFolder}
                      onAddWorkspace={onAddWorkspace}
                      onNotice={onNotice}
                      sessionRunState={sessionRunState}
                      inline
                    />
                  </div>
                ) : null}
              </div>
              {/* 会话已移到左侧主页；Vibecoding 下右侧栏就是「会话列表」本身。 */}
              {vibeMode ? (
                <div style={styles.vibeListWrap}>
                  <SessionListPanel
                    sessions={sessions}
                    workspaces={workspaces}
                    currentSession={currentSession}
                    onSwitchSession={onSwitchSession}
                    onDeleteSession={onDeleteSession}
                    onNewSession={onNewSession}
                    onNewSessionInWorkspace={onNewSessionInWorkspace}
                    onRenameWorkspace={onRenameWorkspace}
                    onRemoveWorkspace={onRemoveWorkspace}
                    onOpenWorkspaceFolder={onOpenWorkspaceFolder}
                    onAddWorkspace={onAddWorkspace}
                    onNotice={onNotice}
                    sessionRunState={sessionRunState}
                    inline
                  />
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
    </aside>
  );
}

const styles: Record<string, React.CSSProperties> = {
  sidebar: {
    display: "flex",
    flexDirection: "column",
    position: "relative",
    flexShrink: 0,
    // 宽度由外层 wrapper 唯一拥有（收起/展开靠父级 width 过渡 + overflow 裁切）；
    // 这里恒为 100%，不能再自己再动一套 width（父级会瞬间裁掉，动画就看不见了）。
    width: "100%",
    minWidth: 0,
    overflow: "hidden",
    boxSizing: "border-box",
    // 会话栏这一竖行与第二行网址工具条同底色（BRAND.inkRaised = --ls-surface-raised），
    // 两行拼成同一块抬高的面；地址栏胶囊则用更暗的 ink 内凹其中。
    borderLeft: "none",
    background: BRAND.inkRaised,
    // 只过渡颜色类属性：width 由父级驱动，不能在本节点再过渡（否则每一帧都落后于父级）
    transition: `opacity ${MOTION.sidebarDuration} ${MOTION.ease}, border-radius ${MOTION.sidebarDuration} ${MOTION.ease}, box-shadow ${MOTION.sidebarDuration} ${MOTION.ease}`,
  },
  inner: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    // 内容固定为展开态宽度（由 width prop 内联），收起过程中由父级 overflow 裁掉左侧：
    // 文字不重排、不换行，展开时也不会出现「先挤扁再撑开」的跳变。
    minWidth: 0,
    marginLeft: "auto",
    transition: `opacity ${MOTION.sidebarDuration} ${MOTION.ease}`,
  },
  content: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    position: "relative",
  },
  /**
   * 收起/展开开关：两态共用的绝对定位元素。右缘固定（right:8），宽度 32↔62 变化时
   * 容器只会向左生长，所以视觉动作始终是「向右展开 / 向左收起」一个方向。
   * 星标绝对 left:8 会随容器左缘一起左移；收起箭头绝对 right:8，在腾出的右半边渐入。
   */
  toggle: {
    position: "absolute",
    top: 8,
    right: 8,
    zIndex: 3,
    display: "flex",
    alignItems: "center",
    height: 32,
    padding: 0,
    border: "none",
    borderRadius: RADIUS.sm,
    cursor: "pointer",
    overflow: "hidden",
    ...NO_DRAG_REGION,
    // 底/字色由 index.html 的 .sidebar-toggle 规则提供（内联 background 会压过 hover 反馈）
    transition: `width ${MOTION.sidebarDuration} ${MOTION.ease}`,
  },
  toggleStar: {
    position: "absolute",
    left: 8,
    top: 0,
    bottom: 0,
    display: "inline-flex",
    alignItems: "center",
  },
  /** 星标/列表图标双层：同尺寸、同位置交叉淡入 + 轻微缩放（平滑衔接，不跳变）。 */
  toggleIconLayer: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 16,
    height: 32,
    transition: `opacity 200ms ${MOTION.ease}, transform 200ms ${MOTION.ease}`,
  },
  toggleIconLayerOverlay: {
    position: "absolute",
    left: 0,
    top: 0,
    width: 16,
    height: 32,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  },
  toggleChevron: {
    position: "absolute",
    right: 8,
    top: 0,
    bottom: 0,
    display: "inline-flex",
    alignItems: "center",
    transition: `opacity 160ms ${MOTION.ease}`,
  },
  vibeListWrap: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column", padding: "2px 12px 12px" },
  /** 小窗头部：只留一个会话列表图标（点击展开/收起浮层列表）。 */
  miniSessionToggle: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 26,
    height: 26,
    borderRadius: RADIUS.sm,
  },
  /** 小窗内容区：对话常驻，会话列表以浮层覆盖（不转换界面）。 */
  miniBody: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
  },
  /** 小窗会话列表浮层：从头部下方展开，覆盖在对话之上；点外部/Esc/再点图标收起。 */
  miniSessionOverlay: {
    position: "absolute",
    left: 8,
    right: 8,
    // 高度固定为小窗内容区（实时）的约 1/4；窄窗再压一个 120px 下限，避免搜索框都放不下。
    height: "max(25%, 120px)",
    zIndex: 40,
    top: 52,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    padding: 8,
    background: BRAND.inkPanel,
    border: `1px solid ${BRAND.border}`,
    borderRadius: RADIUS.lg,
    // 用户 2026-11-14：展开列表四周的深色投影「黑不溜秋」，去掉；保留边框区分层次。
    overflow: "hidden",
  },
  /** 头部左侧：会话列表图标 + 标题。 */
  headerLeft: { display: "inline-flex", alignItems: "center", gap: 6, minWidth: 0 },
  /** 搜索页侧栏的会话列表浮层：从头部下方展开，覆盖部分对话（与悬浮窗同一套列表）。 */
  sidebarSessionOverlay: {
    position: "absolute",
    left: 8,
    right: 8,
    height: "min(420px, 55%)",
    zIndex: 40,
    top: 52,
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    padding: 8,
    background: BRAND.inkPanel,
    border: `1px solid ${BRAND.border}`,
    borderRadius: RADIUS.lg,
    // 用户 2026-11-14：去掉四周深色投影（影响观感），保留边框。
    overflow: "hidden",
  },
  sidebarHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    // 纵向拉长到与第二行网址工具条同高：会话栏头部按钮与网页工具条处在同一横带，
    // 不再缩在列顶，顶部的「两块面」因此连成一条。
    height: LAYOUT.TOP_BAR_HEIGHT,
    // 右侧留出绝对定位的收起/展开开关宽度（62px + 右缘 8px + 间距 8px），按钮不会互相压住。
    padding: "0 104px 0 12px",
    fontWeight: 600,
    fontSize: 13,
    color: BRAND.linen,
  },
  sidebarTitle: { display: "inline-flex", alignItems: "center" },
  modeSwitch: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    flex: 1,
    height: "100%",
    gap: 0,
    padding: 0,
    borderRadius: 999,
    background: "transparent",
    overflow: "hidden",
  },
  /** 滑块：在两个 30px 选项之间平移，避免切换时背景直接闪变。 */
  modeThumb: {
    position: "absolute",
    left: 0,
    top: 0,
    width: 30,
    height: "100%",
    borderRadius: 999,
    background: "var(--ls-accent, #c8763c)",
    boxShadow: "0 0 10px rgba(200,118,60,0.38)",
    transition: `transform 220ms ${MOTION.ease}`,
    pointerEvents: "none",
  },
  modeOption: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 30,
    height: "100%",
    padding: 0,
    lineHeight: 0,
    flex: "0 0 auto",
    border: "none",
    borderRadius: 999,
    position: "relative",
    zIndex: 1,
    background: "transparent",
    color: BRAND.linenFaint,
    cursor: "pointer",
    transition: "color 160ms ease",
  },
  modeOptionActive: {
    color: "#fff",
  },
  collapseBtn: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 22,
    height: "100%",
    padding: 0,
    border: "none",
    borderRadius: 6,
    background: "transparent",
    color: BRAND.linenFaint,
    cursor: "pointer",
  },
  sidebarAgent: { fontSize: 11, color: BRAND.linenFaint, fontWeight: 400 },
  sidebarActions: { display: "inline-flex", alignItems: "center", gap: 6 },
  workspaceBar: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    padding: "0 12px 4px",
  },
  workspaceChip: { flex: 1, minWidth: 0, justifyContent: "flex-start", fontSize: 12 },
  workspaceChipName: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    height: 24,
    padding: "0 8px",
    borderRadius: 12,
    border: `1px solid ${BRAND.border}`,
    background: "transparent",
    color: BRAND.linenMuted,
    fontSize: 11,
    cursor: "pointer",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  chipCompact: { width: 24, padding: 0, justifyContent: "center" },
  sessionBar: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: 4,
    padding: "4px 10px 8px",
    // 减噪：会话条不再用边框分隔，靠留白区分
  },
  anchor: { position: "relative", display: "inline-flex" },

  chipDual: { position: "relative", display: "inline-flex", alignItems: "center", minWidth: 90, minHeight: 16 },
  chipLayer: { display: "inline-flex", alignItems: "center", transition: `opacity 180ms ${MOTION.ease}`, pointerEvents: "none" },
  chipLayerOverlay: { position: "absolute", left: 0, top: 0, bottom: 0, right: 0, justifyContent: "flex-start" },
  collapsedRail: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    width: LAYOUT.SIDEBAR_COLLAPSED_WIDTH,
    zIndex: 2,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    // 分隔线上边界与网页内容区上边界齐平：窗口 y=96（标题栏 40 + 工具条 48 + 网页留白 8）→ 竖条内 56px；
    // 会话按钮从分隔线下方 9px 开始（56 + 1 + 9 = 66），避免与分隔线贴在一起（用户 2026-11-14）。
    padding: "66px 0 8px",
    boxSizing: "border-box",
    gap: 4,
  },
  railSpacer: { flex: 1 },
  railSessions: { display: "flex", flexDirection: "column", alignItems: "center", gap: 4, minHeight: 0, overflow: "hidden" },
  railItem: {
    width: 30,
    height: 30,
    flex: "none",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    // 用户 2026-11-14：不要再画框/加底色，只保留 hover 与选中高亮。
    // 注意：底色与文字色必须交给 index.html 的 .rail-item 规则 —— 内联样式优先级更高，
    // 一旦在这里写 background/color，:hover 就被压掉（曾导致悬浮无反馈）。
    border: "none",
    cursor: "pointer",
    padding: 0,
  },
  railItemActive: { color: BRAND.ochreHover },
  railAvatar: { fontSize: 12, fontWeight: 700, lineHeight: 1 },
  railAdd: {
    width: 30,
    height: 30,
    flex: "none",
    marginTop: 4,
  },

  sessionRow: { display: "flex", alignItems: "center", gap: 2 },
  sessionItem: {
    flex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    padding: "6px 8px",
    borderRadius: 7,
    border: "none",
    background: "transparent",
    color: BRAND.linenMuted,
    fontSize: 12,
    cursor: "pointer",
    textAlign: "left",
    minWidth: 0,
  },
  sessionTitle: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  sessionMeta: { fontSize: 10, color: BRAND.linenFaint, flexShrink: 0 },
};
