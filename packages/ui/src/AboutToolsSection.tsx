/**
 * 设置 · 关于 → 自动更新 / 数据与诊断。
 *
 * 更新区只消费主进程快照：所有状态切换、互斥与取消由 autoUpdateCore 负责，
 * 这里只把状态映射成可读文案、进度、错误和明确的主操作。
 */
import * as React from "react";
import { getLanguage, useT } from "./i18n.js";
import { Btn, S } from "./settingsUi.js";
import { Icon } from "./Icon.js";
import { BADGE, BRAND, MOTION } from "./theme.js";
import type { LoopsoarAPI, UpdateInfoView } from "./types.js";

export interface AboutToolsSectionProps {
  api: LoopsoarAPI | null;
  /** 当前版本（用于与状态快照对齐）。 */
  version: string;
}

type UpdateActionKind = "none" | "check" | "download" | "cancel" | "install";

const ERROR_KEYS: Record<string, string> = {
  network: "settings.about.update.error.network",
  "not-found": "settings.about.update.error.notFound",
  "rate-limit": "settings.about.update.error.rateLimit",
  checksum: "settings.about.update.error.checksum",
  "disk-space": "settings.about.update.error.diskSpace",
  permission: "settings.about.update.error.permission",
  "invalid-source": "settings.about.update.error.invalidSource",
  blocked: "settings.about.update.error.blocked",
  "installer-launch": "settings.about.update.error.installerLaunch",
  cancelled: "settings.about.update.error.cancelled",
  unknown: "settings.about.update.error.unknown",
};

type Translate = (key: string, params?: Record<string, string | number>) => string;

function localizedUpdateError(errorCode: string | undefined, fallback: string | undefined, tr: Translate): string {
  const key = errorCode ? ERROR_KEYS[errorCode] : undefined;
  if (key) return tr(key);
  return fallback
    ? tr("settings.about.update.error", { error: fallback })
    : tr("settings.about.update.error.unknown");
}

function formatBytes(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let amount = value;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(amount)} B`;
  const digits = amount >= 100 ? 0 : amount >= 10 ? 1 : 2;
  return `${amount.toFixed(digits)} ${units[unit]}`;
}

function formatDuration(remainingMs: number, chinese: boolean): string {
  const seconds = Math.max(1, Math.ceil(remainingMs / 1000));
  if (seconds < 60) return chinese ? `${seconds} 秒` : `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return chinese ? `${minutes} 分 ${rest} 秒` : `${minutes}m ${rest}s`;
}

