/**
 * 单槽最新值队列。屏幕帧永远只保留最新一份，慢消费者不能累积原始画面。
 */
export class Latest<T> {
  private value: T | undefined;

  constructor(private readonly free: (value: T) => void) {}

  take(): T | undefined {
    const value = this.value;
    this.value = undefined;
    return value;
  }

  put(value: T): void {
    const previous = this.value;
    this.value = value;
    if (previous !== undefined) this.free(previous);
  }

  clear(): void {
    const previous = this.take();
    if (previous !== undefined) this.free(previous);
  }
}

export interface FrameHubOptions<T> {
  capture(epoch: number, waitMs: number): Promise<T | null>;
  release(value: T): void;
  /** 每次抓取结束后动态决定下一次间隔，便于由变化门控切换 20/10/2 Hz。 */
  cadence(): number;
  onCaptureError?(code: "CAPTURE_FAILED"): void;
  /** 最新槽放入新值后通知消费者；消费者仍需 take 取得所有权并负责 release。 */
  onAvailable?(): void;
}

function unrefTimer(timer: unknown): void {
  const maybe = timer as { unref?: () => void } | null;
  maybe?.unref?.();
}

/**
 * 单飞、最新优先的帧抓取调度器。
 * 任意时刻只有一个 capture 在途；繁忙期间的重复唤醒只保留一次立即补抓。
 */
export class FrameHub<T> {
  private readonly latest: Latest<T>;
  private active = false;
  private nextEpoch = 0;
  private activeEpoch = 0;
  private inFlight = false;
  private wakePending = false;
  private waitingSince = 0;
  private timer: unknown;
  private abortSignal: AbortSignal | undefined;
  private abortListener: (() => void) | undefined;

  constructor(private readonly options: FrameHubOptions<T>) {
    this.latest = new Latest<T>((value) => options.release(value));
  }

  get running(): boolean {
    return this.active;
  }

  start(signal: AbortSignal): void {
    this.stop();
    if (signal.aborted) return;
    this.active = true;
    this.activeEpoch = ++this.nextEpoch;
    this.abortSignal = signal;
    this.abortListener = (): void => this.stop();
    signal.addEventListener("abort", this.abortListener, { once: true });
    void this.captureNow(this.activeEpoch, 0);
  }

  wake(): void {
    if (!this.active) return;
    if (this.inFlight) {
      this.wakePending = true;
      return;
    }
    this.clearTimer();
    this.schedule(this.activeEpoch, 0);
  }

  take(): T | undefined {
    return this.latest.take();
  }

  stop(): void {
    this.active = false;
    this.activeEpoch = 0;
    this.wakePending = false;
    this.clearTimer();
    if (this.abortSignal && this.abortListener) {
      this.abortSignal.removeEventListener("abort", this.abortListener);
    }
    this.abortSignal = undefined;
    this.abortListener = undefined;
    this.latest.clear();
  }

  private async captureNow(epoch: number, waitMs: number): Promise<void> {
    if (!this.active || epoch !== this.activeEpoch || this.inFlight) return;
    this.clearTimer();
    this.inFlight = true;
    this.wakePending = false;
    let value: T | null = null;
    try {
      value = await this.options.capture(epoch, Math.max(0, waitMs));
    } catch {
      this.options.onCaptureError?.("CAPTURE_FAILED");
    }
    if (value !== null) {
      if (this.active && epoch === this.activeEpoch) {
        this.latest.put(value);
        this.options.onAvailable?.();
      }
      else this.options.release(value);
    }
    this.inFlight = false;
    if (!this.active || epoch !== this.activeEpoch) return;
    const immediate = this.wakePending;
    this.wakePending = false;
    this.schedule(epoch, immediate ? 0 : this.readCadence());
  }

  private readCadence(): number {
    try {
      const value = Number(this.options.cadence());
      return Number.isFinite(value) ? Math.max(16, Math.min(60_000, Math.round(value))) : 500;
    } catch {
      return 500;
    }
  }

  private schedule(epoch: number, delay: number): void {
    if (!this.active || epoch !== this.activeEpoch) return;
    this.clearTimer();
    const wait = Number.isFinite(delay) ? Math.max(0, Math.min(60_000, Math.round(delay))) : 500;
    const timer = setTimeout(() => {
      this.timer = undefined;
      void this.captureNow(epoch, performance.now() - this.waitingSince);
    }, wait);
    this.waitingSince = performance.now();
    this.timer = timer;
    unrefTimer(timer);
  }

  private clearTimer(): void {
    if (this.timer === undefined) return;
    clearTimeout(this.timer as ReturnType<typeof setTimeout>);
    this.timer = undefined;
  }
}
