import type {
  ScreenApprovalDesktop,
  ScreenTransferApproval,
} from "loopsoar-contracts";

export type ScreenApprovalDecision = "allowOnce" | "deny";

export interface ScreenApprovalBinding {
  readonly runId: string;
  readonly revision: number;
  readonly epoch: number;
  readonly scopeId: string;
  readonly target: string;
  readonly actionDigest: string;
  readonly consequence: string;
  readonly focusToken: string;
  readonly transfer?: ScreenTransferApproval;
  readonly desktop?: ScreenApprovalDesktop;
}

export interface ScreenPendingApproval {
  readonly requestId: string;
  readonly runId: string;
  readonly target: string;
  readonly consequence: string;
  readonly expiresAt: number;
  readonly transfer?: ScreenTransferApproval;
  readonly desktop?: ScreenApprovalDesktop;
}

export interface ScreenApprovalRequest {
  readonly requestId: string;
  readonly decision: Promise<ScreenApprovalDecision>;
}

export interface ScreenApprovalTableOptions {
  timeoutMs?: number;
  now?: () => number;
  id?: () => string;
  onPending?: (pending: readonly ScreenPendingApproval[]) => void;
}

interface PendingEntry {
  readonly requestId: string;
  readonly binding: ScreenApprovalBinding;
  readonly key: string;
  readonly expiresAt: number;
  readonly promise: Promise<ScreenApprovalDecision>;
  readonly resolve: (decision: ScreenApprovalDecision) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

const MAX_APPROVAL_TTL_MS = 180_000;

function bindingKey(binding: ScreenApprovalBinding): string | null {
  const strings = [
    binding.runId,
    binding.scopeId,
    binding.target,
    binding.actionDigest,
    binding.consequence,
    binding.focusToken,
  ];
  if (
    strings.some((value) => typeof value !== "string" || !value.trim()) ||
    !Number.isSafeInteger(binding.revision) ||
    !Number.isSafeInteger(binding.epoch) ||
    binding.revision < 0 ||
    binding.epoch < 0
  ) {
    return null;
  }
  if (binding.transfer) {
    const transfer = binding.transfer;
    if (
      [
        transfer.sourceId,
        transfer.sourceLabel,
        transfer.fieldName,
        transfer.valuePreview,
        transfer.destinationId,
        transfer.destinationLabel,
        transfer.destinationField,
      ].some((value) => typeof value !== "string" || !value.trim())
    ) {
      return null;
    }
  }
  if (binding.desktop) {
    if (
      typeof binding.desktop.process !== "string" ||
      !binding.desktop.process.trim() ||
      typeof binding.desktop.windowTitle !== "string" ||
      binding.desktop.windowTitle.length > 240
    ) {
      return null;
    }
  }
  return JSON.stringify([
    binding.runId,
    binding.revision,
    binding.epoch,
    binding.scopeId,
    binding.target,
    binding.actionDigest,
    binding.consequence,
    binding.focusToken,
    binding.transfer ?? null,
    binding.desktop ?? null,
  ]);
}

/**
 * 本机屏幕动作的一次性批准表。
 * 批准绑定完整动作与观察代号，只允许消费一次；它独立于通用 AskBus，
 * 不会出现在远端 asks.list，也不能被模型构造的布尔“已批准”绕过。
 */
export class ScreenApprovalTable {
  private readonly pendingById = new Map<string, PendingEntry>();
  private readonly pendingByKey = new Map<string, string>();
  private readonly grants = new Map<string, { readonly runId: string; readonly key: string }>();
  private readonly now: () => number;
  private readonly id: () => string;
  private readonly timeoutMs: number;
  private serial = 0;

  constructor(private readonly options: ScreenApprovalTableOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.id = options.id ?? (() => `req-${Date.now().toString(36)}-${(++this.serial).toString(36)}`);
    this.timeoutMs = Math.max(1, Math.min(MAX_APPROVAL_TTL_MS, Math.floor(options.timeoutMs ?? MAX_APPROVAL_TTL_MS)));
  }

