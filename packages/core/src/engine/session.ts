/**
 * 内核会话（KernelSession）：把「事件日志 + 收件箱 + 投影」收进一个对象。
 *
 * 为什么现在就要它：
 *   · 壳层 `domains/chat.ts` 目前把「谁在跑、跑到第几轮、用户插了什么话」散在 Map 里，
 *     多窗口/移动端无法共享；这里把它变成可序列化的事实（全都进 EventLog）。
 *   · 收件箱三入口（followup / steer / inject）来自 dsh 的 turn 语义：
 *       followup = 下一轮才处理（不打断本轮）
 *       steer    = 本轮的下一个 step 立刻看到，并唤醒暂停的循环
 *       inject   = 本轮下一个 step 看到，但不唤醒（后台补充上下文）
 *     这三者的区别必须在内核里固定，否则每个 UI 都会各造一套"插话"语义。
 *   · `KernelSession` 不调用 LLM、不执行工具：它只记账。执行仍在 tool_loop / ChatService。
 */
import { EventLog, projectSession, type KernelEvent, type KernelProjection, type KernelRunStatus, type KernelUsage } from "./events.js";

export type InboxDelivery = "next-turn" | "next-step";

export interface InboxMessage {
  id: string;
  text: string;
  delivery: InboxDelivery;
  /** 是否唤醒暂停中的循环（inject 为 false）。 */
  wake: boolean;
  kind?: "user" | "subagent";
  fromName?: string;
  createdAt: number;
}

export interface KernelSessionOptions {
  sessionId: string;
  log?: EventLog;
  now?: () => number;
  /**
   * 恢复用事件（journal / 落盘历史）。日志可能已被容量裁剪，或恢复事件先于会话对象入库；
   * 构造时用它们把 turn/step 续上，避免重启后从第 1 轮重新计数（时间线串号）。
   */
  restoreEvents?: readonly KernelEvent[];
}

/** 收件箱：按投递时机分两条队列，保证「插话不丢、顺序可回放」。 */
export class KernelInbox {
  private nextStepQueue: InboxMessage[] = [];
  private nextTurnQueue: InboxMessage[] = [];
  private seq = 0;

  constructor(private readonly now: () => number = () => Date.now()) {}

  followup(text: string, meta: Partial<Omit<InboxMessage, "text" | "delivery" | "wake" | "id" | "createdAt">> = {}): InboxMessage {
    return this.enqueue(text, "next-turn", true, meta);
  }

  steer(text: string, meta: Partial<Omit<InboxMessage, "text" | "delivery" | "wake" | "id" | "createdAt">> = {}): InboxMessage {
    return this.enqueue(text, "next-step", true, meta);
  }

  inject(text: string, meta: Partial<Omit<InboxMessage, "text" | "delivery" | "wake" | "id" | "createdAt">> = {}): InboxMessage {
    return this.enqueue(text, "next-step", false, meta);
  }

  /** 取走「下一个 step 可见」的消息（按入队顺序）。 */
  claimNextStep(): InboxMessage[] {
    const out = this.nextStepQueue;
    this.nextStepQueue = [];
    return out;
  }

  /** 取走「下一个 turn 才可见」的消息。 */
  claimNextTurn(): InboxMessage[] {
    const out = this.nextTurnQueue;
    this.nextTurnQueue = [];
    return out;
  }

  pending(): { nextStep: InboxMessage[]; nextTurn: InboxMessage[] } {
    return { nextStep: [...this.nextStepQueue], nextTurn: [...this.nextTurnQueue] };
  }

  size(): number {
    return this.nextStepQueue.length + this.nextTurnQueue.length;
  }

  /** 用户点「停止」：清空全部待处理（与 dsh cancel 的 keepInbox=false 一致）。 */
  clear(): void {
    this.nextStepQueue = [];
    this.nextTurnQueue = [];
  }

