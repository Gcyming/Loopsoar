/**
 * 移动端内核同步状态（纯逻辑，不依赖 React/WS）。
 *
 * 与 packages/ui 的 kernelStreamSync controller 的区别：
 *   · controller 从 cursor=0 全量补拉（桌面需要完整历史）；
 *   · 移动端以 /api/view 投影为初始态（A2/A3），只消费投影之后的增量，
 *     因此这里只封装「投影 → 状态」「事件帧 → 状态」两步，传输订阅留给 hook。
 *
 * 正文权威：turn/end.data.finalText。reducer（R3）已实现该覆盖；本层只补 reducer
 * 不产的 user 消息（turn/start.data.userText），让移动端气泡顺序完整。
 */
import {
  applyKernelEvents,
  createKernelStreamState,
  materializeFromProjection,
  type KernelProjectionSource,
  type KernelStreamState,
  type KernelWireEvent,
} from "loopsoar-ui/kernelStreamState";

export type KernelChatMessage = KernelStreamState["messages"][number];

export interface MobileKernelState {
  stream: KernelStreamState;
  /** 已消费的最大 seq（会话内），用于重连时向宿主 subscribe 续读。 */
  cursor: number;
}

export function createMobileKernelState(): MobileKernelState {
  return { stream: createKernelStreamState(), cursor: 0 };
}

/** 首屏：把宿主投影物化成消息（running 轮为 streaming 状态）。 */
export function stateFromProjection(projection: KernelProjectionSource): MobileKernelState {
  const stream = materializeFromProjection(projection);
  return { stream, cursor: stream.cursor };
}

/** 投影的 cursor 只描述"当前状态到哪"，历史轮不推进它——续订阅仍从 lastSeq 开始。 */

/**
 * 投影 + 投影装载期间到达的事件（含 activeId 尚未渲染时缓存的新会话事件）。
 *
 * 不能先应用事件再被投影覆盖：投影可能只到 turn/start 或半轮，覆盖后 subscribe
 * 又会从投影 cursor 续读，越过的增量将永久丢失。这里让投影做基线、事件做增量，
 * reducer 按 seq 去重，二者天然幂等。
 */
/**
 * 投影 + 逐轮历史 → 完整时间线（首屏）。
 *
 * 为什么需要这一步：投影只描述"最终状态"（最后一条助手全文），历史轮次全在里面没有。
 * 宿主 /api/view 现在附带 turns（逐轮 user + assistant 文本），这里把它拼成
 * user / assistant 交替的消息数组，再接上投影里"当前轮"的那条消息。
 *
 * 边界：当前轮（turn === projection.turn）不重复展开——它的正文以投影为准，
 * 否则会同时出现"轮内最终文本"和"投影消息"两份。
 */
export function mergeTurnsIntoProjection(
  projection: KernelProjectionSource,
  turns: readonly { turn: number; user: string; assistant: string; ts?: number }[],
): KernelStreamState {
  const base = stateFromProjection(projection).stream;
  // 当前轮的助手正文以投影为准（它就在 projection.finalText 里），
  // 但当前轮的**用户提问**投影里没有——所以 user 气泡要一直铺到 projection.turn（含）。
  const history = turns.filter((entry) => entry.turn <= projection.turn);
  if (history.length === 0) return base;
  const past = history.flatMap((entry) => {
    const user: KernelChatMessage = {
      id: `u-turn-${entry.turn}`,
      role: "user",
      text: entry.user,
      status: "done",
      // 时间戳来自 journal 的 turn/start.ts：消息卡据此显示"什么时候说的"。
      ...(entry.ts !== undefined ? { createdAt: entry.ts } : {}),
    };
    if (entry.turn >= projection.turn || !entry.assistant) return [user];
    return [
      user,
      {
        id: `k-final-turn-${entry.turn}`,
        role: "assistant" as const,
        text: entry.assistant,
        status: "done" as const,
      },
    ];
  });
  return { ...base, messages: [...past, ...base.messages] };
}

