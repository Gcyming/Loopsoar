/**
 * 浏览器控制权状态机（Agent ↔ 用户，内核层，纯逻辑）。
 *
 * 为什么需要显式状态机：
 *   Loopsoar 现在靠「接管锁 + 呼吸灯」隐式表达控制权（`browserAdapter/userLock.ts`），
 *   实际状态散落在壳层的几个布尔量与 UI 的 busy 标志里。多个端（桌面/移动/独立窗）同时在线时，
 *   「现在是 Agent 在操作，还是我在操作」必须是一个**可同步的事实**，而不是每端各自猜。
 *
 * 四态（对标 Comet 的 sidecar 开关 / Atlas 的 agent mode）：
 *   idle        — 没有人在操作页面（Agent 空闲，用户可以自由操作）
 *   agent       — Agent 拥有该标签：用户输入被拦（接管锁），Agent 动作放行
 *   user        — 用户显式夺回：Agent 动作被拒（不是暂停，而是让渡）
 *   paused      — Agent 被用户暂停：谁也不动手，保留现场等恢复
 *
 * 铁律：
 *   · 让渡是**显式**的：只有用户能进入 user；Agent 不能自己夺回，只能请求；
 *   · 暂停不丢现场：paused 保留最后一帧观察结果，恢复后从同一位置继续；
 *   · 任何状态变化都必须可解释（reason + by + at），因为它会进事件日志与时间线。
 */

export type BrowserControlState = "idle" | "agent" | "user" | "paused";

export type BrowserControlActor = "agent" | "user" | "system";

export interface BrowserControlSnapshot {
  tabId: string;
  state: BrowserControlState;
  /** 最近一次状态变化的发起者。 */
  by: BrowserControlActor;
  /** 人读原因（进时间线与日志）。 */
  reason: string;
  at: number;
  /** 让渡 Agent 的人（user 态才有）。 */
  heldBy?: string;
}

export interface BrowserControlTransition {
  ok: boolean;
  snapshot: BrowserControlSnapshot;
  /** 被拒绝时的可读原因（模型/UI 直接展示）。 */
  error?: string;
}

/** 允许的状态迁移（from → to）。任何未列出的迁移一律拒绝（fail-closed）。 */
const TRANSITIONS: Readonly<Record<BrowserControlState, readonly BrowserControlState[]>> = {
  idle: ["agent", "user", "paused"],
  agent: ["idle", "user", "paused"],
  user: ["idle", "agent", "paused"],
  paused: ["idle", "agent", "user"],
};

/**
 * 单个标签的控制权状态机。
 *
 * 注意：这里不持有页面句柄、不做 IO；它只是「谁有权动手」的判定器。
 * 壳层在每次动作前 ask.canAct()，动作后 note()，状态变化时推事件。
 */
export class BrowserControl {
  private current: BrowserControlSnapshot;

  constructor(tabId: string, now: () => number = () => Date.now()) {
    this.now = now;
    this.current = { tabId, state: "idle", by: "system", reason: "初始状态", at: this.now() };
  }

  private readonly now: () => number;

  snapshot(): BrowserControlSnapshot {
    return { ...this.current };
  }

  /** Agent 是否可以执行动作（user 态与 paused 态一律拒绝）。 */
  canAct(actor: BrowserControlActor = "agent"): boolean {
    if (actor === "user") return true;
    return this.current.state === "agent";
  }

  /** 拒绝时的可读原因（供工具结果使用；允许时返回 null）。 */
  blockedReason(actor: BrowserControlActor = "agent"): string | null {
    if (this.canAct(actor)) return null;
    if (this.current.state === "user") return "用户已接管该网页：Agent 不得操作，需用户交还控制权";
    if (this.current.state === "paused") return "Agent 已被暂停：恢复后才能继续操作网页";
    return "Agent 尚未取得该网页的控制权（请先开始一轮任务）";
  }

  /**
   * 迁移。`to: "agent"` 只有 agent/system 可以请求（用户交还控制权也走这里，by=user）；
   * 进入 `user` 必须是用户或系统（Agent 不能自己把控制权让给“用户”来逃避责任判定）。
   */
  transition(to: BrowserControlState, by: BrowserControlActor, reason: string, heldBy?: string): BrowserControlTransition {
    const from = this.current.state;
    if (by === "agent" && to === "user") {
      return { ok: false, snapshot: this.snapshot(), error: "Agent 不能自行让渡控制权给用户（必须由用户发起接管）" };
    }
    if (!TRANSITIONS[from].includes(to)) {
      return { ok: false, snapshot: this.snapshot(), error: `不允许的控制权迁移：${from} → ${to}` };
    }
    this.current = {
      tabId: this.current.tabId,
      state: to,
      by,
      reason: reason || `${from} → ${to}`,
      at: this.now(),
      ...(to === "user" && heldBy ? { heldBy } : {}),
    };
    return { ok: true, snapshot: this.snapshot() };
  }

  /** 一轮任务开始：Agent 取得控制权（若用户正接管则不抢）。 */
  acquire(reason = "本轮任务开始"): BrowserControlTransition {
    if (this.current.state === "user") {
      return { ok: false, snapshot: this.snapshot(), error: "用户正在接管该网页，本轮不接管" };
    }
    return this.transition("agent", "agent", reason);
  }

  /** 用户显式接管（UI 上的「我来操作」）。 */
  takeover(by = "user"): BrowserControlTransition {
    return this.transition("user", "user", "用户接管网页", by);
  }

  /** 用户交还控制权（UI 上的「交给 Agent」）。 */
  handBack(): BrowserControlTransition {
    return this.transition("agent", "user", "用户交还控制权");
  }

  /** 一轮任务结束：回到 idle（用户接管态保持不变）。 */
  release(reason = "本轮任务结束"): BrowserControlTransition {
    if (this.current.state === "user") return { ok: false, snapshot: this.snapshot(), error: "用户接管中，保持 user 态" };
    return this.transition("idle", "system", reason);
  }

  pause(reason = "用户暂停 Agent"): BrowserControlTransition {
    return this.transition("paused", "user", reason);
  }

  resume(): BrowserControlTransition {
    return this.transition("agent", "user", "用户恢复 Agent");
  }
}

/** 多标签控制权表：按 tabId 索引，缺省惰性创建。 */
export class BrowserControlRegistry {
  private map = new Map<string, BrowserControl>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  get(tabId: string): BrowserControl {
    const existing = this.map.get(tabId);
    if (existing) return existing;
    const created = new BrowserControl(tabId, this.now);
    this.map.set(tabId, created);
    return created;
  }

  /** 当前真正持有控制权的标签（agent 态）；没有则 null。 */
  activeAgentTab(): string | null {
    for (const [tabId, control] of this.map) {
      if (control.snapshot().state === "agent") return tabId;
    }
    return null;
  }

  snapshots(): BrowserControlSnapshot[] {
    return [...this.map.values()].map((control) => control.snapshot());
  }

  /** 标签关闭时清理（否则重开同 id 标签会继承旧状态）。 */
  drop(tabId: string): boolean {
    return this.map.delete(tabId);
  }
}
