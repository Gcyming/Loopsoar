/**
 * 内核事件日志（append-only）：内核与所有 UI / 传输之间的**唯一事实源**。
 *
 * 为什么需要它（现状缺口）：
 *   现在的 `chat:stream:*` 是瞬时事件（壳层 webContents.send），断线、重启、多窗口、
 *   未来的移动端都拿不到「刚才发生了什么」；UI 只能靠各自的本地状态复现，结果每个端都要重造一遍。
 *   内核要成为「完整引擎」，就必须做到：**日志先于状态**——先落事件，UI 与传输层都只是日志的读者。
 *
 * 设计约束（与 dsh 的 session log / surface 同构，但保持 Loopsoar 的零依赖内核）：
 *   · 内核只 append，不解释；事件载荷是 unknown，由消费者按 type 收窄；
 *   · 序号 seq 单调递增且跨会话唯一，客户端用「上次看到的 seq」续读（重连/换端/崩溃恢复）；
 *   · 有容量上限（内存日志），被裁掉的部分通过 retainedFrom + gapFor 显式告知，
 *     客户端不得把「读不到」当成「没发生」（fail-closed 的展示语义）；
 *   · 纯内存、零 IO、零 Electron：落盘由宿主实现（JSONL / sqlite 均可），内核不碰 fs。
 */

/** 事件类型（内核语义，不是 UI 组件名）。新增类型必须同时更新 projectSession。 */
export type KernelEventType =
  | "session/created"
  | "turn/start"
  | "step/start"
  | "assistant/delta"
  | "assistant/reasoning"
  | "tool/call"
  | "tool/result"
  | "steer"
  | "progress"
  | "error"
  | "turn/end"
  | "compaction/start"
  | "compaction/end";

/** 一次运行的终态（与 core/tool_loop 的 ToolLoopOutcome.status 对齐，便于两端直接映射）。 */
export type KernelRunStatus = "done" | "budget" | "aborted" | "silent" | "no-progress" | "error";

/** 会话对外可见状态：空闲 / 运行中 / 已收束（终态）。 */
export type KernelSessionStatus = "idle" | "running" | KernelRunStatus;

export interface KernelEventMeta {
  /** 轮次序号（从 1 开始）；run 之外的事件可缺省。 */
  turn?: number;
  /** 轮内步骤序号（从 1 开始）。 */
  step?: number;
}

export interface KernelEvent extends KernelEventMeta {
  /** 单调递增序号（跨会话唯一）；客户端续读游标就是它。 */
  seq: number;
  type: KernelEventType;
  sessionId: string;
  /** 事件产生时间（毫秒）。 */
  ts: number;
  data: unknown;
}

/* ── 事件载荷（按 type 收窄用；内核只保证形状，不保证业务语义） ── */

export interface KernelDeltaData {
  text: string;
}
export interface KernelToolCallData {
  toolCallId: string;
  toolName: string;
  args: unknown;
}
export interface KernelToolResultData extends KernelToolCallData {
  result: { ok: boolean; content?: string; error?: string };
}
export interface KernelProgressData {
  note?: string;
  [key: string]: unknown;
}
export interface KernelTurnStartData {
  userText: string;
  mode?: "build" | "plan";
}
export interface KernelUsage {
  rounds: number;
  toolCalls: number;
  totalTokens: number;
  wallClockMs: number;
  inputTokens?: number;
  outputTokens?: number;
}
export interface KernelTurnEndData {
  status: KernelRunStatus;
  reason: string;
  finalText: string;
  usage: KernelUsage;
}

/* ── 投影（从日志推导出的可渲染状态；任何端只读它，不自己拼） ── */

export interface KernelToolView {
  toolCallId: string;
  toolName: string;
  args: unknown;
  status: "running" | "ok" | "failed";
  content?: string;
  error?: string;
  startedAt: number;
  endedAt?: number;
}

export interface KernelContextView {
  used: number;
  cap: number;
  pct: number;
}

export interface KernelProjection {
  sessionId: string;
  status: KernelSessionStatus;
  /** 已开始的最大轮次（0 = 尚未开始）。 */
  turn: number;
  step: number;
  finalText: string;
  reasoning: string;
  tools: KernelToolView[];
  /** 最近的进度提示（最多保留 20 条，防止长任务把内存撑爆）。 */
  progress: string[];
  context: KernelContextView | null;
  usage: KernelUsage | null;
  /** 已消费到的最后一条事件序号。 */
  lastSeq: number;
}

/** 内存事件日志的默认容量（够一次长任务 + 断线重连；落盘由宿主负责）。 */
export const DEFAULT_EVENT_LOG_CAPACITY = 5000;

