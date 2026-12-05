/**
 * 审批（Approval）内核：一次请求，多端应答，一次结算。
 *
 * 现状缺口：`PermRequestBus`（services/chat.ts）只支持「一个弹窗点一次」——
 *   桌面主窗、独立 Agent 窗、未来的移动端如果同时在线，谁点都行、且没人点就挂到超时。
 *   更糟的是：窗口重连后无法知道「还有哪些确认没答」，只能等超时。
 *
 * 这里按 dsh / dsh-Go 的实证语义固定四件事：
 *   ① **eventId 幂等**：同一个 eventId 重复 request 返回同一个 Promise（重连/重试不会多问一次）；
 *   ② **多端投票 + pass**：某端可以「交给别人」（pass）；所有在线投票端都 pass 才落回默认（默认拒绝）；
 *   ③ **结算只发生一次**：迟到/重复的 respond 返回 false，不改变已结算结果；
 *   ④ **每次结算都可审计**：settledBy 记录是谁（客户端/超时/清理）结的，事件里要能看见。
 *
 * 铁律：**默认拒绝**。没有通道、没人应答、投票端全部 pass —— 一律 deny（fail-closed）。
 * 这条不能由调用方配置成 allow，否则「无人应答」会变成最宽松的授权。
 */

/** 单次确认的选择。allow-session = 本会话内同类操作不再询问（敏感步骤由上层降级为 allow-once）。 */
export type ApprovalChoice = "allow-once" | "allow-session" | "deny";

/** 谁结的这次确认（审计/时间线用）。 */
export type ApprovalSettledBy = "client" | "timeout" | "cleared" | "vote-exhausted";

export interface ApprovalRequest {
  /** 幂等键：同一个确认在重连/重试时必须复用同一个值。 */
  eventId: string;
  toolName: string;
  target?: string;
  reason?: string;
  /** 本次超时（ms）；缺省用 broker 默认值。 */
  timeoutMs?: number;
  /** 本次允许答复的端（缺省用 broker 默认投票端集合）。 */
  voters?: readonly string[];
}

export interface ApprovalOutcome {
  choice: ApprovalChoice;
  customReason?: string;
  /** 结案来源：客户端点击 / 超时 / 会话终止 / 所有端 pass。 */
  settledBy: ApprovalSettledBy;
  /** 点下这一下的端（settledBy=client 时才有）。 */
  by?: string;
}

export interface PendingApproval {
  eventId: string;
  toolName: string;
  target?: string;
  reason?: string;
  /** 还没表态的端。 */
  awaiting: string[];
  requestedAt: number;
}

export interface ApprovalBrokerOptions {
  /** 默认超时（ms）。超时一律按 deny 结算。 */
  timeoutMs?: number;
  /** 默认投票端（"ui" / "desktop" / "mobile"…）。 */
  voters?: readonly string[];
  /** 结算回调（推事件、出队弹窗）。异常被吞掉，不影响结算本身。 */
  onSettled?: (outcome: ApprovalOutcome & { eventId: string }) => void;
  /** 新增确认时的回调（用于向所有在线端广播）。 */
  onRequested?: (pending: PendingApproval) => void;
  /** 可注入时钟（测试确定性）。 */
  now?: () => number;
}

interface PendingEntry {
  request: ApprovalRequest;
  voters: Set<string>;
  resolve: (outcome: ApprovalOutcome) => void;
  promise: Promise<ApprovalOutcome>;
  timer: ReturnType<typeof setTimeout> | null;
  requestedAt: number;
}

const DEFAULT_TIMEOUT_MS = 300_000;
const DEFAULT_VOTERS: readonly string[] = ["ui"];

export class ApprovalBroker {
  private readonly pending = new Map<string, PendingEntry>();
  private readonly timeoutMs: number;
  private readonly defaultVoters: readonly string[];
  private readonly now: () => number;

