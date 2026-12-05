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
  }

  /** 开启一轮：清空上一轮的工具与正文视图（投影按 turn/start 重置）。 */
  startTurn(userText: string, mode?: "build" | "plan"): KernelEvent {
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

  session(sessionId: string): KernelSession {
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;
    const created = new KernelSession({ sessionId, log: this.log, now: this.now });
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
