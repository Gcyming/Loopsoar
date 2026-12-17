/**
 * 重进续读：内核事件 → 本地消息的**合并**（纯函数）。
 *
 * 为什么需要：
 *   进行中的回复只在主进程内存里累积（sessions.append 要等本轮结束），退出重进后
 *   chat.history 里根本没有这一轮，界面只剩呼吸灯 + 中断按钮。内核事件带 seq、可重放，
 *   用它把「已生成的部分」补回界面，之后继续按 delta 逐字流入。
 *
 * 为什么是合并而不是替换：
 *   `useKernelStream` 的 onMessages 是整表覆盖，直接照搬会清掉用户消息与更早的历史。
 *   这里只动「末尾这一轮」，历史一条不碰。
 */
import { applyChunk, applyLateChunk, type ChatMessage } from "./chatStreamState.js";
import type { KernelWireEvent } from "./kernelStreamState.js";

export interface KernelReplay {
  /** 最后一条 turn/start 的用户原文（空 = 没有可重建的用户气泡）。 */
  userText: string;
  /** turn/start 之后累加的助手正文（turn/end 有权威全文时以全文为准）。 */
  text: string;
  /** 本轮是否仍在跑（turn/start 之后还没有 turn/end）。 */
  running: boolean;
  startedAt: number;
  lastSeq: number;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

/** 读事件载荷里的字符串字段（IPC/持久化内容不可信，非字符串一律当空）。 */
export function textOfEvent(event: KernelWireEvent, key = "text"): string {
  const value = asRecord(event.data)[key];
  return typeof value === "string" ? value : "";
}

/**
 * 从事件窗口规划出「最后一轮」的重放计划。
 *
 * 只认最后一条 turn/start：更早的轮次早已落库（chat.history），重复重建只会双份。
 */
export function planKernelReplay(events: readonly KernelWireEvent[]): KernelReplay | null {
  let startIndex = -1;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i]?.type === "turn/start") {
      startIndex = i;
      break;
    }
  }
  if (startIndex === -1) return null;
  const start = events[startIndex]!;
  let text = "";
  let ended = false;
  let lastSeq = typeof start.seq === "number" ? start.seq : 0;
  for (let i = startIndex + 1; i < events.length; i += 1) {
    const event = events[i]!;
    if (typeof event.seq === "number") lastSeq = Math.max(lastSeq, event.seq);
    if (event.type === "assistant/delta") text += textOfEvent(event);
    else if (event.type === "turn/end") {
      ended = true;
      // 权威全文优先：流式增量可能丢段（这正是“看起来被截断”的经典原因）。
      const finalText = textOfEvent(event, "finalText");
      if (finalText) text = finalText;
    }
  }
  return {
    userText: textOfEvent(start, "userText").trim(),
    text,
    running: !ended,
    startedAt: typeof start.ts === "number" ? start.ts : 0,
    lastSeq,
  };
}

export interface MergeKernelReplayOptions {
  /** id 生成（测试注入确定性实现）。 */
  id?: (kind: "user" | "assistant") => string;
}

/**
 * 把重放结果合并进本地消息表。
 *
 * 规则（每一条都对应一次真实故障）：
 *   · 用户气泡按**文本**去重：历史里已经有同一句话时不再插一条；
 *   · 末尾助手消息与重放正文同源（前缀关系/同文）→ 取更长的那份补齐，不新增气泡；
 *   · 本轮仍在跑但末尾是上一条已收尾的历史 → 新开一条 streaming 气泡承接后续增量；
 *   · 已收尾且正文无关 → 这是更早的轮次，重放结果不覆盖也不追加（历史才是权威）。
 */
