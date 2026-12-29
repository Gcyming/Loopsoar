import { createHash } from "node:crypto";

const MAX_FIELD_NAME = 96;
const MAX_FIELD_VALUE = 8_192;
const DEFAULT_CLEANUP_TIMEOUT_MS = 5_000;
const MAX_APPROVAL_TTL_MS = 180_000;

export type ScreenTransferDecision = "allowOnce" | "deny";

export interface ScreenTransferRequest {
  readonly runId: string;
  readonly revision: number;
  readonly epoch: number;
  readonly sessionId: string;
  readonly sourceId: string;
  readonly sourceInstance: string;
  readonly fieldName: string;
  readonly expectedVersion: string;
}

export interface ScreenTransferDestination {
  readonly id: string;
  readonly instance: string;
  readonly label: string;
  readonly fieldName: string;
}

export interface ScreenTransferSourceState {
  readonly ok: boolean;
  readonly sourceId: string;
  readonly instance: string;
  readonly version: string;
  readonly fieldName: string;
  readonly label?: string;
  readonly value: string;
  readonly reason?: string;
}

export interface ScreenTransferDestinationState {
  readonly ok: boolean;
  readonly id: string;
  readonly instance: string;
  readonly observationVersion: string;
  readonly fieldName: string;
  readonly editable: boolean;
  readonly reason?: string;
}

export interface ScreenTransferApprovalRequest {
  readonly transferId: string;
  readonly runId: string;
  readonly revision: number;
  readonly epoch: number;
  readonly source: {
    readonly id: string;
    readonly instance: string;
    readonly version: string;
    readonly fieldName: string;
    readonly label: string;
    /** 只交给本机批准卡预览，绝不发送给远端模型。 */
    readonly value: string;
  };
  readonly destination: ScreenTransferDestination;
  readonly payloadDigest: string;
  readonly consequence: string;
}

export interface ScreenTransferApprovalResult {
  readonly decision: ScreenTransferDecision;
  readonly token?: string;
  /** [sourceId, destinationId, fieldName]；不得继承其他目标或字段的许可。 */
  readonly grant?: readonly string[];
  readonly expiresAt?: number;
}

export interface ScreenTransferAppendResult {
  readonly ok: boolean;
  readonly partial?: boolean;
  readonly readback?: string;
  readonly reason?: string;
}

export interface ScreenTransferPort {
  verifySource(
    input: {
      readonly sourceId: string;
      readonly instance: string;
      readonly expectedVersion: string;
      readonly fieldName: string;
    },
    signal: AbortSignal,
  ): Promise<ScreenTransferSourceState>;
  /** 必须等待真正的清理回执；仅在返回 cleared=true 后才允许切换目标。 */
  cancelSourceInput(
    input: { readonly sourceId: string; readonly instance: string },
    signal: AbortSignal,
  ): Promise<{ readonly ok: boolean; readonly cleared: boolean; readonly reason?: string }>;
  chooseDestination(
    input: {
      readonly runId: string;
      readonly sessionId: string;
      readonly sourceId: string;
      readonly sourceInstance: string;
      readonly fieldName: string;
    },
    signal: AbortSignal,
  ): Promise<ScreenTransferDestination | null>;
  observeDestination(
    destination: ScreenTransferDestination,
    signal: AbortSignal,
  ): Promise<ScreenTransferDestinationState>;
  requestApproval(
    request: ScreenTransferApprovalRequest,
    signal: AbortSignal,
  ): Promise<ScreenTransferApprovalResult>;
  consumeApproval(
    input: { readonly token: string; readonly request: ScreenTransferApprovalRequest },
    signal: AbortSignal,
  ): Promise<boolean>;
  cancelApproval(token: string): Promise<void>;
  appendField(
    input: {
      readonly destination: ScreenTransferDestination;
      readonly fieldName: string;
      readonly value: string;
    },
    signal: AbortSignal,
  ): Promise<ScreenTransferAppendResult>;
  readBackField(
    input: { readonly destination: ScreenTransferDestination; readonly fieldName: string },
    signal: AbortSignal,
  ): Promise<string | null>;
  clearTemporary(
    input: { readonly destination: ScreenTransferDestination; readonly fieldName: string },
    signal: AbortSignal,
  ): Promise<boolean>;
}