function formatDateTime(value: string | undefined, dateOnly = false): string {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const chinese = getLanguage() === "zh-CN";
  return date.toLocaleString(chinese ? "zh-CN" : "en-US", dateOnly
    ? { year: "numeric", month: "2-digit", day: "2-digit" }
    : { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function channelLabel(update: UpdateInfoView | null, version: string, tr: Translate): string {
  const channel = update?.channel ?? (version.includes("-") ? "beta" : "stable");
  return tr(channel === "beta" ? "settings.about.update.channel.beta" : "settings.about.update.channel.stable");
}

function releaseChannelLabel(version: string, tr: Translate): string {
  return tr(version.includes("-")
    ? "settings.about.update.releaseChannelBeta"
    : "settings.about.update.releaseChannelStable");
}

function updateStatusText(update: UpdateInfoView | null, currentVersion: string, tr: Translate): string {
  if (!update) return tr("settings.about.update.checking");
  switch (update.state) {
    case "disabled":
      return tr("settings.about.update.disabled");
    case "idle":
      return tr("settings.about.update.idle");
    case "checking":
      return tr("settings.about.update.checking");
    case "available":
      return update.cancelled
        ? tr("settings.about.update.cancelled")
        : tr("settings.about.update.available", { version: update.version ?? "" });
    case "not-available":
      return tr("settings.about.update.latest", { version: currentVersion });
    case "downloading":
      return tr("settings.about.update.downloading", { percent: update.percent ?? 0 });
    case "cancelling":
      return tr("settings.about.update.cancelling");
    case "downloaded":
      return tr("settings.about.update.downloaded", { version: update.version ?? "" });
    case "installing":
      return tr("settings.about.update.installing");
    case "error":
      return localizedUpdateError(update.errorCode, update.error, tr);
  }
}

function updateAction(update: UpdateInfoView | null, busy: boolean): {
  kind: UpdateActionKind;
  labelKey: string;
  primary: boolean;
  disabled: boolean;
} {
  if (!update) {
    return { kind: "none", labelKey: "settings.about.update.checking", primary: false, disabled: true };
  }
  switch (update.state) {
    case "disabled":
      return { kind: "none", labelKey: "settings.about.update.check", primary: false, disabled: true };
    case "checking":
      return { kind: "none", labelKey: "settings.about.update.checking", primary: false, disabled: true };
    case "available":
      return { kind: "download", labelKey: "settings.about.update.download", primary: true, disabled: busy };
    case "downloading":
      return { kind: "cancel", labelKey: "settings.about.update.cancel", primary: false, disabled: busy };
    case "cancelling":
      return { kind: "none", labelKey: "settings.about.update.cancelling", primary: false, disabled: true };
    case "downloaded":
      return {
        kind: "install",
        labelKey: update.errorStage === "install"
          ? "settings.about.update.retryInstall"
          : "settings.about.update.install",
        primary: true,
        disabled: busy,
      };
    case "installing":
      return { kind: "none", labelKey: "settings.about.update.installing", primary: false, disabled: true };
    case "error": {
      const disabled = busy || update.retryable === false;
      if (update.errorStage === "download") {
        return { kind: "download", labelKey: "settings.about.update.retryDownload", primary: true, disabled };
      }
      if (update.errorStage === "install") {
        return { kind: "install", labelKey: "settings.about.update.retryInstall", primary: true, disabled };
      }
      return { kind: "check", labelKey: "settings.about.update.retryCheck", primary: true, disabled };
    }
    case "idle":
    case "not-available":
      return { kind: "check", labelKey: "settings.about.update.check", primary: false, disabled: busy };
  }
}

function statusIcon(update: UpdateInfoView | null, hasError: boolean): string {
  if (hasError || update?.state === "disabled" || update?.state === "error") return "warning";
  switch (update?.state) {
    case "available":
      return "refresh";
    case "downloading":
    case "downloaded":
      return "download";
    case "cancelling":
    case "installing":
      return "spinner";
    default:
      return "refresh";
  }
}

export default function AboutToolsSection({ api, version }: AboutToolsSectionProps) {
  const tr = useT();
  const [dataMessage, setDataMessage] = React.useState("");
  const [dataBusy, setDataBusy] = React.useState(false);
  const [update, setUpdate] = React.useState<UpdateInfoView | null>(null);
  const [updateBusy, setUpdateBusy] = React.useState(false);
  const [updateActionError, setUpdateActionError] = React.useState("");

  /** 关于页的数据操作：打开数据目录 / 导出备份 / 导出诊断包（共用一份提示）。 */
  const runDataAction = React.useCallback(async (action: "open" | "backup" | "diagnostics") => {
    if (!api) return;
    setDataBusy(true);
    setDataMessage("");
    try {
      if (action === "open") {
        const res = await api.settings.openDataDir();
        setDataMessage(res.ok ? tr("settings.about.data.opened") : tr("settings.about.data.failed", { error: res.error ?? "" }));
        return;
      }
      const res = action === "backup" ? await api.settings.exportBackup({}) : await api.settings.exportDiagnostics({});
      if (res.canceled) { setDataMessage(tr("settings.about.data.canceled")); return; }
      if (res.error) { setDataMessage(tr("settings.about.data.failed", { error: res.error })); return; }
      setDataMessage(tr("settings.about.data.done", { path: res.path ?? "", files: String(res.files ?? 0) }));
    } catch (err) {
      setDataMessage(tr("settings.about.data.failed", { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setDataBusy(false);
    }
  }, [api, tr]);

  /** 自动更新：初始快照 + 主进程事件订阅；与数据导出提示完全隔离。 */
  React.useEffect(() => {
    if (!api) return;
    let alive = true;
    void api.update.status()
      .then((value) => {
        if (!alive) return;
        setUpdate(value);
        setUpdateActionError("");
      })
      .catch((err) => {
        if (alive) {
          setUpdateActionError(tr("settings.about.update.error", {
            error: err instanceof Error ? err.message : String(err),
          }));
        }
      });
    const off = api.on("update:state", (payload) => {
      if (!alive) return;
      setUpdate(payload as UpdateInfoView);
      setUpdateActionError("");
    });
    return () => {
      alive = false;
      off();
    };
  }, [api, tr]);

  const runUpdateAction = React.useCallback(async (kind: UpdateActionKind) => {
    if (!api || kind === "none" || updateBusy) return;
    setUpdateBusy(true);
    setUpdateActionError("");
    try {
      if (kind === "check") {
        setUpdate(await api.update.check());
      } else if (kind === "download") {
        setUpdate(await api.update.download());
      } else if (kind === "cancel") {
        setUpdate(await api.update.cancel());
      } else if (kind === "install") {
        const result = await api.update.install();
        if (!result.ok) {
          setUpdateActionError(localizedUpdateError(result.errorCode, result.error, tr));
        } else {
          setUpdate(await api.update.status());
        }
      }
    } catch (err) {
      setUpdateActionError(tr("settings.about.update.error", {
        error: err instanceof Error ? err.message : String(err),
      }));
    } finally {
      setUpdateBusy(false);
    }
  }, [api, tr, updateBusy]);

  const openDoc = (doc: "license" | "privacy"): void => {
    void api?.settings.openDoc({ doc }).then((res) => {
      if (!res.ok) setDataMessage(tr("settings.about.data.failed", { error: res.error ?? "" }));
    });
  };

  const currentVersion = update?.currentVersion ?? version;
  const currentChannel = channelLabel(update, version, tr);
  const action = updateAction(update, updateBusy);
  const statusText = updateStatusText(update, currentVersion, tr);
  const hasUpdateError = Boolean(update?.error) || Boolean(updateActionError);
  // state=error 的详情已经在状态行展示；下方告警条只补充“已下载但安装受阻”等非 error 状态。
  const errorText = update?.state === "error"
    ? ""
    : update?.error
      ? localizedUpdateError(update.errorCode, update.error, tr)
      : updateActionError;
  const percent = Math.max(0, Math.min(100, Math.round(update?.percent ?? (update?.state === "downloaded" ? 100 : 0))));
  const showProgress = Boolean(update && (
    update.state === "downloading" ||
    update.state === "cancelling" ||
    update.state === "downloaded"
  ));
  const totalBytes = update?.totalBytes ?? update?.size;
  const showProgressStats = Boolean(update && showProgress && update.bytesPerSecond !== undefined);
  const progressStats = update && update.bytesPerSecond !== undefined
    ? update.remainingMs !== undefined
      ? tr("settings.about.update.progressStats", {
          transferred: formatBytes(update.transferredBytes ?? 0),
          total: formatBytes(totalBytes),
          speed: formatBytes(update.bytesPerSecond),
          remaining: formatDuration(update.remainingMs, getLanguage() === "zh-CN"),
        })
      : tr("settings.about.update.progressSize", {
          transferred: formatBytes(update.transferredBytes ?? 0),
          total: formatBytes(totalBytes),
          speed: formatBytes(update.bytesPerSecond),
        })
    : "";
  const checkedAt = formatDateTime(update?.checkedAt);
  const releaseDate = formatDateTime(update?.releaseDate, true);

  return (
    <>
      <div style={S.box} data-testid="update-panel" aria-busy={updateBusy || update?.state === "checking"}>
        <div style={styles.updateHead}>
          <div style={{ minWidth: 0 }}>
            <div style={S.boxTitle}>{tr("settings.about.update.title")}</div>
            <div style={styles.currentLine}>
              {tr("settings.about.update.current", { version: currentVersion, channel: currentChannel })}
            </div>
          </div>
          <span style={update?.channel === "beta" ? BADGE.warn : BADGE.neutral}>{currentChannel}</span>
        </div>

        {update?.version ? (
          <div style={styles.releaseLine}>
            <span style={styles.releaseVersion}>v{update.version}</span>
            <span style={BADGE.neutral}>{releaseChannelLabel(update.version, tr)}</span>
            {update.size !== undefined ? <span style={styles.meta}>{formatBytes(update.size)}</span> : null}
            {update.releaseName ? <span style={styles.releaseName}>{update.releaseName}</span> : null}
          </div>
        ) : null}

        <div
          role="status"
          aria-live="polite"
          style={{ ...styles.statusLine, ...(hasUpdateError ? styles.statusLineError : {}) }}
        >
          <Icon name={statusIcon(update, hasUpdateError)} size={14} style={{ flex: "none", marginTop: 2 }} />
          <span>{statusText}</span>
        </div>

        {showProgress ? (
          <div style={styles.progressWrap}>
            <div
              role="progressbar"
              aria-label={tr("settings.about.update.title")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              style={styles.progressTrack}
            >
              <span style={{ ...styles.progressFill, width: `${percent}%` }} />
            </div>
            {showProgressStats ? <div style={styles.progressText}>{progressStats}</div> : null}
          </div>
        ) : null}

        {errorText ? (
          <div role="alert" style={styles.errorBanner}>
            <Icon name="warning" size={13} style={{ flex: "none", marginTop: 2 }} />
            <span>{errorText}</span>
          </div>
        ) : null}

        {update?.releaseNotes ? (
          <details style={styles.notes}>
            <summary style={styles.notesSummary}>
              <span>{tr("settings.about.update.releaseNotes")}</span>
              {releaseDate ? <span style={styles.meta}>{releaseDate}</span> : null}
            </summary>
            <div style={styles.notesBody}>{update.releaseNotes}</div>
          </details>
        ) : null}

        <div style={styles.actionRow}>
          <Btn
            label={tr(action.labelKey)}
            primary={action.primary}
            small
            disabled={action.disabled || updateBusy}
            onClick={() => void runUpdateAction(action.kind)}
          />
          {checkedAt ? (
            <span style={styles.meta}>{tr("settings.about.update.lastChecked", { time: checkedAt })}</span>
          ) : null}
        </div>
        <div style={S.note}>{tr("settings.about.update.hint")}</div>
      </div>

      <div style={S.box}>
        <div style={S.boxTitle}>{tr("settings.about.data.title")}</div>
        <div style={S.note}>{tr("settings.about.data.hint")}</div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Btn label={tr("settings.about.data.open")} onClick={() => void runDataAction("open")} disabled={dataBusy} />
          <Btn label={tr("settings.about.data.backup")} onClick={() => void runDataAction("backup")} disabled={dataBusy} />
          <Btn label={tr("settings.about.data.diagnostics")} onClick={() => void runDataAction("diagnostics")} disabled={dataBusy} />
        </div>
        {dataMessage ? <div style={S.note}>{dataMessage}</div> : null}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
          <Btn label={tr("settings.about.license")} small onClick={() => openDoc("license")} />
          <Btn label={tr("settings.about.privacy")} small onClick={() => openDoc("privacy")} />
        </div>
      </div>
    </>
  );
}

const styles: Record<string, React.CSSProperties> = {
  updateHead: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
  },
  currentLine: {
    fontSize: 11,
    color: BRAND.linenMuted,
    lineHeight: 1.6,
    overflowWrap: "anywhere",
  },
  releaseLine: {
    display: "flex",
    alignItems: "center",
    gap: 7,
    flexWrap: "wrap",
    marginTop: 10,
    paddingTop: 10,
    borderTop: `1px solid ${BRAND.border}`,
  },
  releaseVersion: {
    fontSize: 13,
    fontWeight: 750,
    color: BRAND.linen,
    fontVariantNumeric: "tabular-nums",
  },
  releaseName: {
    minWidth: 0,
    flex: "1 1 180px",
    color: BRAND.linenMuted,
    fontSize: 11,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  statusLine: {
    display: "flex",
    alignItems: "flex-start",
    gap: 7,
    marginTop: 10,
    fontSize: 12,
    lineHeight: 1.65,
    color: BRAND.linenMuted,
  },
  statusLineError: { color: BRAND.danger },
  progressWrap: { marginTop: 10 },
  progressTrack: {
    width: "100%",
    height: 6,
    borderRadius: 999,
    background: BRAND.ink,
    border: `1px solid ${BRAND.border}`,
    overflow: "hidden",
  },
  progressFill: {
    display: "block",
    height: "100%",
    borderRadius: 999,
    background: BRAND.ochre,
    transition: `width 160ms ${MOTION.ease}`,
  },
  progressText: {
    marginTop: 6,
    fontSize: 11,
    color: BRAND.linenFaint,
    fontVariantNumeric: "tabular-nums",
    overflowWrap: "anywhere",
  },
  errorBanner: {
    display: "flex",
    alignItems: "flex-start",
    gap: 7,
    marginTop: 10,
    padding: "8px 10px",
    borderRadius: 8,
    border: "1px solid rgba(248,113,113,0.35)",
    background: BRAND.dangerSoft,
    color: BRAND.danger,
    fontSize: 12,
    lineHeight: 1.6,
  },
  notes: {
    marginTop: 10,
    border: `1px solid ${BRAND.border}`,
    borderRadius: 8,
    background: BRAND.ink,
    overflow: "hidden",
  },
  notesSummary: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    padding: "8px 10px",
    cursor: "pointer",
    color: BRAND.linenMuted,
    fontSize: 12,
    userSelect: "none",
  },
  notesBody: {
    maxHeight: 260,
    overflowY: "auto",
    padding: "10px 12px",
    borderTop: `1px solid ${BRAND.border}`,
    color: BRAND.linenMuted,
    fontSize: 12,
    lineHeight: 1.7,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
  },
  actionRow: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    flexWrap: "wrap",
    marginTop: 12,
  },
  meta: {
    fontSize: 11,
    color: BRAND.linenFaint,
    fontVariantNumeric: "tabular-nums",
  },
};