export function mergeKernelReplay(
  prev: readonly ChatMessage[],
  replay: KernelReplay,
  options: MergeKernelReplayOptions = {},
): ChatMessage[] {
  const newId = options.id ?? ((kind: "user" | "assistant") => `k-resume-${kind}-${replay.lastSeq}`);
  if (!replay.userText && !replay.text && !replay.running) return prev as ChatMessage[];
  const messages = prev.slice();
  /** 是否真的动过消息表：没动过就返回原引用（避免无意义的整树重渲染）。 */
  let changed = false;
  let lastAssistant = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === "assistant") {
      lastAssistant = i;
      break;
    }
  }
  const target = lastAssistant >= 0 ? messages[lastAssistant] : undefined;
  let assistantId = target?.id ?? null;

  if (!target) {
    if (replay.text || replay.running) {
      assistantId = newId("assistant");
      messages.push({
        id: assistantId,
        role: "assistant",
        text: replay.text,
        status: replay.running ? "streaming" : "done",
        createdAt: replay.startedAt,
      });
      changed = true;
    }
  } else if (replay.text) {
    const related =
      target.text === "" || replay.text.startsWith(target.text) || target.text.startsWith(replay.text);
    if (target.text === replay.text) {
      // 同文：只纠正状态（重进时仍在跑 → 流式；已收尾 → 落定），绝不追加第二份。
      const status = replay.running ? "streaming" : target.status === "streaming" ? "done" : target.status;
      if (status !== target.status) {
        messages[lastAssistant] = { ...target, status };
        changed = true;
      }
    } else if (related || target.status === "streaming") {
      // 内核可续读，比本地残缺累积更完整：取更长的那份，不丢已有内容。
      const text = replay.text.length >= target.text.length ? replay.text : target.text;
      const status = replay.running ? "streaming" : target.status === "streaming" ? "done" : target.status;
      messages[lastAssistant] = { ...target, text, status };
      changed = true;
    } else if (replay.running) {
      // 本轮仍在跑而末尾是上一条已收尾的历史：新开一条流式气泡承接后续增量。
      assistantId = newId("assistant");
      messages.push({
        id: assistantId,
        role: "assistant",
        text: replay.text,
        status: "streaming",
        createdAt: replay.startedAt,
      });
      changed = true;
    }
    // 已收尾且正文无关：更早的历史轮次，不覆盖、不追加。
  } else if (replay.running && target.status !== "streaming") {
    // 本轮刚开跑、还没有任何正文：也必须先立占位。否则后续 delta 会按「末尾助手」
    // 并进上一条已收尾的消息（applyLateChunk），新一轮正文被写进旧气泡。
    assistantId = newId("assistant");
    messages.push({
      id: assistantId,
      role: "assistant",
      text: "",
      status: "streaming",
      createdAt: replay.startedAt,
    });
    changed = true;
  }

  if (replay.userText) {
    // 去重只看**最近一条**用户消息：更早的同文提问是不同轮次，不能因为它就不补气泡。
    let lastUser: ChatMessage | undefined;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      if (messages[i]?.role === "user") {
        lastUser = messages[i];
        break;
      }
    }
    const exists = lastUser?.text.trim() === replay.userText;
    if (!exists) {
      const user: ChatMessage = {
        id: newId("user"),
        role: "user",
        text: replay.userText,
        status: "done",
        createdAt: replay.startedAt,
      };
      const anchor = assistantId ? messages.findIndex((message) => message.id === assistantId) : -1;
      if (anchor >= 0) messages.splice(anchor, 0, user);
      else messages.push(user);
      changed = true;
    }
  }
  return changed ? messages : (prev as ChatMessage[]);
}

/**
 * 内核增量 → 末尾助手消息（与 chat:stream 去重）。
 *
 * 同文绝不双显：chat:stream 与 kernel:push 描述的是同一段正文，谁先到都行；
 * 若这段增量已经是本地正文的尾部（另一个通道已经写过），直接跳过。
 * 本地没有助手消息时走 applyChunk 的新建路径（与 chat:stream 同一条代码路径）；
 * 末尾助手已收尾（done 先于最后一批增量）时走 applyLateChunk —— 并回那条消息，
 * **绝不新建气泡**（否则正文会被劈成两条，见 chatStreamStateLateChunk.spec.ts）。
 */
export function appendKernelDelta(
  prev: ChatMessage[],
  delta: string,
  options: { tailSeq?: number; now?: number; known?: string } = {},
): ChatMessage[] {
  if (typeof delta !== "string" || !delta) return prev;
  let lastAssistant = -1;
  for (let i = prev.length - 1; i >= 0; i -= 1) {
    if (prev[i]?.role === "assistant") {
      lastAssistant = i;
      break;
    }
  }
  const fallbackId = `k-delta-${options.tailSeq ?? 0}`;
  if (lastAssistant === -1) return applyChunk(prev, fallbackId, delta, options);
  const target = prev[lastAssistant]!;
  if (target.status !== "streaming") return applyLateChunk(prev, delta, { ...options, fallbackId });
  // 已由 chat:stream 写过同一段：两条通道的合批粒度可能不同，因此不只比尾部，
  // 也比「内核累计文本」与本地正文的前缀关系（known = 含本次 delta 的内核累计）。
  if (target.text.endsWith(delta)) return prev;
  const known = options.known;
  if (known && target.text.startsWith(known)) return prev;
  if (known && known.startsWith(target.text) && known.length > target.text.length) {
    return applyChunk(prev, target.id, known.slice(target.text.length), options);
  }
  return applyChunk(prev, target.id, delta, options);
}

/** 重进续读一次拉取的事件条数上限（与服务端/主进程的尾巴预算同量级）。 */
export const KERNEL_RESUME_WINDOW_LIMIT = 2000;

/** 单页条数（服务端按 `since(cursor).slice(0, limit)` 返回，一页就是一屏）。 */
export const KERNEL_RESUME_PAGE_SIZE = 500;

/** 翻页上限：够把 5000 条的内存日志翻完，再多就说明日志异常（不无限翻）。 */
export const KERNEL_RESUME_MAX_PAGES = 12;

