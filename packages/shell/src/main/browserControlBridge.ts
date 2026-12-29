/**
 * 控制权状态机 → 接管锁（壳层适配）。
 *
 * 为什么需要这一层：内核里的 `BrowserControl`（idle/agent/user/paused）与壳层的
 * `lockForSession(boolean)` 是两套表示。此前"谁在操作页面"散落在
 * `agentTurnSessions` 集合、`busy` 标志和锁布尔量里，多端（桌面/独立窗/未来的移动端）
 * 各自猜。这里把状态机作为**唯一事实**，由它单向驱动锁：
 *
 *   状态         锁     语义
 *   agent        true   Agent 拥有页面：用户输入被浮层拦住
 *   user         false 用户显式接管：Agent 的动作在工具层被拒（不是暂停）
 *   paused       false 用户暂停：谁也不动手，保留现场
 *   idle         false 没人在操作
 *
 * 铁律（与内核一致，这里只是执行者）：
 *   · Agent 不能进入 user（必须由用户发起）——状态机自己会拒，这里不兜底放行；
 *   · 暂停/接管的记录不会因"本轮结束"被清掉（release 对 user 态直接返回失败）；
 *   · 锁推送失败只记日志：页面还没就绪是时序问题，不该让会话启动失败。
 */
import { BrowserControlRegistry, type BrowserControlSnapshot, type BrowserControlTransition } from "loopsoar-core/browser";

export interface BrowserControlBridgeOptions {
  /** 实际推锁（壳层 browserHost.lockForSession）。 */
  lock: (sessionId: string, locked: boolean, label?: string) => Promise<void> | void;
  /** 锁提示文案（主进程拿不到渲染层词典）。 */
  label?: (state: BrowserControlSnapshot) => string;
  now?: () => number;
  onError?: (sessionId: string, err: unknown) => void;
  /** 屏幕模式持有用户可随时接管的输入权时不启用旧的整页拦截锁。 */
  screenMode?: (sessionId: string) => boolean;
}

export interface BrowserControlBridge {
  /** 一轮任务开始：取得控制权并上锁（用户接管中则不上锁，也不抢）。 */
  acquire(sessionId: string, reason?: string): BrowserControlTransition;
  /** 一轮结束：回到 idle 并解锁（用户接管态保持不变，返回 ok:false）。 */
  release(sessionId: string, reason?: string): BrowserControlTransition;
  /** 用户点击页面（接管）：解锁，Agent 后续动作被拒。 */
  takeover(sessionId: string, by?: string): BrowserControlTransition;
  /** 用户交还：回到 agent 并上锁。 */
  handBack(sessionId: string): BrowserControlTransition;
  pause(sessionId: string, reason?: string): BrowserControlTransition;
  resume(sessionId: string): BrowserControlTransition;
  /** 当前是否允许 Agent 动手（工具层据此给可读拒绝，不必读锁）。 */
  canAct(sessionId: string): boolean;
  snapshot(sessionId: string): BrowserControlSnapshot;
  /** 会话销毁：丢掉状态，避免重建会话继承"幽灵接管"。 */
  drop(sessionId: string): boolean;
  snapshots(): BrowserControlSnapshot[];
}

const DEFAULT_LABEL = (state: BrowserControlSnapshot): string =>
  state.reason || (state.state === "agent" ? "Agent 正在操作此页面" : "Agent 已暂停");

export function lockPage(agentOwns: boolean, screenRun: boolean): boolean {
  return agentOwns && !screenRun;
}

export function createBrowserControlBridge(opts: BrowserControlBridgeOptions): BrowserControlBridge {
  const registry = new BrowserControlRegistry(opts.now ?? (() => Date.now()));

  /** 状态机的新状态 → 推锁。锁失败只记账（时序问题，不让调用方失败）。 */
  const sync = (sessionId: string): void => {
    const snapshot = registry.get(sessionId).snapshot();
    const locked = lockPage(snapshot.state === "agent", opts.screenMode?.(sessionId) === true);
    try {
      void Promise.resolve(opts.lock(sessionId, locked, locked ? (opts.label?.(snapshot) ?? DEFAULT_LABEL(snapshot)) : undefined)).catch(
        (err: unknown) => opts.onError?.(sessionId, err),
      );
    } catch (err) {
      opts.onError?.(sessionId, err);
    }
  };

  const run = (sessionId: string, action: (control: ReturnType<BrowserControlRegistry["get"]>) => BrowserControlTransition): BrowserControlTransition => {
    const sid = String(sessionId ?? "").trim();
    if (!sid) {
      return {
        ok: false,
        snapshot: { tabId: "", state: "idle", by: "system", reason: "", at: 0 },
        error: "缺少会话 id",
      };
    }
    const control = registry.get(sid);
    const result = action(control);
    // 即使迁移被拒也同步：状态可能保持不变，但页面可能刚刚创建（新标签需要补注入）。
    sync(sid);
    return result;
  };

  return {
    acquire: (sessionId, reason) => run(sessionId, (control) => control.acquire(reason)),
    release: (sessionId, reason) => run(sessionId, (control) => control.release(reason)),
    takeover: (sessionId, by) => run(sessionId, (control) => control.takeover(by)),
    handBack: (sessionId) => run(sessionId, (control) => control.handBack()),
    pause: (sessionId, reason) => run(sessionId, (control) => control.pause(reason)),
    resume: (sessionId) => run(sessionId, (control) => control.resume()),
    canAct: (sessionId) => registry.get(String(sessionId ?? "")).canAct("agent"),
    snapshot: (sessionId) => registry.get(String(sessionId ?? "")).snapshot(),
    drop: (sessionId) => registry.drop(String(sessionId ?? "")),
    snapshots: () => registry.snapshots(),
  };
}
