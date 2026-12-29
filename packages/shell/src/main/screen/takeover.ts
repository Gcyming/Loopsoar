export type PhysicalActivityKind = "mouse" | "keyboard" | "wheel";

export interface ActivityProbe {
  /** 探针不可用时返回 false，调用方必须禁用真实输入。 */
  start(
    listener: (kind: PhysicalActivityKind) => void,
    onUnavailable?: () => void,
  ): boolean;
  stop(): void;
}

interface ActiveTakeover {
  readonly onTakeover: (reason: string) => void;
  readonly signal?: AbortSignal;
  readonly abortListener?: () => void;
}

/**
 * 物理输入活动与屏幕运行之间的接管闸：
 * 活动触发后先停止探针、释放本轮输入，再通知协调器撤销旧运行。
 */
export class ScreenTakeoverController {
  private session: ActiveTakeover | null = null;

  constructor(private readonly probe: ActivityProbe) {}

  get active(): boolean {
    return this.session !== null;
  }

  start(
    onTakeover: (reason: string) => void,
    signal?: AbortSignal,
  ): boolean {
    if (this.session) this.stop();
    if (signal?.aborted) return false;
    const listener = (kind: PhysicalActivityKind): void => {
      this.takeover(`physical:${kind}`);
    };
    let started = false;
    try {
      started = this.probe.start(listener, () => this.takeover("probe:unavailable"));
    } catch {
      started = false;
    }
    if (!started) {
      this.probe.stop();
      return false;
    }
    const abortListener = signal ? (() => this.stop()) : undefined;
    signal?.addEventListener("abort", abortListener!, { once: true });
    this.session = { onTakeover, signal, ...(abortListener ? { abortListener } : {}) };
    return true;
  }

  takeover(reason: string): boolean {
    const session = this.session;
    if (!session) return false;
    this.detach(session);
    try {
      session.onTakeover(reason);
    } catch {
      // 取消失败也不能恢复旧的屏幕输入权。
    }
    return true;
  }

  stop(): void {
    const session = this.session;
    if (!session) return;
    this.detach(session);
  }

  private detach(session: ActiveTakeover): void {
    if (this.session === session) this.session = null;
    try {
      this.probe.stop();
    } catch {
      // 探针退出失败时仍保持当前运行已撤销。
    }
    if (session.signal && session.abortListener) {
      session.signal.removeEventListener("abort", session.abortListener);
    }
  }
}
