import { z } from "zod";
import { SessionIdSchema } from "./validators.js";

const ScreenShortIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9:_-]+$/, "屏幕运行标识格式非法");

export const ScreenScopeKindSchema = z.enum(["browser", "windows"]);
export const ScreenModeSchema = z.enum(["observe", "guide", "agent"]);
export const ScreenCommandSchema = z.enum(["pause", "stop", "handBack"]);
export const ScreenDecisionSchema = z.enum(["allowOnce", "deny"]);

export const ScreenPickSchema = z
  .object({
    sessionId: SessionIdSchema,
    kind: ScreenScopeKindSchema,
  })
  .strict();

export const ScreenStartSchema = z
  .object({
    sessionId: SessionIdSchema,
    scopeId: ScreenShortIdSchema,
    mode: ScreenModeSchema,
    goal: z.string().trim().min(1).max(2_000),
  })
  .strict();

export const ScreenControlSchema = z
  .object({
    runId: ScreenShortIdSchema,
    command: ScreenCommandSchema,
  })
  .strict();

export const ScreenReviseSchema = z
  .object({
    runId: ScreenShortIdSchema,
    goal: z.string().trim().min(1).max(2_000),
  })
  .strict();

export const ScreenAnswerSchema = z
  .object({
    runId: ScreenShortIdSchema,
    requestId: ScreenShortIdSchema,
    decision: ScreenDecisionSchema,
  })
  .strict();

export type ScreenScopeKind = z.infer<typeof ScreenScopeKindSchema>;
export type ScreenMode = z.infer<typeof ScreenModeSchema>;
export type ScreenCommand = z.infer<typeof ScreenCommandSchema>;
export type ScreenDecision = z.infer<typeof ScreenDecisionSchema>;
export type ScreenPickInput = z.infer<typeof ScreenPickSchema>;
export type ScreenStartInput = z.infer<typeof ScreenStartSchema>;
export type ScreenControlInput = z.infer<typeof ScreenControlSchema>;
export type ScreenReviseInput = z.infer<typeof ScreenReviseSchema>;
export type ScreenAnswerInput = z.infer<typeof ScreenAnswerSchema>;

export const SCREEN_PHASES = ["idle", "picking", "observing", "paused", "stopped", "error"] as const;
export type ScreenPhase = (typeof SCREEN_PHASES)[number];

export type ScreenBlockReason =
  | "NO_TARGET"
  | "SESSION_CHANGED"
  | "SESSION_DELETED"
  | "USER_STOP"
  | "HAND_BACK"
  | "PAUSE_REQUESTED"
  | "CAPTURE_REJECTED"
  | "USER_TAKEOVER"
  | "PROBE_UNAVAILABLE"
  | "MODEL_UNAVAILABLE"
  | "MODEL_FAILED"
  | "STRATEGY_DENIED"
  | "VERIFICATION_UNPROVEN"
  | "BUDGET_EXCEEDED"
  | "CLOUD_DENIED"
  | "CLOUD_GRANT_EXPIRED"
  | "CLOUD_PREVIEW_UNAVAILABLE"
  | "MODEL_ROUTE_CHANGED"
  | "DESKTOP_DENIED"
  | "RUN_NOT_FOUND";

export type ScreenLastReason =
  | "initial"
  | "changed"
  | "semantic"
  | "critical"
  | "forced"
  | "heartbeat"
  | "unchanged"
  | "black";

export interface ScreenScopeCandidate {
  readonly scopeId: string;
  readonly kind: ScreenScopeKind;
  readonly label: string;
  readonly detail?: string;
}

export interface ScreenProgress {
  readonly frame: number;
  readonly observation: number;
  readonly processing:
    | "idle"
    | "capturing"
    | "masking"
    | "change-gate"
    | "planning"
    | "dispatching"
    | "verifying"
    | "approving"
    | "ready";
  readonly lastCapturedAt?: number;
}

export interface ScreenFrameMetrics {
  readonly waitMs: number;
  readonly captureMs: number;
  readonly maskMs: number;
  readonly resizeMs: number;
  readonly gateMs: number;
  readonly encodeMs: number;
  readonly totalMs: number;
}

export interface ScreenModelLocation {
  readonly location: "local" | "cloud";
  readonly available: boolean;
  readonly provider?: string;
  readonly model?: string;
  readonly vision?: boolean;
}

export type ScreenDelivery = "not_sent" | "delivered_unverified" | "partial_unknown" | "verified";

/** 仅推给本机 owner 的云端披露预览；预览来自已遮罩画面和脱敏语义摘要。 */
export interface ScreenPendingDisclosure {
  readonly requestId: string;
  readonly provider?: string;
  readonly endpoint: string;
  readonly model: string;
  readonly data: string;
  readonly summary: string;
  readonly preview: {
    readonly mime: "image/jpeg";
    readonly base64: string;
  };
  readonly expiresAt: number;
}

/** 只推给本机 UI 的跨应用字段移交预览；不进入模型上下文或远端网关。 */
export interface ScreenTransferApproval {
  readonly sourceId: string;
  readonly sourceLabel: string;
  readonly fieldName: string;
  readonly valuePreview: string;
  readonly destinationId: string;
  readonly destinationLabel: string;
  readonly destinationField: string;
}

export interface ScreenApprovalDesktop {
  readonly process: string;
  readonly windowTitle: string;
}

/** 只经主窗口事件推给本机 owner；不回传目标 URL、原始帧、文本或坐标。 */
export interface ScreenStatusPayload {
  readonly sessionId: string;
  readonly phase: ScreenPhase;
  readonly runId?: string;
  readonly mode?: ScreenMode;
  readonly scopeId?: string;
  readonly candidates?: readonly ScreenScopeCandidate[];
  readonly progress?: ScreenProgress;
  readonly metrics?: ScreenFrameMetrics;
  readonly lastReason?: ScreenLastReason;
  readonly blockReason?: ScreenBlockReason;
  readonly model?: ScreenModelLocation;
  readonly runStatus?: "done" | "unverified" | "blocked" | "aborted" | "budget" | "error";
  readonly lastDelivery?: ScreenDelivery;
  readonly pendingDisclosure?: ScreenPendingDisclosure;
  readonly pendingApproval?: {
    readonly requestId: string;
    readonly target: string;
    readonly consequence: string;
    readonly expiresAt: number;
    readonly transfer?: ScreenTransferApproval;
    readonly desktop?: ScreenApprovalDesktop;
  };
  readonly guidance?: {
    readonly kind: "label" | "circle" | "say" | "clear";
    readonly text?: string;
    readonly rect?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  };
}

export interface ScreenActionResult {
  readonly ok: boolean;
  readonly status?: ScreenStatusPayload;
  readonly error?: string;
}