  private enqueue(
    text: string,
    delivery: InboxDelivery,
    wake: boolean,
    meta: Partial<Omit<InboxMessage, "text" | "delivery" | "wake" | "id" | "createdAt">>,
  ): InboxMessage {
    const message: InboxMessage = {
      id: `inbox-${++this.seq}-${this.now()}`,
      text,
      delivery,
      wake,
      createdAt: this.now(),
      ...(meta.kind ? { kind: meta.kind } : {}),
      ...(meta.fromName ? { fromName: meta.fromName } : {}),
    };
    if (delivery === "next-turn") this.nextTurnQueue.push(message);
    else this.nextStepQueue.push(message);
    return message;
  }
}

/**
 * 内核会话：事件记账 + 收件箱。
 *
 * 每次运行（startTurn → … → endTurn）产生的所有事实都会进 EventLog，
 * `projection()` 永远等于「把所有事件重放一遍」——UI 不需要自己维护第二份状态。
 */
export class KernelSession {
  readonly sessionId: string;
  readonly log: EventLog;
  readonly inbox: KernelInbox;
  private readonly now: () => number;
  private turn = 0;
  private step = 0;

  constructor(opts: KernelSessionOptions) {
    this.sessionId = opts.sessionId;
    this.log = opts.log ?? new EventLog();
    this.now = opts.now ?? (() => Date.now());
    this.inbox = new KernelInbox(this.now);
    // journal 恢复事件可能滞后于本会话日志（恢复先落 journal、内存日志已推进）：
    // 两边都扫（syncCounters 单调幂等），无论事件先落在哪份记录里都不丢号。
    this.syncCounters(opts.restoreEvents ?? []);
    this.syncCounters(this.log.since(0, this.sessionId));
  }

  /** 开启一轮：清空上一轮的工具与正文视图（投影按 turn/start 重置）。 */
  startTurn(userText: string, mode?: "build" | "plan"): KernelEvent {
    // 懒建 / 重启：本会话可能已有历史事件（恢复先于 ChatService 第一次 session()）。
    // 先按日志续号再 +1，保证同一进程内（以及重启后）轮次单调，不会出现两个 turn=1。
    this.syncCounters(this.log.since(0, this.sessionId));
    this.turn += 1;
    this.step = 0;
    return this.log.append(
      "turn/start",
      this.sessionId,
      { userText, ...(mode ? { mode } : {}) },
      { turn: this.turn },
    );
  }

  /** 开启一个 step（一次模型请求 + 它调用的工具）。 */
  startStep(): KernelEvent {
    this.step += 1;
    return this.log.append("step/start", this.sessionId, { turn: this.turn, step: this.step }, {
      turn: this.turn,
      step: this.step,
    });
  }

  delta(text: string): KernelEvent {
    return this.log.append("assistant/delta", this.sessionId, { text }, this.meta());
  }

  reasoning(text: string): KernelEvent {
    return this.log.append("assistant/reasoning", this.sessionId, { text }, this.meta());
  }

  toolCall(toolCallId: string, toolName: string, args: unknown): KernelEvent {
    return this.log.append("tool/call", this.sessionId, { toolCallId, toolName, args }, this.meta());
  }

  toolResult(
    toolCallId: string,
    toolName: string,
    result: { ok: boolean; content?: string; error?: string },
    args?: unknown,
  ): KernelEvent {
    return this.log.append("tool/result", this.sessionId, { toolCallId, toolName, args, result }, this.meta());
  }

  /** 运行中插入的引导：先记账，UI 才知道「这条插话是什么时候进来的」。 */
  steer(text: string, meta: { steerId?: string; kind?: string; fromName?: string } = {}): KernelEvent {
    return this.log.append("steer", this.sessionId, { text, ...meta }, this.meta());
  }

  compactionStart(beforeChars: number, afterChars: number): KernelEvent {
    return this.log.append("compaction/start", this.sessionId, { beforeChars, afterChars }, this.meta());
  }

  compactionEnd(summary: string, dropped: number): KernelEvent {
    return this.log.append("compaction/end", this.sessionId, { summary, dropped }, this.meta());
  }

  progress(note: string, extra: Record<string, unknown> = {}): KernelEvent {
    return this.log.append("progress", this.sessionId, { note, ...extra }, this.meta());
  }

  error(message: string): KernelEvent {
    return this.log.append("error", this.sessionId, { message }, this.meta());
  }

