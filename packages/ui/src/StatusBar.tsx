/**
 * 底部状态栏（从 App 抽出）：shell 启动状态 / Agent 名 / 供应商-模型 / 当前地址 / 更新入口 / 终端开关。
 *
 * 更新 chip 自己订阅 update:state，避免把高频进度事件抬到 App 组合根；
 * 其余展示数据由 App 传入，终端按钮只回调开合。
 * 高度取契约常量 LAYOUT.STATUS_BAR_HEIGHT（UI 不硬编码尺寸）。
 */
import * as React from "react";
import { LAYOUT } from "loopsoar-contracts/layout";
import { BRAND } from "./theme.js";
import { Icon } from "./Icon.js";
import { useT } from "./i18n.js";
import type { LoopsoarAPI, UpdateInfoView } from "./types.js";

export interface StatusBarProps {
  api: LoopsoarAPI | null;
  /** shell 启动状态（boot?.status）；未取到前为 undefined。 */
  shellStatus?: string;
  agentLabel: string;
  providerLabel: string;
  currentUrl: string;
  /** 当前模式：状态栏左侧显示 Build/Plan 模式提示（用户 m02010：从输入框下方挪到底部状态栏）。 */
  mode: "build" | "plan";
  terminalOpen: boolean;
  onToggleTerminal: () => void;
  /** 底部开发者工具面板是否打开（按钮在终端按钮左侧）。 */
  devtoolsOpen: boolean;
  onToggleDevtools: () => void;
  /** 点击更新提示：打开「设置 → 关于」查看进度或执行安装。 */
  onOpenUpdate?: () => void;
}

function updateChipInfo(
  update: UpdateInfoView | null,
  tr: (key: string, params?: Record<string, string | number>) => string,
): { label: string; title: string; icon: string; tone: "normal" | "ready" | "error" } | null {
  if (!update) return null;
  if (update.errorStage === "install" && update.errorCode === "blocked") {
    return { label: tr("status.update.blocked"), title: tr("status.update.retry"), icon: "warning", tone: "error" };
  }
  if (update.state === "downloaded" && update.error) {
    return { label: tr("status.update.failed"), title: tr("status.update.retry"), icon: "warning", tone: "error" };
  }
  switch (update.state) {
    case "available":
      return {
        label: tr("status.update.available", { version: update.version ?? "" }),
        title: tr("status.update.available", { version: update.version ?? "" }),
        icon: "refresh",
        tone: "ready",
      };
    case "downloading":
      return {
        label: tr("status.update.downloading", { percent: Math.round(update.percent ?? 0) }),
        title: tr("status.update.downloading", { percent: Math.round(update.percent ?? 0) }),
        icon: "download",
        tone: "normal",
      };
    case "cancelling":
      return {
        label: tr("status.update.cancelling"),
        title: tr("status.update.cancelling"),
        icon: "spinner",
        tone: "normal",
      };
    case "downloaded":
      return {
        label: tr("status.update.downloaded", { version: update.version ?? "" }),
        title: tr("status.update.downloaded", { version: update.version ?? "" }),
        icon: "download",
        tone: "ready",
      };
    case "installing":
      return {
        label: tr("status.update.installing"),
        title: tr("status.update.installing"),
        icon: "spinner",
        tone: "normal",
      };
    case "error":
      return { label: tr("status.update.failed"), title: tr("status.update.retry"), icon: "warning", tone: "error" };
    default:
      return null;
  }
}

