import * as React from "react";
import type {
  ScreenActionResult,
  ScreenBlockReason,
  ScreenMode,
  ScreenPhase,
  ScreenStatusPayload,
} from "loopsoar-contracts";
import { BRAND } from "./theme.js";
import { Icon } from "./Icon.js";
import { useLoopsoarApi } from "./useLoopsoarApi.js";
import { useT } from "./i18n.js";
import { usePopover } from "./popover.js";
import AttachedMenu from "./AttachedMenu.js";
import { screenPromptKey } from "./screenControlsModel.js";

export interface ScreenPanelProps {
  readonly status: ScreenStatusPayload | null;
  readonly onStop: () => void;
  readonly onClose: () => void;
  readonly busy: boolean;
  readonly error: string;
  readonly onAnswer?: (requestId: string, decision: "allowOnce" | "deny") => void;
}

const PHASE_KEYS: Record<ScreenPhase, string> = {
  idle: "screen.phase.idle",
  picking: "screen.phase.picking",
  observing: "screen.phase.observing",
  paused: "screen.phase.paused",
  stopped: "screen.phase.stopped",
  error: "screen.phase.error",
};

const PROCESSING_KEYS: Record<string, string> = {
  idle: "screen.processing.idle",
  capturing: "screen.processing.capturing",
  masking: "screen.processing.masking",
  "change-gate": "screen.processing.change-gate",
  planning: "screen.processing.planning",
  dispatching: "screen.processing.dispatching",
  verifying: "screen.processing.verifying",
  approving: "screen.processing.approving",
  ready: "screen.processing.ready",
};

const BLOCK_KEYS: Record<ScreenBlockReason, string> = {
  NO_TARGET: "screen.block.NO_TARGET",
  SESSION_CHANGED: "screen.block.SESSION_CHANGED",
  SESSION_DELETED: "screen.block.SESSION_DELETED",
  USER_STOP: "screen.block.USER_STOP",
  HAND_BACK: "screen.block.HAND_BACK",
  PAUSE_REQUESTED: "screen.block.PAUSE_REQUESTED",
  CAPTURE_REJECTED: "screen.block.CAPTURE_REJECTED",
  USER_TAKEOVER: "screen.block.USER_TAKEOVER",
  PROBE_UNAVAILABLE: "screen.block.PROBE_UNAVAILABLE",
  MODEL_UNAVAILABLE: "screen.block.MODEL_UNAVAILABLE",
  MODEL_FAILED: "screen.block.MODEL_FAILED",
  STRATEGY_DENIED: "screen.block.STRATEGY_DENIED",
  VERIFICATION_UNPROVEN: "screen.block.VERIFICATION_UNPROVEN",
  BUDGET_EXCEEDED: "screen.block.BUDGET_EXCEEDED",
  CLOUD_DENIED: "screen.block.CLOUD_DENIED",
  CLOUD_GRANT_EXPIRED: "screen.block.CLOUD_GRANT_EXPIRED",
  CLOUD_PREVIEW_UNAVAILABLE: "screen.block.CLOUD_PREVIEW_UNAVAILABLE",
  MODEL_ROUTE_CHANGED: "screen.block.MODEL_ROUTE_CHANGED",
  DESKTOP_DENIED: "screen.block.DESKTOP_DENIED",
  RUN_NOT_FOUND: "screen.block.RUN_NOT_FOUND",
};

const ERROR_KEYS: Record<string, string> = {
  SCREEN_UNAVAILABLE: "screen.error.unavailable",
  NO_SESSION: "screen.error.noSession",
  NO_TARGET: "screen.block.NO_TARGET",
  RUN_ACTIVE: "screen.error.runActive",
  TARGET_CHANGED: "screen.error.targetChanged",
  MODEL_UNAVAILABLE: "screen.error.modelUnavailable",
  PROBE_UNAVAILABLE: "screen.error.probeUnavailable",
  SCREEN_HOST_UNAVAILABLE: "screen.error.hostUnavailable",
  MODEL_ROUTE_CHANGED: "screen.block.MODEL_ROUTE_CHANGED",
  CLOUD_PREVIEW_UNAVAILABLE: "screen.block.CLOUD_PREVIEW_UNAVAILABLE",
};