export function mergeProjectionWithEvents(
  projection: KernelProjectionSource | null,
  events: readonly KernelWireEvent[],
  turns: readonly { turn: number; user: string; assistant: string }[] = [],
): MobileKernelState {
  let next: MobileKernelState;
  if (projection) {
    // 有逐轮历史就先拼成完整时间线，再把投影装载期间到达的事件叠上去（reducer 按 seq 幂等）。
    const state = stateFromProjection(projection);
    next =
      turns.length > 0
        ? { ...state, stream: mergeTurnsIntoProjection(projection, turns) }
        : state;
  } else {
    next = createMobileKernelState();
  }
  if (events.length > 0) next = applyKernelEventsFrame(next, events).state;
  return next;
}

export interface KernelFrameApplyResult {
  state: MobileKernelState;
  /** 本帧被 reducer 接受的事件数（重复 seq 不计）。 */
  applied: number;
  /** reducer 报告的 seq 跳号（仅诊断：跨会话共享 seq，移动端不据此重拉）。 */
  gap: boolean;
  dropped: number;
}

/**
 * 应用一批内核事件。空帧原样返回；事件必须已按 seq 排序（reducer 内部也会排序）。
 * 不在这里做会话过滤——调用方按帧会话过滤后再送进来。
 */
export function applyKernelEventsFrame(
  prev: MobileKernelState,
  events: readonly KernelWireEvent[],
): KernelFrameApplyResult {
  if (events.length === 0) {
    return { state: prev, applied: 0, gap: false, dropped: 0 };
  }
  const result = applyKernelEvents(prev.stream, events);
  const messages = injectTurnUserMessages(result.state.messages, events);
  const stream = messages === result.state.messages ? result.state : { ...result.state, messages };
  const applied = events.filter(
    (event) => typeof event.seq === "number" && event.seq > prev.stream.cursor,
  ).length;
  return {
    state: { stream, cursor: stream.cursor },
    applied,
    gap: result.gap,
    dropped: result.dropped ?? 0,
  };
}

/** turn/start.data.userText → 用户气泡（reducer 不产 user 消息）。 */
export function injectTurnUserMessages(
  messages: readonly KernelChatMessage[],
  events: readonly KernelWireEvent[],
): KernelChatMessage[] {
  const byAssistantId = new Map<string, KernelChatMessage>();
  for (const event of events) {
    if (event.type !== "turn/start") continue;
    const text = readUserText(event.data);
    if (!text) continue;
    byAssistantId.set(`k-${event.seq}`, {
      id: `u-turn-${event.turn ?? event.seq}`,
      role: "user",
      text,
      status: "done",
      createdAt: event.ts,
    });
  }
  if (byAssistantId.size === 0) return messages as KernelChatMessage[];
  const existing = new Set(messages.map((message) => message.id));
  const next: KernelChatMessage[] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      const user = byAssistantId.get(message.id);
      if (user && !existing.has(user.id)) {
        next.push(user);
        existing.add(user.id);
      }
    }
    next.push(message);
  }
  return next;
}

/**
 * 兜底注入「刚刚发出、turn/start 还没到」的用户消息：只在没有同 id 气泡时插到
 * 最后一条助手消息之前（保持"用户 → 助手回复"顺序）；没有助手消息就 append。
 */
export function ensureKnownUserMessage(
  messages: readonly KernelChatMessage[],
  info: { turn: number; text: string; createdAt?: number },
): KernelChatMessage[] {
  const text = info.text.trim();
  if (!text) return messages as KernelChatMessage[];
  const id = `u-turn-${info.turn}`;
  if (messages.some((message) => message.id === id)) return messages as KernelChatMessage[];
  const user: KernelChatMessage = {
    id,
    role: "user",
    text,
    status: "done",
    ...(info.createdAt !== undefined ? { createdAt: info.createdAt } : {}),
  };
  let lastAssistant = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant") {
      lastAssistant = index;
      break;
    }
  }
  if (lastAssistant < 0) return [...messages, user];
  return [...messages.slice(0, lastAssistant), user, ...messages.slice(lastAssistant)];
}

/** 从 turn/start 载荷里读用户原文（宽容：data 可能是任意 JSON）。 */
export function readUserText(data: unknown): string {
  if (typeof data !== "object" || data === null) return "";
  const value = (data as Record<string, unknown>).userText;
  return typeof value === "string" ? value.trim() : "";
}

/** 宿主 hello.needsResync 是唯一权威重拉信号；cursor 与全局 lastSeq 不可比。 */
export function shouldResync(hello: { needsResync: boolean }, viewLoaded: boolean): boolean {
  return viewLoaded && hello.needsResync;
}