export interface KernelEventPageReader {
  (payload: { cursor: number; sessionId: string; limit: number }): Promise<{
    events?: KernelWireEvent[];
    lastSeq?: number;
    needsResync?: boolean;
  }>;
}

/**
 * 从 `cursor = 0` 往后翻页，拿到**最后一段**事件窗口。
 *
 * 为什么必须翻页（这是"重进后正文不出现"的读路径 bug）：
 *   主进程 `kernel:events` 的实现是 `log.since(cursor, sessionId).slice(0, limit)`
 *   （packages/shell/src/main/domains/kernel.ts:32）——`cursor = 0` 时给的是**最老**的 limit 条。
 *   长会话（事件数 > limit）里，`planKernelReplay` 只认**最后一条 turn/start**，
 *   而它在最老的那段窗口里找不到 → 重放不出进行中的这一轮，界面只剩呼吸灯。
 *   这里按 seq 连续翻页直到 `lastSeq`，把窗口对齐到真实末尾（客户端可自洽修复，不依赖服务端改法）。
 *
 * 预算：最多 `KERNEL_RESUME_MAX_PAGES` 页，只保留最后 `windowLimit` 条（重进只重建最后一轮）。
 */
export async function collectKernelWindow(
  read: KernelEventPageReader,
  sessionId: string,
  options: { pageSize?: number; windowLimit?: number; maxPages?: number } = {},
): Promise<{ events: KernelWireEvent[]; needsResync: boolean; lastSeq: number; pages: number; truncated: boolean }> {
  const pageSize = Math.max(1, Math.floor(options.pageSize ?? KERNEL_RESUME_PAGE_SIZE));
  const windowLimit = Math.max(1, Math.floor(options.windowLimit ?? KERNEL_RESUME_WINDOW_LIMIT));
  const maxPages = Math.max(1, Math.floor(options.maxPages ?? KERNEL_RESUME_MAX_PAGES));
  const collected: KernelWireEvent[] = [];
  let cursor = 0;
  let lastSeq = 0;
  let needsResync = false;
  let pages = 0;
  for (let page = 0; page < maxPages; page += 1) {
    let result: Awaited<ReturnType<KernelEventPageReader>>;
    try {
      result = await read({ cursor, sessionId, limit: pageSize });
    } catch {
      break; // 内核未装配/会话不存在：返回已收集到的部分（调用方据此决定是否重放）
    }
    pages += 1;
    if (result?.needsResync) needsResync = true;
    if (typeof result?.lastSeq === "number") lastSeq = Math.max(lastSeq, result.lastSeq);
    const batch = Array.isArray(result?.events) ? (result.events as KernelWireEvent[]) : [];
    if (batch.length === 0) break;
    collected.push(...batch);
    const tail = batch[batch.length - 1];
    const next = typeof tail?.seq === "number" ? tail.seq : cursor;
    // 没有前进（服务端游标语义不同）或已到日志末尾：停止。
    if (next <= cursor) break;
    cursor = next;
    if (lastSeq > 0 && cursor >= lastSeq) break;
    if (batch.length < pageSize) break;
  }
  const truncated = collected.length > windowLimit;
  const events = truncated ? collected.slice(collected.length - windowLimit) : collected;
  // lastSeq 缺失时退回到窗口里的最大 seq（调用方据此把游标推到最新）。
  const resolvedLast = lastSeq > 0 ? lastSeq : (events.reduce((max, event) => (typeof event?.seq === "number" && event.seq > max ? event.seq : max), 0));
  return { events, needsResync, lastSeq: resolvedLast, pages, truncated };
}

/**
 * 重进续读的**单一入口**：内核事件窗口 → 消息表。
 *
 * 为什么要有它（而不是各处自己 plan + merge）：
 *   「恢复历史」和「重放进行中那一轮」必须发生在**同一拍**里。分两处做，就会出现
 *   `chat.history` 的异步结果把刚补回的气泡覆盖掉（或反过来），界面一刷新又回到只有呼吸灯。
 *   这里把两件事合成一个纯函数，调用方只负责写入。
 *
 * 返回 `running`：调用方据此保持 busy（呼吸灯 + 中断按钮），不必再问内核一次。
 * 事件窗口里没有 `turn/start`（例如历史已落库、或日志没恢复）时原样返回 `prev`，
 * 绝不清空已有消息。
 */
export function resumeFromKernelWindow(
  prev: readonly ChatMessage[],
  events: readonly KernelWireEvent[],
  options: MergeKernelReplayOptions = {},
): { messages: ChatMessage[]; replay: KernelReplay | null; running: boolean } {
  const replay = planKernelReplay(events);
  if (!replay) return { messages: prev as ChatMessage[], replay: null, running: false };
  return { messages: mergeKernelReplay(prev, replay, options), replay, running: replay.running };
}