export default function StatusBar({
  api,
  shellStatus,
  agentLabel,
  providerLabel,
  currentUrl,
  mode,
  terminalOpen,
  onToggleTerminal,
  devtoolsOpen,
  onToggleDevtools,
  onOpenUpdate,
}: StatusBarProps): React.JSX.Element {
  const tr = useT();
  const [update, setUpdate] = React.useState<UpdateInfoView | null>(null);
  React.useEffect(() => {
    if (!api) {
      setUpdate(null);
      return;
    }
    let alive = true;
    void api.update.status().then((value) => {
      if (alive) setUpdate(value);
    }).catch(() => undefined);
    const off = api.on("update:state", (payload) => {
      if (alive) setUpdate(payload as UpdateInfoView);
    });
    return () => {
      alive = false;
      off();
    };
  }, [api]);
  const modeHintKey = mode === "plan" ? "composer.planFoot" : "composer.buildFoot";
  const updateChip = updateChipInfo(update, tr);
  return (
    <footer style={{ ...styles.statusBar, height: LAYOUT.STATUS_BAR_HEIGHT }}>
      <span className="status-mode" data-mode={mode} style={{ ...styles.statusItem, ...styles.modeItem }} title={tr(modeHintKey)}>
        <Icon name={mode === "plan" ? "notes" : "bolt"} size={11} />
        <span style={styles.modeText}>{tr(modeHintKey)}</span>
      </span>
      <span style={styles.statusItem}>
        <span className="live-dot" style={styles.liveDot} />
        shell: {shellStatus ?? "—"}
      </span>
      <span style={styles.statusItem}>agent: {agentLabel}</span>
      <span style={styles.statusItem}>{providerLabel}</span>
      <span style={{ ...styles.statusItem, ...styles.statusUrl }}>{currentUrl || "about:start"}</span>
      <span style={styles.bottomActions}>
      {updateChip ? (
        <button
          type="button"
          className="chip"
          style={{
            ...styles.chip,
            ...styles.updateChip,
            ...(updateChip.tone === "ready" ? styles.updateChipReady : {}),
            ...(updateChip.tone === "error" ? styles.updateChipError : {}),
          }}
          title={updateChip.title}
          aria-label={updateChip.title}
          data-testid="status-update"
          data-state={update?.state}
          disabled={!onOpenUpdate}
          onClick={onOpenUpdate}
        >
          <Icon name={updateChip.icon} size={11} />
          <span style={styles.updateChipText}>{updateChip.label}</span>
        </button>
      ) : null}
      <button
        type="button"
        className="chip"
        style={{ ...styles.chip, ...styles.devtoolsToggle, ...(devtoolsOpen ? styles.terminalToggleOpen : {}) }}
        title={tr("browser.devtoolsToggle")}
        aria-label={tr("browser.devtoolsToggle")}
        aria-pressed={devtoolsOpen}
        data-testid="status-devtools"
        onClick={onToggleDevtools}
      >
        <Icon name="devtools" size={13} />
        <span>{tr("browser.devtoolsLabel")}</span>
      </button>
      <button
        type="button"
        className="chip"
        style={{ ...styles.chip, ...styles.terminalToggle, ...(terminalOpen ? styles.terminalToggleOpen : {}) }}
        title={terminalOpen ? tr("browser.terminalToggleOpen") : tr("browser.terminalToggleClose")}
        aria-label={terminalOpen ? tr("browser.terminalToggleAriaOpen") : tr("browser.terminalToggleAriaClose")}
        aria-pressed={terminalOpen}
        onClick={onToggleTerminal}
      >
        <Icon name="terminal" size={12} />
        {tr("browser.terminalToggleLabel")}
      </button>
      </span>
    </footer>
  );
}

const styles: Record<string, React.CSSProperties> = {
  statusBar: {
    display: "flex",
    alignItems: "center",
    gap: 18,
    padding: "0 12px",
    // 底栏与工具条/会话栏使用同一块抬高面：页框下方的外框一直延伸到底，
    // 不再用分隔线切断（用户反馈「条框的影子」）。
    background: BRAND.inkRaised,
    fontSize: 11,
    color: BRAND.linenFaint,
    flexShrink: 0,
  },
  statusItem: { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  /** 模式提示：最左侧、可省略；图标与文案同一行不换行。 */
  modeItem: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
    maxWidth: 320,
    color: BRAND.linenMuted,
  },
  modeText: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  liveDot: { marginRight: 6, verticalAlign: "1px" },
  statusUrl: { marginLeft: "auto", fontFamily: "ui-monospace, Consolas, monospace", color: BRAND.linenFaint },
  /** 与 Agent 侧栏 chip 共用底样式（高度/字号单独收窄）。 */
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
  /** 状态栏「调试」按钮（终端左侧）：打开时同样用品牌赭石强调。 */
  bottomActions: { display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 },
  updateChip: {
    height: 22,
    gap: 4,
    padding: "0 8px",
    maxWidth: 190,
    fontSize: 11,
    color: BRAND.linen,
    background: BRAND.inkPanel,
  },
  updateChipReady: {
    background: BRAND.ochreSoft,
    borderColor: BRAND.borderStrong,
    color: BRAND.ochreHover,
  },
  updateChipError: {
    background: BRAND.dangerSoft,
    borderColor: "rgba(248,113,113,0.35)",
    color: BRAND.danger,
  },
  updateChipText: { overflow: "hidden", textOverflow: "ellipsis" },
  devtoolsToggle: {
    height: 22,
    gap: 4,
    padding: "0 8px",
    flexShrink: 0,
    fontSize: 11,
  },
  /** 状态栏「终端」按钮：打开时用品牌赭石强调。 */
  terminalToggle: {
    height: 22,
    gap: 4,
    padding: "0 8px",
    flexShrink: 0,
    fontSize: 11,
  },
  terminalToggleOpen: {
    background: BRAND.ochreSoft,
    borderColor: BRAND.borderStrong,
    color: BRAND.ochreHover,
  },
};