  endTurn(status: KernelRunStatus, reason: string, finalText: string, usage: KernelUsage): KernelEvent {
    return this.log.append(
      "turn/end",
      this.sessionId,
      { status, reason, finalText, usage },
      { turn: this.turn },
    );
  }

  /** 当前投影（= 重放本会话全部事件）。 */
  projection(): KernelProjection {
    return projectSession(this.log.since(0, this.sessionId));
  }

  currentTurn(): number {
    return this.turn;
  }

  currentStep(): number {
    return this.step;
  }

  /**
   * 从事件续 turn/step（只增不减、幂等）：
   *   · turn 取事件里出现过的最大值；
   *   · step 取「最大 turn 内」的最大值（新一轮开始时 step 会归零）。
   * 事件不带 turn/step（如 session/created）时忽略；不要用日志条数推断轮次。
   */
  private syncCounters(events: readonly KernelEvent[]): void {
    let maxTurn = 0;
    let maxStep = 0;
    for (const event of events) {
      if (event.sessionId !== this.sessionId) continue;
      const turn = event.turn ?? 0;
      if (turn > maxTurn) {
        maxTurn = turn;
        maxStep = event.step ?? 0;
      } else if (turn === maxTurn) {
        maxStep = Math.max(maxStep, event.step ?? 0);
      }
    }
    if (maxTurn > this.turn) {
      // 跳到更高的轮次：整轮重置，旧轮的 step 不跨轮泄漏（新一轮 step 从 0 起）。
      this.turn = maxTurn;
      this.step = maxStep;
    } else if (maxTurn === this.turn) {
      this.step = Math.max(this.step, maxStep);
    }
  }

  /**
   * 事件归属的轮次/步骤。首次产生内容事件时自动进入 step 1：
   * loop 内部并不逐 step 回调（工具轮与文本轮都在同一轮里），若一律写 step=0，
   * UI 的时间线就永远是"第 0 步"，看起来像没在推进。
   */
  private meta(): { turn: number; step: number } {
    if (this.step === 0) this.step = 1;
    return { turn: this.turn, step: this.step };
  }
}

export interface KernelOptions {
  log?: EventLog;
  now?: () => number;
}

/**
 * 引擎门面：一个进程一个，持有全局事件日志与全部会话。
 *
 * 桌面壳层、headless runner、未来的移动端服务端都构造同一个 Kernel，
 * 差别只在「挂哪个 transport」。这是内核与载体之间唯一的缝。
 */
export class EngineKernel {
  readonly log: EventLog;
  private readonly sessions = new Map<string, KernelSession>();
  private readonly now: () => number;

  constructor(opts: KernelOptions = {}) {
    this.log = opts.log ?? new EventLog();
    this.now = opts.now ?? (() => Date.now());
  }

  /**
   * 懒建会话。restoreEvents 只在**首次创建**时生效：journal 快照可能滞后于内存日志，
   * 构造器会把两边都扫一遍（见 KernelSession 构造注释）；缓存命中的会话早已续号完成。
   *
   * 为什么工厂要透传：干净收束（turn/end status=done）的会话重启后不走中断恢复，
   * journal 里的历史不会回流内存 log；宿主（如 mobile-host）把 journal 事件喂进来，
   * 会话才能接着旧轮次续号，而不是从 turn=1 重新开始、时间线出现两个 turn=1。
   */
  session(sessionId: string, restoreEvents?: readonly KernelEvent[]): KernelSession {
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;
    const created = new KernelSession({
      sessionId,
      log: this.log,
      now: this.now,
      ...(restoreEvents ? { restoreEvents } : {}),
    });
    this.sessions.set(sessionId, created);
    this.log.append("session/created", sessionId, { sessionId });
    return created;
  }

  /** 会话投影（未知会话返回 null，而不是造一个空会话——避免"看起来跑过"的假象）。 */
  view(sessionId: string): KernelProjection | null {
    return this.sessions.get(sessionId)?.projection() ?? null;
  }

  list(): string[] {
    return [...this.sessions.keys()];
  }

  drop(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }
}