export type ScreenTransferPhase =
  | "verify-source"
  | "release-source"
  | "choose-destination"
  | "inspect-destination"
  | "approve"
  | "recheck-source"
  | "recheck-destination"
  | "append"
  | "readback"
  | "clear-temp"
  | "done"
  | "blocked"
  | "cancelled";

export interface ScreenTransferProgress {
  readonly phase: ScreenTransferPhase;
  readonly reason?: string;
  readonly fieldName?: string;
  readonly destinationId?: string;
}

export interface ScreenTransferResult {
  readonly status: "done" | "blocked" | "cancelled" | "unverified";
  readonly reason: string;
  readonly transferred: boolean;
  readonly fieldName: string;
  readonly sourceId: string;
  readonly destinationId?: string;
  readonly payloadDigest?: string;
}

export interface ScreenTransferOptions {
  readonly now?: () => number;
  readonly id?: () => string;
  readonly cleanupTimeoutMs?: number;
  readonly onProgress?: (event: ScreenTransferProgress) => void;
}

function nonEmpty(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= max &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
}

function codePoints(value: string): number {
  return Array.from(value).length;
}

/** 字段许可只对三个完整维度同时相等时成立，拒绝跨窗口继承。 */
export function transferAllowed(
  source: string,
  dest: string,
  field: string,
  grant: readonly string[],
): boolean {
  return (
    Array.isArray(grant) &&
    grant.length === 3 &&
    [source, dest, field].every(
      (value, index) =>
        typeof value === "string" &&
        value.trim().length > 0 &&
        grant[index] === value,
    )
  );
}

function abortError(): Error {
  return new DOMException("Aborted", "AbortError");
}

/**
 * 跨应用字段转录协调器。
 *
 * 它只持有字段值与一次性批准，不持有截图、页面正文或目标模型上下文。
 * 任何一步缺失、变化或读回不一致都会停在下一次输入之前；追加一旦发生，
 * 临时值会在 finally 中清除，清理失败本身也会阻止报告成功。
 */
export class ScreenTransferCoordinator {
  private readonly now: () => number;
  private readonly id: () => string;
  private readonly cleanupTimeoutMs: number;

  constructor(
    private readonly port: ScreenTransferPort,
    private readonly options: ScreenTransferOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.id = options.id ?? (() => `transfer-${Date.now().toString(36)}`);
    this.cleanupTimeoutMs = Math.max(
      1,
      Math.floor(options.cleanupTimeoutMs ?? DEFAULT_CLEANUP_TIMEOUT_MS),
    );
  }