  request(binding: ScreenApprovalBinding): ScreenApprovalRequest {
    const key = bindingKey(binding);
    if (!key) {
      return { requestId: "invalid", decision: Promise.resolve("deny") };
    }
    const existingId = this.pendingByKey.get(key);
    if (existingId) {
      const existing = this.pendingById.get(existingId);
      if (existing) return { requestId: existing.requestId, decision: existing.promise };
    }
    // 同一运行里换了动作/焦点：旧卡立即作废，不能留下两个同时可批准的目标。
    for (const entry of [...this.pendingById.values()]) {
      if (entry.binding.runId === binding.runId) this.denyEntry(entry);
    }

    let requestId = this.id();
    while (!requestId || this.pendingById.has(requestId)) requestId = `${this.id()}-${++this.serial}`;
    let resolve!: (decision: ScreenApprovalDecision) => void;
    const promise = new Promise<ScreenApprovalDecision>((done) => {
      resolve = done;
    });
    const expiresAt = this.now() + this.timeoutMs;
    const entry: PendingEntry = {
      requestId,
      binding,
      key,
      expiresAt,
      promise,
      resolve,
      timer: null,
    };
    entry.timer = setTimeout(() => {
      if (this.pendingById.get(requestId) === entry) this.denyEntry(entry);
    }, this.timeoutMs);
    entry.timer.unref?.();
    this.pendingById.set(requestId, entry);
    this.pendingByKey.set(key, requestId);
    this.notify();
    return { requestId, decision: promise };
  }

  answer(runId: string, requestId: string, decision: ScreenApprovalDecision): boolean {
    const entry = this.pendingById.get(requestId);
    if (!entry || entry.binding.runId !== runId) return false;
    this.removePending(entry);
    if (decision === "allowOnce") {
      this.grants.set(requestId, { runId: entry.binding.runId, key: entry.key });
    }
    entry.resolve(decision === "allowOnce" ? "allowOnce" : "deny");
    this.notify();
    return true;
  }

  consume(requestId: string, binding: ScreenApprovalBinding): boolean {
    const grant = this.grants.get(requestId);
    if (!grant) return false;
    const key = bindingKey(binding);
    // 任何字段不一致都烧掉旧批准，防止“先批准 10 元、再拿令牌执行 99 元”。
    this.grants.delete(requestId);
    return Boolean(key && grant.runId === binding.runId && grant.key === key);
  }

  invalidateRun(runId: string): void {
    for (const entry of [...this.pendingById.values()]) {
      if (entry.binding.runId === runId) this.denyEntry(entry);
    }
    for (const [requestId, grant] of [...this.grants]) {
      if (grant.runId === runId) this.grants.delete(requestId);
    }
  }

  /** 只撤销一个批准请求，用于批准后目标/内容变化时的精确作废。 */
  revoke(requestId: string): boolean {
    const pending = this.pendingById.get(requestId);
    if (pending) {
      this.denyEntry(pending);
      return true;
    }
    return this.grants.delete(requestId);
  }

  clear(): void {
    for (const entry of [...this.pendingById.values()]) this.denyEntry(entry, false);
    this.grants.clear();
    this.notify();
  }

  pending(): ScreenPendingApproval[] {
    return [...this.pendingById.values()].map((entry) => ({
      requestId: entry.requestId,
      runId: entry.binding.runId,
      target: entry.binding.target,
      consequence: entry.binding.consequence,
      expiresAt: entry.expiresAt,
      ...(entry.binding.transfer ? { transfer: entry.binding.transfer } : {}),
      ...(entry.binding.desktop ? { desktop: entry.binding.desktop } : {}),
    }));
  }

  private denyEntry(entry: PendingEntry, notify = true): void {
    if (this.pendingById.get(entry.requestId) !== entry) return;
    this.removePending(entry);
    entry.resolve("deny");
    if (notify) this.notify();
  }

  private removePending(entry: PendingEntry): void {
    this.pendingById.delete(entry.requestId);
    if (this.pendingByKey.get(entry.key) === entry.requestId) this.pendingByKey.delete(entry.key);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }

  private notify(): void {
    try {
      this.options.onPending?.(this.pending());
    } catch {
      // UI 推送不是批准状态的事实来源。
    }
  }
}
