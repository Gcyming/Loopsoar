/**
 * 登录失败锁定——纯逻辑，零 I/O。
 *
 * 规则：窗口期内连续 N 次失败 → 全局锁定；锁定期间任何凭据都不放行（正确密码也不行）。
 *
 * 为什么是**全局**锁定而不是按来源 IP：请求经隧道进来时源地址全是 127.0.0.1
 * （Cloudflare Tunnel / 本机反代），按 IP 计数等于没做。代价是「攻击者故意错 3 次就能把你锁在外面」，
 * 属于拿可用性换抗暴力破解；而能解锁的人本来就有这台机器的交互访问权，所以这个交换是划算的。
 *
 * 解锁只在本机：设置页「解除锁定」或命令行工具。远程侧没有任何解锁端点。
 */

export interface LockoutRecord {
  at: number;
  origin: string;
}

export interface LockoutState {
  /** 窗口期内的失败记录（按时间升序）。 */
  failures: LockoutRecord[];
  locked: boolean;
  lockedAt: number | null;
  lockedReason: string;
  lastSuccessAt: number | null;
}

export const DEFAULT_MAX_FAILURES = 3;
export const DEFAULT_FAILURE_WINDOW_MS = 30 * 60 * 1000;

export interface LockoutStore {
  read(): unknown;
  save(state: LockoutState): void;
}

export interface LockoutOptions {
  maxFailures?: number;
  windowMs?: number;
  now?: () => number;
}

export class LockoutController {
  private readonly store: LockoutStore;
  private readonly maxFailures: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private state: LockoutState;

  constructor(store: LockoutStore, options: LockoutOptions = {}) {
    this.store = store;
    this.maxFailures = options.maxFailures ?? DEFAULT_MAX_FAILURES;
    this.windowMs = options.windowMs ?? DEFAULT_FAILURE_WINDOW_MS;
    this.now = options.now ?? (() => Date.now());
    this.state = this.#load();
  }

  #load(): LockoutState {
    const raw = this.store.read();
    if (raw && typeof raw === "object") {
      const r = raw as Partial<LockoutState>;
      return {
        failures: Array.isArray(r.failures)
          ? r.failures
              .filter((f): f is LockoutRecord => !!f && typeof (f as LockoutRecord).at === "number")
              .map((f) => ({ at: f.at, origin: typeof f.origin === "string" ? f.origin : "?" }))
          : [],
        locked: r.locked === true,
        lockedAt: typeof r.lockedAt === "number" ? r.lockedAt : null,
        lockedReason: typeof r.lockedReason === "string" ? r.lockedReason : "",
        lastSuccessAt: typeof r.lastSuccessAt === "number" ? r.lastSuccessAt : null,
      };
    }
    return { failures: [], locked: false, lockedAt: null, lockedReason: "", lastSuccessAt: null };
  }

  #save(): void {
    this.store.save(this.state);
  }

  /** 丢掉窗口外的失败记录（窗口滑动，不是固定周期重置）。 */
  #prune(): void {
    const cutoff = this.now() - this.windowMs;
    const kept = this.state.failures.filter((f) => f.at >= cutoff);
    if (kept.length !== this.state.failures.length) this.state.failures = kept;
  }

  status(): {
    locked: boolean;
    failures: number;
    maxFailures: number;
    remaining: number;
    lockedAt: number | null;
    lockedReason: string;
    lastSuccessAt: number | null;
    windowMs: number;
  } {
    this.#prune();
    return {
      locked: this.state.locked,
      failures: this.state.failures.length,
      maxFailures: this.maxFailures,
      remaining: Math.max(0, this.maxFailures - this.state.failures.length),
      lockedAt: this.state.lockedAt,
      lockedReason: this.state.lockedReason,
      lastSuccessAt: this.state.lastSuccessAt,
      windowMs: this.windowMs,
    };
  }

  /** 已锁定？（每个受保护请求先问这个） */
  isLocked(): boolean {
    this.#prune();
    return this.state.locked;
  }

  /**
   * 记一次失败。返回记录后的状态，方便直接拼进 401 响应
   * （告诉用户「还能试几次」，而不是让他自己数）。
   */
  recordFailure(origin: string): ReturnType<LockoutController["status"]> {
    this.#prune();
    this.state.failures.push({ at: this.now(), origin });
    if (this.state.failures.length >= this.maxFailures && !this.state.locked) {
      this.state.locked = true;
      this.state.lockedAt = this.now();
      this.state.lockedReason = this.maxFailures + " 次凭据错误";
    }
    this.#save();
    return this.status();
  }

  /** 登录成功：清空失败计数（不继承旧的 N 次）。 */
  recordSuccess(): void {
    this.state.failures = [];
    this.state.lastSuccessAt = this.now();
    this.#save();
  }

  /** 本机解锁：清锁定 + 清计数。 */
  unlock(): ReturnType<LockoutController["status"]> {
    this.state = { failures: [], locked: false, lockedAt: null, lockedReason: "", lastSuccessAt: this.state.lastSuccessAt };
    this.#save();
    return this.status();
  }
}