  async run(
    request: ScreenTransferRequest,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<ScreenTransferResult> {
    const base = {
      fieldName: request.fieldName,
      sourceId: request.sourceId,
      transferred: false,
    } as const;
    if (!this.validRequest(request)) {
      return this.finish("blocked", "INVALID_REQUEST", base);
    }
    if (signal.aborted) return this.finish("cancelled", "ABORTED", base);

    this.progress({ phase: "verify-source", fieldName: request.fieldName });
    let source: ScreenTransferSourceState;
    try {
      source = await this.port.verifySource({
        sourceId: request.sourceId,
        instance: request.sourceInstance,
        expectedVersion: request.expectedVersion,
        fieldName: request.fieldName,
      }, signal);
    } catch {
      return this.finish(signal.aborted ? "cancelled" : "blocked", signal.aborted ? "ABORTED" : "SOURCE_UNAVAILABLE", base);
    }
    if (signal.aborted) return this.finish("cancelled", "ABORTED", base);
    if (!this.validSource(source, request)) {
      return this.finish(
        "blocked",
        source.version !== request.expectedVersion ? "SOURCE_CHANGED" : "SOURCE_INVALID",
        base,
      );
    }

    this.progress({ phase: "release-source", fieldName: request.fieldName });
    const cleanup = await this.sourceCleanup(request, signal);
    if (!cleanup.ok || !cleanup.cleared) {
      return this.finish(
        signal.aborted ? "cancelled" : "blocked",
        signal.aborted ? "ABORTED" : "SOURCE_CLEANUP_UNCONFIRMED",
        base,
      );
    }

    this.progress({ phase: "choose-destination", fieldName: request.fieldName });
    let destination: ScreenTransferDestination | null;
    try {
      destination = await this.port.chooseDestination({
        runId: request.runId,
        sessionId: request.sessionId,
        sourceId: request.sourceId,
        sourceInstance: request.sourceInstance,
        fieldName: request.fieldName,
      }, signal);
    } catch {
      return this.finish(signal.aborted ? "cancelled" : "blocked", signal.aborted ? "ABORTED" : "DESTINATION_CANCELLED", base);
    }
    if (signal.aborted) return this.finish("cancelled", "ABORTED", base);
    if (!destination || !this.validDestination(destination)) {
      return this.finish("blocked", "DESTINATION_CANCELLED", base);
    }
    const withDestination = { ...base, destinationId: destination.id };

    this.progress({ phase: "inspect-destination", fieldName: request.fieldName, destinationId: destination.id });
    let before: ScreenTransferDestinationState;
    try {
      before = await this.port.observeDestination(destination, signal);
    } catch {
      return this.finish(signal.aborted ? "cancelled" : "blocked", signal.aborted ? "ABORTED" : "DESTINATION_UNAVAILABLE", withDestination);
    }
    if (!this.validDestinationObservation(before, destination)) {
      return this.finish("blocked", "DESTINATION_UNAVAILABLE", withDestination);
    }

    const payloadDigest = digest([
      request.runId,
      request.revision,
      request.epoch,
      request.sourceId,
      request.sourceInstance,
      source.version,
      request.fieldName,
      source.value,
      destination.id,
      destination.instance,
      destination.fieldName,
    ]);
    const approvalRequest: ScreenTransferApprovalRequest = {
      transferId: this.id(),
      runId: request.runId,
      revision: request.revision,
      epoch: request.epoch,
      source: {
        id: request.sourceId,
        instance: request.sourceInstance,
        version: source.version,
        fieldName: request.fieldName,
        label: source.label?.trim() || request.sourceId,
        value: source.value,
      },
      destination,
      payloadDigest,
      consequence: `将字段「${request.fieldName}」追加到「${destination.label}」的「${destination.fieldName}」，不会自动发送或提交`,
    };

    this.progress({ phase: "approve", fieldName: request.fieldName, destinationId: destination.id });
    let approval: ScreenTransferApprovalResult;
    try {
      approval = await this.port.requestApproval(approvalRequest, signal);
    } catch {
      return this.finish(signal.aborted ? "cancelled" : "blocked", signal.aborted ? "ABORTED" : "APPROVAL_DENIED", withDestination);
    }
    if (approval.decision !== "allowOnce") {
      return this.finish("blocked", "APPROVAL_DENIED", withDestination);
    }
    if (
      !nonEmpty(approval.token, 256) ||
      typeof approval.expiresAt !== "number" ||
      !Number.isFinite(approval.expiresAt)
    ) {
      return this.finish("blocked", "APPROVAL_INVALID", withDestination);
    }
    if (approval.expiresAt <= this.now()) {
      await this.safeCancelApproval(approval.token);
      return this.finish("blocked", "APPROVAL_EXPIRED", withDestination);
    }
    if (approval.expiresAt > this.now() + MAX_APPROVAL_TTL_MS) {
      await this.safeCancelApproval(approval.token);
      return this.finish("blocked", "APPROVAL_INVALID", withDestination);
    }
    if (!transferAllowed(request.sourceId, destination.id, request.fieldName, approval.grant ?? [])) {
      await this.safeCancelApproval(approval.token);
      return this.finish("blocked", "TRANSFER_GRANT_MISMATCH", withDestination);
    }
    if (signal.aborted) {
      await this.safeCancelApproval(approval.token);
      return this.finish("cancelled", "ABORTED", withDestination);
    }

    this.progress({ phase: "recheck-source", fieldName: request.fieldName, destinationId: destination.id });
    let afterSource: ScreenTransferSourceState;
    try {
      afterSource = await this.port.verifySource({
        sourceId: request.sourceId,
        instance: request.sourceInstance,
        expectedVersion: request.expectedVersion,
        fieldName: request.fieldName,
      }, signal);
    } catch {
      await this.safeCancelApproval(approval.token);
      return this.finish(signal.aborted ? "cancelled" : "blocked", signal.aborted ? "ABORTED" : "SOURCE_UNAVAILABLE", withDestination);
    }
    if (!this.sameSource(source, afterSource) || approval.expiresAt! <= this.now()) {
      await this.safeCancelApproval(approval.token);
      return this.finish(
        signal.aborted ? "cancelled" : "blocked",
        signal.aborted ? "ABORTED" : approval.expiresAt! <= this.now() ? "APPROVAL_EXPIRED" : "SOURCE_CHANGED",
        withDestination,
      );
    }

    this.progress({ phase: "recheck-destination", fieldName: request.fieldName, destinationId: destination.id });
    let afterDestination: ScreenTransferDestinationState;
    try {
      afterDestination = await this.port.observeDestination(destination, signal);
    } catch {
      await this.safeCancelApproval(approval.token);
      return this.finish(signal.aborted ? "cancelled" : "blocked", signal.aborted ? "ABORTED" : "DESTINATION_UNAVAILABLE", withDestination);
    }
    if (!this.validDestinationObservation(afterDestination, destination)) {
      await this.safeCancelApproval(approval.token);
      return this.finish("blocked", "DESTINATION_CHANGED", withDestination);
    }
    if (signal.aborted) {
      await this.safeCancelApproval(approval.token);
      return this.finish("cancelled", "ABORTED", withDestination);
    }
    if (approval.expiresAt! <= this.now()) {
      await this.safeCancelApproval(approval.token);
      return this.finish("blocked", "APPROVAL_EXPIRED", withDestination);
    }

    let consumed: boolean;
    try {
      consumed = await this.port.consumeApproval({
        token: approval.token!,
        request: approvalRequest,
      }, signal);
    } catch {
      consumed = false;
    }
    if (!consumed) {
      await this.safeCancelApproval(approval.token);
      return this.finish("blocked", "APPROVAL_NOT_CONSUMED", withDestination);
    }
    if (signal.aborted) return this.finish("cancelled", "ABORTED", withDestination);

    let appendStatus: "done" | "unverified" | "blocked" = "done";
    let appendReason = "TRANSFERRED";
    let appendAttempted = false;
    try {
      this.progress({ phase: "append", fieldName: request.fieldName, destinationId: destination.id });
      appendAttempted = true;
      const appended = await this.port.appendField({
        destination,
        fieldName: destination.fieldName,
        value: source.value,
      }, signal);
      if (!appended.ok) {
        appendStatus = appended.partial ? "unverified" : "blocked";
        appendReason = appended.partial ? "APPEND_PARTIAL_UNKNOWN" : "APPEND_REJECTED";
      } else {
        this.progress({ phase: "readback", fieldName: request.fieldName, destinationId: destination.id });
        let actual: string | null;
        try {
          actual = await this.port.readBackField({
            destination,
            fieldName: destination.fieldName,
          }, signal);
        } catch {
          actual = null;
        }
        if (actual === null) {
          appendStatus = "unverified";
          appendReason = "READBACK_UNAVAILABLE";
        } else if (actual !== source.value) {
          appendStatus = "unverified";
          appendReason = "READBACK_MISMATCH";
        }
      }
    } catch {
      appendStatus = "unverified";
      appendReason = "APPEND_PARTIAL_UNKNOWN";
    } finally {
      let cleared = false;
      try {
        this.progress({ phase: "clear-temp", fieldName: request.fieldName, destinationId: destination.id });
        cleared = await this.withCleanupDeadline((cleanupSignal) =>
          this.port.clearTemporary({ destination, fieldName: destination.fieldName }, cleanupSignal),
        );
      } catch {
        cleared = false;
      }
      if (!cleared) {
        appendStatus = "blocked";
        appendReason = "CLEANUP_FAILED";
      }
    }
    if (signal.aborted) {
      const aborted = appendAttempted
        ? this.finish("unverified", "ABORTED_AFTER_INPUT", withDestination)
        : this.finish("cancelled", "ABORTED", withDestination);
      return { ...aborted, payloadDigest };
    }
    const result = this.finish(appendStatus, appendReason, withDestination);
    return {
      ...result,
      transferred: appendStatus === "done",
      payloadDigest,
    };
  }

  private validRequest(request: ScreenTransferRequest): boolean {
    return (
      nonEmpty(request.runId, 96) &&
      nonEmpty(request.sessionId, 96) &&
      nonEmpty(request.sourceId, 96) &&
      nonEmpty(request.sourceInstance, 160) &&
      nonEmpty(request.fieldName, MAX_FIELD_NAME) &&
      nonEmpty(request.expectedVersion, 160) &&
      Number.isSafeInteger(request.revision) &&
      request.revision >= 0 &&
      Number.isSafeInteger(request.epoch) &&
      request.epoch >= 0
    );
  }

  private validSource(
    source: ScreenTransferSourceState,
    request: ScreenTransferRequest,
  ): boolean {
    return Boolean(
      source.ok &&
      source.sourceId === request.sourceId &&
      source.instance === request.sourceInstance &&
      source.fieldName === request.fieldName &&
      source.version === request.expectedVersion &&
      nonEmpty(source.version, 160) &&
      typeof source.value === "string" &&
      codePoints(source.value) > 0 &&
      codePoints(source.value) <= MAX_FIELD_VALUE &&
      (source.label === undefined || nonEmpty(source.label, 160)) &&
      nonEmpty(source.fieldName, MAX_FIELD_NAME),
    );
  }

  private sameSource(
    before: ScreenTransferSourceState,
    after: ScreenTransferSourceState,
  ): boolean {
    return Boolean(
      after.ok &&
      after.sourceId === before.sourceId &&
      after.instance === before.instance &&
      after.version === before.version &&
      after.fieldName === before.fieldName &&
      after.value === before.value,
    );
  }

  private validDestination(destination: ScreenTransferDestination): boolean {
    return Boolean(
      nonEmpty(destination.id, 96) &&
      nonEmpty(destination.instance, 160) &&
      nonEmpty(destination.label, 160) &&
      nonEmpty(destination.fieldName, MAX_FIELD_NAME),
    );
  }

  private validDestinationObservation(
    state: ScreenTransferDestinationState,
    destination: ScreenTransferDestination,
  ): boolean {
    return Boolean(
      state.ok &&
      state.id === destination.id &&
      state.instance === destination.instance &&
      state.fieldName === destination.fieldName &&
      state.editable === true &&
      nonEmpty(state.observationVersion, 160),
    );
  }

  private async sourceCleanup(
    request: ScreenTransferRequest,
    signal: AbortSignal,
  ): Promise<{ readonly ok: boolean; readonly cleared: boolean }> {
    try {
      return await this.withCleanupDeadline((cleanupSignal) =>
        this.port.cancelSourceInput({
          sourceId: request.sourceId,
          instance: request.sourceInstance,
        }, this.combineSignals(signal, cleanupSignal)),
      );
    } catch {
      return { ok: false, cleared: false };
    }
  }

  private async withCleanupDeadline<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        run(controller.signal),
        new Promise<T>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error("TRANSFER_CLEANUP_TIMEOUT"));
          }, this.cleanupTimeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private combineSignals(left: AbortSignal, right: AbortSignal): AbortSignal {
    if (left.aborted) return left;
    if (right.aborted) return right;
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    left.addEventListener("abort", abort, { once: true });
    right.addEventListener("abort", abort, { once: true });
    return controller.signal;
  }

  private async safeCancelApproval(token: string | undefined): Promise<void> {
    if (!token) return;
    try {
      await this.port.cancelApproval(token);
    } catch {
      // 取消失败不能把已失效的批准继续用于输入。
    }
  }

  private finish(
    status: ScreenTransferResult["status"],
    reason: string,
    base: {
      readonly fieldName: string;
      readonly sourceId: string;
      readonly destinationId?: string;
    },
  ): ScreenTransferResult {
    this.progress({
      phase: status === "cancelled" ? "cancelled" : status === "done" ? "done" : "blocked",
      reason,
      fieldName: base.fieldName,
      ...(base.destinationId ? { destinationId: base.destinationId } : {}),
    });
    return {
      status,
      reason,
      transferred: false,
      fieldName: base.fieldName,
      sourceId: base.sourceId,
      ...(base.destinationId ? { destinationId: base.destinationId } : {}),
    };
  }

  private progress(event: ScreenTransferProgress): void {
    try {
      this.options.onProgress?.(event);
    } catch {
      // 进度展示失败不能改变授权与输入边界。
    }
  }
}