export interface EventLogOptions {
  capacity?: number;
  /** 可注入时钟（测试确定性）。 */
  now?: () => number;
}

/**
 * 追加型事件日志。
 *
 * 用法（宿主侧）：
 *   const log = new EventLog();
 *   const off = log.subscribe((e) => transport.send(e), { cursor: 0 });
 *   log.append("turn/start", sessionId, { userText });
 *
 * 用法（客户端侧，重连）：
 *   const cursor = Number(localStorage.getItem("cursor") ?? 0);
 *   const off = log.subscribe(send, { cursor, sessionId });
 */
export class EventLog {
  private events: KernelEvent[] = [];
  private listeners = new Set<(event: KernelEvent) => void>();
  private nextSeq = 1;
  private readonly capacity: number;
  private readonly now: () => number;

  constructor(opts: EventLogOptions = {}) {
    this.capacity = Math.max(1, Math.floor(opts.capacity ?? DEFAULT_EVENT_LOG_CAPACITY));
    this.now = opts.now ?? (() => Date.now());
  }

  /** 追加一条事件并同步通知订阅者（同步通知 = 顺序有保证，订阅者不得做长耗时工作）。 */
  append(type: KernelEventType, sessionId: string, data: unknown, meta: KernelEventMeta = {}): KernelEvent {
    const event: KernelEvent = {
      seq: this.nextSeq++,
      type,
      sessionId,
      ts: this.now(),
      data,
      ...(meta.turn !== undefined ? { turn: meta.turn } : {}),
      ...(meta.step !== undefined ? { step: meta.step } : {}),
    };
    this.events.push(event);
    if (this.events.length > this.capacity) {
      this.events.splice(0, this.events.length - this.capacity);
    }
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // 订阅者异常不影响日志本身，也不影响其它订阅者（UI 崩了不该拖垮内核）。
      }
    }
    return event;
  }

  /** 读取 seq > cursor 的事件（可按会话过滤）。cursor 传上次收到的 seq。 */
  since(cursor = 0, sessionId?: string): KernelEvent[] {
    const from = Math.max(0, Math.floor(cursor));
    const start = this.lowerBound(from + 1);
    const out: KernelEvent[] = [];
    for (let i = start; i < this.events.length; i++) {
      const event = this.events[i];
      if (!event) continue;
      if (sessionId && event.sessionId !== sessionId) continue;
      out.push(event);
    }
    return out;
  }

  /**
   * 订阅：先补发 cursor 之后的历史，再接实时流（同一 seq 不会重复投递）。
   * 返回取消函数。cursor 早于日志保留范围时先用 gapFor 判断是否需要整表重拉。
   */
  subscribe(
    listener: (event: KernelEvent) => void,
    opts: { cursor?: number; sessionId?: string } = {},
  ): () => void {
    let delivered = Math.max(0, Math.floor(opts.cursor ?? 0));
    for (const event of this.since(delivered, opts.sessionId)) {
      delivered = event.seq;
      listener(event);
    }
    const wrapped = (event: KernelEvent): void => {
      if (opts.sessionId && event.sessionId !== opts.sessionId) return;
      if (event.seq <= delivered) return;
      delivered = event.seq;
      listener(event);
    };
    this.listeners.add(wrapped);
    return () => {
      this.listeners.delete(wrapped);
    };
  }

  /**
   * 按条件删除事件（回滚/分叉用）。返回删除条数。
   *
   * 为什么允许"删历史"：回滚的语义就是"这些轮次没发生过"。但 seq 计数器**不回退**——
   * 全局单调是客户端续读游标的前提，复用旧 seq 会让各端把新事件当成"已读过"。
   * 所以删除后新事件继续用更大的 seq，游标只会前跳，不会错位。
   */
  dropWhere(predicate: (event: KernelEvent) => boolean): number {
    const before = this.events.length;
    this.events = this.events.filter((event) => !predicate(event));
    return before - this.events.length;
  }

  /** 当前容量（环形缓冲上限）；供 /api/health 报告，不参与裁切决策。 */
  capacityValue(): number {
    return this.capacity;
  }

  /** 当前保留窗口的第一条 seq（0 = 还没有任何事件）。 */
  retainedFrom(): number {
    return this.events[0]?.seq ?? 0;
  }

  /** cursor 之后的历史是否已被容量裁掉（true = 必须整表重拉，不能只续读）。 */
  gapFor(cursor: number): boolean {
    const from = this.retainedFrom();
    if (from === 0) return false;
    return Math.max(0, Math.floor(cursor)) < from - 1;
  }

  lastSeq(): number {
    return this.nextSeq - 1;
  }

  size(): number {
    return this.events.length;
  }

  /** 只读快照（调试/落盘用）。 */
  all(): readonly KernelEvent[] {
    return this.events;
  }

  /** 宿主落盘轮换后可清空（seq 不回退，保持全局单调）。 */
  clear(): void {
    this.events = [];
  }

  private lowerBound(seq: number): number {
    let lo = 0;
    let hi = this.events.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const value = this.events[mid]?.seq ?? Number.MAX_SAFE_INTEGER;
      if (value < seq) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function textOf(value: unknown, key = "text"): string {
  const raw = asRecord(value)[key];
  return typeof raw === "string" ? raw : "";
}

/**
 * 从事件流投影出可渲染状态（纯函数、幂等）。
 *
 * 为什么不让 UI 各自累加：多端必须看到同一份状态；投影放在内核里，
 * 移动端只要拿到事件就能算出与桌面完全一致的时间线与工具卡。
 */
export function projectSession(events: Iterable<KernelEvent>): KernelProjection {
  const projection: KernelProjection = {
    sessionId: "",
    status: "idle",
    turn: 0,
    step: 0,
    finalText: "",
    reasoning: "",
    tools: [],
    progress: [],
    context: null,
    usage: null,
    lastSeq: 0,
  };
  const tools = new Map<string, KernelToolView>();

  for (const event of events) {
    projection.sessionId = event.sessionId;
    projection.lastSeq = Math.max(projection.lastSeq, event.seq);
    if (event.turn !== undefined) projection.turn = Math.max(projection.turn, event.turn);
    if (event.step !== undefined) projection.step = Math.max(projection.step, event.step);

    switch (event.type) {
      case "turn/start": {
        projection.status = "running";
        projection.finalText = "";
        projection.reasoning = "";
        projection.tools = [];
        tools.clear();
        projection.progress = [];
        projection.usage = null;
        break;
      }
      case "assistant/delta":
        projection.finalText += textOf(event.data);
        break;
      case "assistant/reasoning":
        projection.reasoning += textOf(event.data);
        break;
      case "tool/call": {
        const data = asRecord(event.data);
        const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : `tool-${event.seq}`;
        const view: KernelToolView = {
          toolCallId,
          toolName: typeof data.toolName === "string" ? data.toolName : "unknown",
          args: data.args,
          status: "running",
          startedAt: event.ts,
        };
        tools.set(toolCallId, view);
        projection.tools = [...tools.values()];
        break;
      }
      case "tool/result": {
        const data = asRecord(event.data);
        const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
        const result = asRecord(data.result);
        const view = tools.get(toolCallId);
        if (view) {
          view.status = result.ok === false ? "failed" : "ok";
          if (typeof result.content === "string") view.content = result.content;
          if (typeof result.error === "string") view.error = result.error;
          view.endedAt = event.ts;
          projection.tools = [...tools.values()];
        }
        break;
      }
      case "progress": {
        const data = asRecord(event.data);
        const note = typeof data.note === "string" ? data.note : "";
        if (note) {
          projection.progress.push(note);
          if (projection.progress.length > 20) projection.progress.splice(0, projection.progress.length - 20);
        }
        const context = asRecord(data.context);
        if (typeof context.used === "number" && typeof context.cap === "number" && typeof context.pct === "number") {
          projection.context = { used: context.used, cap: context.cap, pct: context.pct };
        }
        break;
      }
      case "turn/end": {
        const data = asRecord(event.data);
        const status = data.status;
        projection.status =
          status === "done" || status === "budget" || status === "aborted" || status === "silent" || status === "no-progress" || status === "error"
            ? status
            : "error";
        if (typeof data.finalText === "string" && data.finalText) projection.finalText = data.finalText;
        const usage = asRecord(data.usage);
        if (typeof usage.rounds === "number") {
          projection.usage = {
            rounds: usage.rounds,
            toolCalls: typeof usage.toolCalls === "number" ? usage.toolCalls : 0,
            totalTokens: typeof usage.totalTokens === "number" ? usage.totalTokens : 0,
            wallClockMs: typeof usage.wallClockMs === "number" ? usage.wallClockMs : 0,
            ...(typeof usage.inputTokens === "number" ? { inputTokens: usage.inputTokens } : {}),
            ...(typeof usage.outputTokens === "number" ? { outputTokens: usage.outputTokens } : {}),
          };
        }
        break;
      }
      case "error":
        projection.status = "error";
        break;
      default:
        break;
    }
  }
  return projection;
}