  constructor(private readonly opts: ApprovalBrokerOptions = {}) {
    this.timeoutMs = Math.max(1, Math.floor(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    this.defaultVoters = opts.voters && opts.voters.length > 0 ? [...opts.voters] : DEFAULT_VOTERS;
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * 发起一次确认。
   *
   * 同一个 eventId 再次调用（重连、重试、另一个端刷新）返回**同一个 Promise**，
   * 不会产生第二个弹窗、也不会重置超时——否则「重连」会变成「无限续命」。
   */
  request(request: ApprovalRequest): Promise<ApprovalOutcome> {
    const existing = this.pending.get(request.eventId);
    if (existing) return existing.promise;
    const voters = new Set(request.voters && request.voters.length > 0 ? request.voters : this.defaultVoters);
    let resolve!: (outcome: ApprovalOutcome) => void;
    const promise = new Promise<ApprovalOutcome>((res) => {
      resolve = res;
    });
    const entry: PendingEntry = {
      request,
      voters,
      resolve,
      promise,
      timer: null,
      requestedAt: this.now(),
    };
    const timeout = Math.max(1, Math.floor(request.timeoutMs ?? this.timeoutMs));
    entry.timer = setTimeout(() => {
      this.settle(request.eventId, {
        choice: "deny",
        customReason: `确认超时（${timeout}ms），按拒绝结算`,
        settledBy: "timeout",
      });
    }, timeout);
    entry.timer.unref?.();
    this.pending.set(request.eventId, entry);
    try {
      this.opts.onRequested?.(this.snapshot(entry));
    } catch {
      // 广播失败不影响确认本身（客户端可以靠 pending() 补拉）
    }
    return promise;
  }

  /**
   * 某端表态。
   *
   * 语义：
   *   · 未知 eventId / 已结算 / 该端不在投票集合 / 该端已经 pass 过 → false（幂等，不报错）；
   *   · deny 与 allow 一样立即结算（不需要等其它端：拒绝是安全方向，越早结算越好）；
   *   · pass 只移除自己；所有端都 pass 时按**默认拒绝**结算。
   */
  respond(eventId: string, voter: string, choice: ApprovalChoice | "pass", customReason?: string): boolean {
    const entry = this.pending.get(eventId);
    if (!entry) return false;
    if (!entry.voters.has(voter)) return false;
    if (choice === "pass") {
      entry.voters.delete(voter);
      if (entry.voters.size === 0) {
        this.settle(eventId, {
          choice: "deny",
          customReason: customReason ?? "所有端都把确认交给对方，按拒绝结算",
          settledBy: "vote-exhausted",
        });
      }
      return true;
    }
    this.settle(eventId, { choice, settledBy: "client", by: voter, ...(customReason ? { customReason } : {}) });
    return true;
  }

  /** 当前未结算的确认（重连的端据此恢复弹窗，不必等用户重新触发）。 */
  list(): PendingApproval[] {
    return [...this.pending.values()].map((entry) => this.snapshot(entry));
  }

  has(eventId: string): boolean {
    return this.pending.has(eventId);
  }

  /** 会话终止/应用退出：全部按拒绝结算并通知（避免残留遮罩与悬挂的工具调用）。 */
  clearAll(reason = "会话终止，按拒绝结算"): number {
    const ids = [...this.pending.keys()];
    for (const eventId of ids) {
      this.settle(eventId, { choice: "deny", customReason: reason, settledBy: "cleared" });
    }
    return ids.length;
  }

  get size(): number {
    return this.pending.size;
  }

  private snapshot(entry: PendingEntry): PendingApproval {
    return {
      eventId: entry.request.eventId,
      toolName: entry.request.toolName,
      ...(entry.request.target ? { target: entry.request.target } : {}),
      ...(entry.request.reason ? { reason: entry.request.reason } : {}),
      awaiting: [...entry.voters],
      requestedAt: entry.requestedAt,
    };
  }

  private settle(eventId: string, outcome: ApprovalOutcome): void {
    const entry = this.pending.get(eventId);
    if (!entry) return;
    this.pending.delete(eventId);
    if (entry.timer) clearTimeout(entry.timer);
    entry.resolve(outcome);
    try {
      this.opts.onSettled?.({ ...outcome, eventId });
    } catch {
      // 通知失败不能影响结算结果
    }
  }
}