const RUN_STATUS_KEYS: Record<NonNullable<ScreenStatusPayload["runStatus"]>, string> = {
  done: "screen.runStatus.done",
  unverified: "screen.runStatus.unverified",
  blocked: "screen.runStatus.blocked",
  aborted: "screen.runStatus.aborted",
  budget: "screen.runStatus.budget",
  error: "screen.runStatus.error",
};

function modelLabel(
  tr: (key: string, params?: Record<string, string | number>) => string,
  model: ScreenStatusPayload["model"],
): string {
  if (!model?.available) return tr("screen.model.unavailable");
  if (model.location === "cloud") {
    return tr("screen.model.cloud", {
      provider: model.provider ?? "-",
      model: model.model ?? "-",
    });
  }
  return tr("screen.model.local", { model: model.model ?? "-" });
}

function roundedMs(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "0";
  return String(Math.round(Math.max(0, value) * 10) / 10);
}

/** 运行中显示器：只负责状态、敏感确认、云端披露和停止，不再承载手动启动表单。 */
export function ScreenPanel({
  status,
  onStop,
  onClose,
  busy,
  error,
  onAnswer,
}: ScreenPanelProps): React.ReactElement | null {
  const tr = useT();
  const running = status?.phase === "observing" || status?.phase === "paused";
  if (!status || !running) return null;

  const mode: ScreenMode = status.mode ?? "observe";
  const modeBadge = mode === "agent"
    ? tr("screen.badge.operate")
    : mode === "guide"
      ? tr("screen.badge.guide")
      : tr("screen.badge.observe");
  const errorText = error
    ? tr(ERROR_KEYS[error] ?? "screen.error.generic", { code: error })
    : "";

  return (
    <div style={styles.panel} role="dialog" aria-label={tr("screen.title")}>
      <div style={styles.head}>
        <span style={styles.title}>
          <Icon name="capture" size={13} />
          {tr("screen.title")}
        </span>
        <span style={styles.phase}>{tr(PHASE_KEYS[status.phase])}</span>
        <button
          type="button"
          style={styles.iconButton}
          title={tr("screen.close")}
          aria-label={tr("screen.close")}
          onClick={onClose}
        >
          <Icon name="close" size={12} />
        </button>
      </div>
      <div style={styles.badgeRow}>
        <span style={styles.readOnlyBadge}>{modeBadge}</span>
        <span style={styles.modelText}>{modelLabel(tr, status.model)}</span>
      </div>
      <div style={styles.metricsGrid}>
        <span>{tr("screen.frameStats", {
          frames: status.progress?.frame ?? 0,
          observations: status.progress?.observation ?? 0,
        })}</span>
        <span>{tr("screen.elapsed", { ms: roundedMs(status.metrics?.totalMs) })}</span>
        <span>
          {tr("screen.processing", {
            value: tr(
              PROCESSING_KEYS[status.progress?.processing ?? "idle"] ?? "screen.processing.idle",
            ),
          })}
        </span>
      </div>
      {status.guidance?.text ? (
        <div style={styles.guidance}>
          {tr("screen.guidance", { text: status.guidance.text })}
        </div>
      ) : null}
      {status.pendingDisclosure ? (
        <div style={styles.disclosureBox}>
          <div style={styles.approvalTitle}>{tr("screen.disclosure.title")}</div>
          <div style={styles.approvalText}>
            {tr("screen.disclosure.route", {
              provider: status.pendingDisclosure.provider ?? "-",
              model: status.pendingDisclosure.model,
            })}
          </div>
          <div style={styles.disclosureEndpoint}>{status.pendingDisclosure.endpoint}</div>
          <img
            style={styles.disclosurePreview}
            src={`data:${status.pendingDisclosure.preview.mime};base64,${status.pendingDisclosure.preview.base64}`}
            alt={tr("screen.disclosure.previewAlt")}
          />
          <div style={styles.approvalText}>
            {tr("screen.disclosure.data", { data: status.pendingDisclosure.data })}
          </div>
          <div style={styles.disclosureSummary}>{status.pendingDisclosure.summary}</div>
          <div style={styles.approvalActions}>
            <button
              type="button"
              style={styles.approvalDeny}
              disabled={busy}
              onClick={() => onAnswer?.(status.pendingDisclosure!.requestId, "deny")}
            >
              {tr("screen.approval.deny")}
            </button>
            <button
              type="button"
              style={styles.approvalAllow}
              disabled={busy}
              onClick={() => onAnswer?.(status.pendingDisclosure!.requestId, "allowOnce")}
            >
              {tr("screen.disclosure.allow")}
            </button>
          </div>
        </div>
      ) : null}
      {status.pendingApproval ? (
        <div style={styles.approvalBox}>
          <div style={styles.approvalTitle}>
            {tr(
              status.pendingApproval.transfer
                ? "screen.transfer.question"
                : status.pendingApproval.desktop
                  ? "screen.desktop.question"
                  : "screen.approval.title",
              status.pendingApproval.desktop
                ? { target: status.pendingApproval.desktop.windowTitle || status.pendingApproval.desktop.process }
                : undefined,
            )}
          </div>
          {status.pendingApproval.transfer ? (
            <>
              <div style={styles.approvalText}>
                {tr("screen.transfer.source", {
                  source: status.pendingApproval.transfer.sourceLabel,
                  field: status.pendingApproval.transfer.fieldName,
                })}
              </div>
              <div style={styles.approvalText}>
                {tr("screen.transfer.destination", {
                  destination: status.pendingApproval.transfer.destinationLabel,
                  field: status.pendingApproval.transfer.destinationField,
                })}
              </div>
              <div style={styles.transferValue}>
                {tr("screen.transfer.preview", {
                  value: status.pendingApproval.transfer.valuePreview,
                })}
              </div>
              <div style={styles.approvalText}>{tr("screen.transfer.safe")}</div>
            </>
          ) : null}
          <div style={styles.approvalText}>
            {tr("screen.approval.target", { target: status.pendingApproval.target })}
          </div>
          <div style={styles.approvalText}>
            {tr("screen.approval.consequence", {
              consequence: status.pendingApproval.consequence,
            })}
          </div>
          <div style={styles.approvalActions}>
            <button
              type="button"
              style={styles.approvalDeny}
              disabled={busy}
              onClick={() => onAnswer?.(status.pendingApproval!.requestId, "deny")}
            >
              {tr(
                status.pendingApproval.desktop
                  ? "screen.desktop.deny"
                  : "screen.approval.deny",
              )}
            </button>
            <button
              type="button"
              style={styles.approvalAllow}
              disabled={busy}
              onClick={() => onAnswer?.(status.pendingApproval!.requestId, "allowOnce")}
            >
              {tr(
                status.pendingApproval.desktop
                  ? "screen.desktop.allow"
                  : "screen.approval.allow",
              )}
            </button>
          </div>
        </div>
      ) : null}
      {status.blockReason ? (
        <div style={styles.reason}>{tr(BLOCK_KEYS[status.blockReason])}</div>
      ) : null}
      {status.runStatus ? (
        <div style={styles.reason}>{tr(RUN_STATUS_KEYS[status.runStatus])}</div>
      ) : null}
      <button type="button" style={styles.stopButton} disabled={busy} onClick={onStop}>
        <Icon name="stop" size={11} />
        {busy ? tr("screen.stopping") : tr("screen.stop")}
      </button>
      {errorText ? <div style={styles.error} role="alert">{errorText}</div> : null}
    </div>
  );
}

/**
 * 运行中监视器。
 * 空闲时不渲染任何屏幕操作入口；屏幕任务只能由对话中的 screen_operate 工具通过选择题发起。
 */
export default function ScreenControls(): React.ReactElement | null {
  const api = useLoopsoarApi();
  const tr = useT();
  const [open, setOpen] = React.useState(false);
  const [status, setStatus] = React.useState<ScreenStatusPayload | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const promptedRef = React.useRef("");
  const anchorRef = React.useRef<HTMLSpanElement | null>(null);

  usePopover("composer-screen", open, setOpen);

  const promptOnce = React.useCallback((next: ScreenStatusPayload): void => {
    const key = screenPromptKey(next);
    if (!key || promptedRef.current === key) return;
    promptedRef.current = key;
    setOpen(true);
  }, []);

  const applyResult = React.useCallback((result: ScreenActionResult): void => {
    if (result.status) {
      setStatus(result.status);
      promptOnce(result.status);
    }
    setError(
      result.ok
        ? ""
        : result.error ?? (result.status?.blockReason ? "" : "SCREEN_UNAVAILABLE"),
    );
  }, [promptOnce]);

  React.useEffect(() => {
    if (!api?.on) return;
    let off: (() => void) | undefined;
    try {
      off = api.on("screen:status", (raw) => {
        const next = raw as ScreenStatusPayload;
        setStatus(next);
        promptOnce(next);
      });
    } catch {
      off = undefined;
    }
    return () => off?.();
  }, [api, promptOnce]);

  const stop = React.useCallback(async (): Promise<void> => {
    const runId = status?.runId;
    if (!api?.screen?.control || !runId) return;
    setBusy(true);
    try {
      applyResult(await api.screen.control({ runId, command: "stop" }));
    } catch {
      setError("SCREEN_UNAVAILABLE");
    } finally {
      setBusy(false);
    }
  }, [api, applyResult, status?.runId]);

  const answer = React.useCallback(async (
    requestId: string,
    decision: "allowOnce" | "deny",
  ): Promise<void> => {
    const runId = status?.runId;
    if (!api?.screen?.answer || !runId) return;
    setBusy(true);
    try {
      applyResult(await api.screen.answer({ runId, requestId, decision }));
    } catch {
      setError("SCREEN_UNAVAILABLE");
    } finally {
      setBusy(false);
    }
  }, [api, applyResult, status?.runId]);

  const running = status?.phase === "observing" || status?.phase === "paused";
  if (!running) return null;

  return (
    <span ref={anchorRef} style={styles.anchor} data-popover-trigger>
      <button
        type="button"
        data-testid="composer-screen-chip"
        style={{ ...styles.chip, ...styles.chipOn }}
        title={tr("screen.title")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-pressed="true"
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="capture" size={11} />
        <span>{tr("screen.chip")}</span>
        <span style={styles.liveDot} />
      </button>
      <AttachedMenu
        anchorRef={anchorRef}
        open={open}
        onClose={() => setOpen(false)}
        minWidth={320}
        placement="bottom-start"
        testId="composer-screen-panel"
      >
        <ScreenPanel
          status={status}
          onStop={() => void stop()}
          onClose={() => setOpen(false)}
          busy={busy}
          error={error}
          onAnswer={(requestId, decision) => void answer(requestId, decision)}
        />
      </AttachedMenu>
    </span>
  );
}

const styles: Record<string, React.CSSProperties> = {
  anchor: { position: "relative", display: "inline-flex", maxWidth: "100%" },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: 5,
    minHeight: 30,
    padding: "0 12px",
    borderRadius: 999,
    border: "1px solid transparent",
    background: "transparent",
    color: BRAND.linenMuted,
    fontFamily: "inherit",
    fontSize: 11,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  chipOn: {
    color: BRAND.ochreHover,
    background: BRAND.ochreSoft,
    borderColor: BRAND.borderStrong,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: "50%",
    background: BRAND.ochre,
    boxShadow: `0 0 7px ${BRAND.ochre}`,
  },
  panel: {
    width: 320,
    maxWidth: "min(340px, calc(100vw - 24px))",
    boxSizing: "border-box",
    padding: 10,
    display: "flex",
    flexDirection: "column",
    gap: 8,
    color: BRAND.linen,
    fontSize: 12,
  },
  head: { display: "flex", alignItems: "center", gap: 6, minWidth: 0 },
  title: { display: "inline-flex", alignItems: "center", gap: 5, fontWeight: 650, minWidth: 0 },
  phase: {
    marginLeft: "auto",
    padding: "2px 6px",
    borderRadius: 999,
    background: "rgba(255,255,255,0.06)",
    color: BRAND.linenMuted,
    fontSize: 10,
    whiteSpace: "nowrap",
  },
  iconButton: {
    width: 24,
    height: 24,
    padding: 0,
    border: "none",
    borderRadius: 6,
    background: "transparent",
    color: BRAND.linenFaint,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    cursor: "pointer",
    flexShrink: 0,
  },
  badgeRow: { display: "flex", alignItems: "center", gap: 6, minWidth: 0, flexWrap: "wrap" },
  readOnlyBadge: {
    padding: "1px 6px",
    borderRadius: 999,
    border: `1px solid ${BRAND.borderStrong}`,
    color: BRAND.ochreHover,
    fontSize: 10,
    fontWeight: 650,
  },
  modelText: { fontSize: 11, color: BRAND.linenFaint, minWidth: 0, overflowWrap: "anywhere" },
  guidance: {
    fontSize: 11,
    color: BRAND.ochreHover,
    overflowWrap: "anywhere",
  },
  approvalBox: {
    display: "flex",
    flexDirection: "column",
    gap: 5,
    padding: "8px",
    border: `1px solid ${BRAND.ochre}`,
    borderRadius: 7,
    background: BRAND.ochreSoft,
  },
  disclosureBox: {
    display: "flex",
    flexDirection: "column",
    gap: 6,
    padding: "8px",
    border: `1px solid ${BRAND.borderStrong}`,
    borderRadius: 7,
    background: "rgba(255,255,255,0.03)",
  },
  disclosureEndpoint: {
    fontSize: 10,
    color: BRAND.linenFaint,
    overflowWrap: "anywhere",
  },
  disclosurePreview: {
    display: "block",
    width: "100%",
    maxHeight: 150,
    objectFit: "contain",
    borderRadius: 5,
    border: `1px solid ${BRAND.border}`,
    background: BRAND.ink,
  },
  disclosureSummary: {
    maxHeight: 82,
    overflowY: "auto",
    whiteSpace: "pre-wrap",
    fontSize: 10,
    lineHeight: 1.45,
    color: BRAND.linenMuted,
    overflowWrap: "anywhere",
  },
  approvalTitle: { fontSize: 12, fontWeight: 700, color: BRAND.ochreHover },
  approvalText: { fontSize: 11, color: BRAND.linenMuted, overflowWrap: "anywhere" },
  transferValue: {
    padding: "6px 8px",
    borderRadius: 6,
    border: `1px solid ${BRAND.borderStrong}`,
    background: BRAND.ink,
    color: BRAND.linen,
    fontSize: 11,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    maxHeight: 88,
    overflowY: "auto",
  },
  approvalActions: { display: "flex", justifyContent: "flex-end", gap: 6, marginTop: 2 },
  approvalDeny: {
    minHeight: 28,
    padding: "0 10px",
    borderRadius: 6,
    border: `1px solid ${BRAND.borderStrong}`,
    background: "transparent",
    color: BRAND.linenMuted,
    fontFamily: "inherit",
    fontSize: 11,
    cursor: "pointer",
  },
  approvalAllow: {
    minHeight: 28,
    padding: "0 10px",
    borderRadius: 6,
    border: `1px solid ${BRAND.ochre}`,
    background: BRAND.ochre,
    color: BRAND.ink,
    fontFamily: "inherit",
    fontSize: 11,
    fontWeight: 700,
    cursor: "pointer",
  },
  metricsGrid: {
    display: "grid",
    gridTemplateColumns: "1fr",
    gap: 4,
    padding: "7px 8px",
    border: `1px solid ${BRAND.border}`,
    borderRadius: 7,
    background: "rgba(255,255,255,0.025)",
    color: BRAND.linenMuted,
    fontSize: 11,
    fontVariantNumeric: "tabular-nums",
  },
  reason: { fontSize: 11, color: BRAND.linenMuted, overflowWrap: "anywhere" },
  stopButton: {
    minHeight: 30,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    borderRadius: 7,
    border: `1px solid ${BRAND.danger}`,
    background: BRAND.dangerSoft,
    color: BRAND.danger,
    fontFamily: "inherit",
    fontSize: 12,
    fontWeight: 700,
    cursor: "pointer",
  },
  error: { fontSize: 11, color: BRAND.danger, overflowWrap: "anywhere" },
};
