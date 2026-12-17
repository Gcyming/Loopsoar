/**
 * 内核事件 → 聊天消息缓存（纯函数）。
 *
 * 为什么需要第二套 reducer：
 *   现有 `chatStreamState` 消费的是 `chat:stream:*`（瞬时增量，断线即丢）；
 *   内核事件是**可续读**的（带 seq），因此可以做到：
 *     · 刷新/新窗口 → 按 cursor 补齐后**重放**出与桌面逐字一致的消息；
 *     · 缺口（日志被裁）→ 明确返回 needsResync，由调用方整表重拉，而不是"看起来少了几句"。
 *
 * 设计约束：
 *   · 只处理内核语义事件，不认识 provider 增量（wire 上没有）；
 *   · 幂等：同一批事件重放两次结果一致（用 lastSeq 去重，重复的 seq 直接跳过）；
 *   · 不合并"已完成"的轮次：一次 turn/start 开一条新助手消息，turn/end 收尾。
 *   · 正文以 message.text 为权威（对齐 ChatMessageView:67-72）：timeline 只承载
 *     思考/工具/引导等结构化过程，正文增量仍累加进 text 并额外写 body 节点供流式展示。
 *
 * 本文件同时是全量重放 reducer（移动端/Web 无 chat:stream 时用）与桌面权威收敛动作的产地。
 */
import { settleAbortedTools, type ChatMessage } from "./chatStreamState.js";
import {
  appendTimelineStep,
  extractToolDetail,
  toolDisplayLabel,
  type TimelineEvent,
  type TimelineStep,
} from "./timeline.js";

/** 内核事件最小形状（与 core/engine 的 KernelEvent 一致；UI 只消费这些字段）。 */
export interface KernelWireEvent {
  seq: number;
  type: string;
  sessionId: string;
  ts: number;
  data?: unknown;
  turn?: number;
  step?: number;
}

/** 上下文占用（来自 progress 事件的 context；三数字齐全才写）。 */
export interface KernelContextUsage {
  used: number;
  cap: number;
  pct: number;
  source?: "measured" | "estimated";
}

/** 压缩纪要（progress 的压缩事件 / compaction 事件；字段能拿到多少记多少）。 */
export interface KernelCompactionNote {
  beforeChars?: number;
  afterChars?: number;
  beforeTokens?: number;
  afterTokens?: number;
  dropped?: number;
  summary?: string;
}

export interface KernelStreamState {
  messages: ChatMessage[];
  /** 已消费的最大 seq（续读游标）。 */
  cursor: number;
  /** 当前轮次的助手消息 id（null = 没有进行中的轮）。 */
  activeId: string | null;
  /** 当前轮是否在跑（turn/start 后、turn/end 前）。 */
  running: boolean;
  /** 工具卡按 toolCallId 索引，结束后保留以便回放。 */
  tools: Record<string, { name: string; status: "running" | "ok" | "failed"; content: string; error?: string; args?: unknown }>;
  /** 最近 20 条进度播报（progress.note），供移动端状态条显示。 */
  progress: string[];
  /** 最近一次上下文占用（progress context；turn/start 不清，跨轮保留）。 */
  context: KernelContextUsage | null;
  /** 本轮错误（error 事件）；turn/start 清空。 */
  error: string | null;
  /** 最近一次压缩记账（progress.compressed / compaction/*）；turn/start 清空。 */
  compaction: KernelCompactionNote | null;
}

export interface KernelApplyResult {
  state: KernelStreamState;
  /** 本批事件里是否有 seq 跳号（true = 调用方应整表重拉）。 */
  gap: boolean;
  /** 是否有事件因重复 seq 被跳过。 */
  dropped: number;
}

/* --------------------------- 桌面增量收敛（权威修正） --------------------------- */

/**
 * 内核事件 → 桌面收敛动作。
 *
 * 桌面已经有 `chat:stream:*` 驱动**实时打字**（低延迟、但断线即丢）。
 * 内核事件在这里只负责**权威收敛**：一轮结束时用 `finalText` 覆盖本地累积文本，
 * 工具结果按 id 结算。这样既保留逐字渐入，又保证「刷新/丢帧之后正文仍然完整」。
 *
 * 全量重放（`applyKernelEvents`）留给未来移动端/Web 客户端：那边没有 chat:stream。
 */
export type KernelAuthorityAction =
  | { kind: "final-text"; sessionId: string; finalText: string; status: string; reason: string }
  | { kind: "tool-outcome"; sessionId: string; toolCallId: string; toolName: string; ok: boolean; content?: string; error?: string }
  | { kind: "turn-start"; sessionId: string }
  | { kind: "ignore"; why: string };

export function planKernelAuthority(event: KernelWireEvent): KernelAuthorityAction {
  const sessionId = typeof event.sessionId === "string" ? event.sessionId : "";
  if (!sessionId) return { kind: "ignore", why: "缺少会话 id" };
  switch (event.type) {
    case "turn/start":
      return { kind: "turn-start", sessionId };
    case "turn/end": {
      const data = (event.data ?? {}) as { status?: unknown; finalText?: unknown; reason?: unknown };
      const finalText = typeof data.finalText === "string" ? data.finalText : "";
      // 空正文没有可收敛的内容：交给 chat:stream 的 done 处理（可能本来就是纯工具轮次）。
      if (!finalText) return { kind: "ignore", why: "本轮无正文" };
      return {
        kind: "final-text",
        sessionId,
        finalText,
        status: typeof data.status === "string" ? data.status : "done",
        reason: typeof data.reason === "string" ? data.reason : "",
      };
    }
    case "tool/result": {
      const data = (event.data ?? {}) as {
        toolCallId?: unknown;
        toolName?: unknown;
        result?: { ok?: unknown; content?: unknown; error?: unknown };
      };
      const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
      if (!toolCallId) return { kind: "ignore", why: "工具结果缺少 id" };
      return {
        kind: "tool-outcome",
        sessionId,
        toolCallId,
        toolName: typeof data.toolName === "string" ? data.toolName : "unknown",
        ok: data.result?.ok !== false,
        ...(typeof data.result?.content === "string" ? { content: data.result.content } : {}),
        ...(typeof data.result?.error === "string" ? { error: data.result.error } : {}),
      };
    }
    default:
      return { kind: "ignore", why: `事件 ${event.type} 不参与收敛` };
  }
}

/**
 * 把权威全文写回最后一条助手消息。
 *
 * 规则：
 *   · 有进行中的助手消息（最后一条且 role=assistant）→ 覆盖正文并收尾；
 *   · 没有（例如渲染器中途重载，chat:stream 的 delta 全丢）→ 追加一条完整消息，
 *     绝不因为"本地没有在跑的轮次"就把正文丢掉。
 *   · 正文为空或与现有完全一致 → 返回原数组（引用不变，避免无意义的整树重渲染）。
 */
export function applyFinalTextToMessages(
  messages: readonly ChatMessage[],
  finalText: string,
  info: { status?: string; reason?: string; id?: string; createdAt?: number } = {},
): ChatMessage[] {
  if (!finalText) return messages as ChatMessage[];
  const status = info.status ?? "done";
  // 内核投影在「还在跑」时 status=running、finalText 已经有半截正文。渲染器重载后
  // mount 的 view 收敛会把它当终态传进来，旧判定 `status !== done && !== error`
  // 于是写进 interrupted → 界面出现「RUNNING 本轮已中断:」。running/idle 不是中断。
  const interrupted = isInterruptedKernelStatus(status);
  const messageStatus: ChatMessage["status"] =
    status === "error" ? "error" : status === "running" ? "streaming" : "done";
  const lastIndex = messages.length - 1;
  const last = lastIndex >= 0 ? messages[lastIndex] : undefined;
  if (last && last.role === "assistant") {
    if (last.text === finalText && last.status === messageStatus && !interrupted) return messages as ChatMessage[];
    const next = messages.slice();
    next[lastIndex] = {
      ...last,
      text: finalText,
      status: messageStatus,
      ...(interrupted ? { interrupted: { status, reason: info.reason ?? "" } } : { interrupted: undefined }),
    };
    return next;
  }
  // 末尾不是助手消息（用户已经接着发了下一条）：先往回找最近一条助手。
  const priorIndex = messages.reduce((found, message, index) => (message.role === "assistant" ? index : found), -1);
  const prior = priorIndex >= 0 ? messages[priorIndex] : undefined;
  if (prior) {
    // 同文 = 这条正文已经由 chat:stream 渲染过，绝不能再追加一份。
    if (prior.text === finalText) return messages as ChatMessage[];
    // 只有"仍在跑"的那条才允许被权威全文覆盖；已收尾的旧消息不回写（否则会串轮次）。
    if (prior.status === "streaming") {
      const next = messages.slice();
      next[priorIndex] = {
        ...prior,
        text: finalText,
        status: messageStatus,
        ...(interrupted ? { interrupted: { status, reason: info.reason ?? "" } } : { interrupted: undefined }),
      };
      return next;
    }
    // 已收尾且正文不同：这是"渲染器重载后丢掉的那一轮"，追加而不是覆盖任何已有气泡。
  }
  return [
    ...messages,
    {
      id: info.id ?? `k-final`,
      role: "assistant",
      text: finalText,
      status: messageStatus,
      ...(info.createdAt ? { createdAt: info.createdAt } : {}),
      ...(interrupted ? { interrupted: { status, reason: info.reason ?? "" } } : {}),
    },
  ];
}

/**
 * 内核轮次状态里哪些算「中断」。
 *
 * 终态语义（core/engine/events.ts projectSession）：done/budget/aborted/silent/no-progress/error。
 * running / idle 是「还在跑 / 没在跑」，绝不能被 ChatMessageView 画成黄色「本轮已中断」框。
 */
export function isInterruptedKernelStatus(status: string): boolean {
  return status !== "done" && status !== "error" && status !== "running" && status !== "idle";
}

export function createKernelStreamState(): KernelStreamState {
  return {
    messages: [],
    cursor: 0,
    activeId: null,
    running: false,
    tools: {},
    progress: [],
    context: null,
    error: null,
    compaction: null,
  };
}

/* --------------------------------- 内部工具函数 -------------------------------- */

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function textOf(data: unknown): string {
  const value = asRecord(data);
  return typeof value.text === "string" ? value.text : "";
}

/** 工具结果正文：字符串直取；对象用 JSON（截断在渲染层）；只有 error 时退回 error。 */
function toolResultText(result: unknown): string {
  const record = asRecord(result);
  const content = record.content;
  if (typeof content === "string") return content;
  if (content === undefined || content === null) return typeof record.error === "string" ? record.error : "";
  try {
    return JSON.stringify(content);
  } catch {
    return String(content);
  }
}

function readContext(value: unknown): KernelContextUsage | null {
  const record = asRecord(value);
  const used = numberOrUndefined(record.used);
  const cap = numberOrUndefined(record.cap);
  if (used === undefined || cap === undefined) return null;
  // chat 通道经 kernelSession.progress 翻译进日志的 context 不带 pct（只有
  // used/cap/source）；投影路径（events.ts 构建方）自带 pct。pct 缺省时按
  // used/cap 补算，cap<=0 无法计算则整条丢弃（不造 NaN/Infinity）。
  const rawPct = numberOrUndefined(record.pct);
  const pct = rawPct ?? (cap > 0 ? Math.round((used / cap) * 100) : undefined);
  if (pct === undefined) return null;
  const source = record.source === "measured" || record.source === "estimated" ? record.source : undefined;
  return {
    used,
    cap,
    pct,
    ...(source ? { source } : {}),
  };
}

/**
 * 给"进行中的助手消息"打补丁：
 *   1) 优先精确命中 activeId（正常事件顺序下永远命中）；
 *   2) activeId 缺失/已被收尾（重放边界）→ 折到最近一条助手消息，不把信息静默丢掉。
 */
function patchAssistant(
  messages: ChatMessage[],
  activeId: string | null,
  patch: (message: ChatMessage) => ChatMessage,
): ChatMessage[] {
  if (activeId) {
    let found = false;
    const next = messages.map((message) => {
      if (message.id !== activeId) return message;
      found = true;
      return patch(message);
    });
    if (found) return next;
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role !== "assistant") continue;
    const next = messages.slice();
    next[index] = patch(messages[index]);
    return next;
  }
  return messages;
}

/** progress 的 compressed 事件 / compaction 事件都往同一条助手消息写压缩提示。 */
function withCompressNote(
  messages: ChatMessage[],
  activeId: string | null,
  note: string,
  stats: KernelCompactionNote,
): ChatMessage[] {
  const hasStats = stats.beforeChars !== undefined && stats.afterChars !== undefined;
  return patchAssistant(messages, activeId, (message) => ({
    ...message,
    compressNote: note,
    ...(hasStats
      ? { compressStats: { dropped: stats.dropped ?? message.compressStats?.dropped ?? 0, beforeChars: stats.beforeChars as number, afterChars: stats.afterChars as number } }
      : {}),
  }));
}

/** 找到「该 toolCallId 最早一张仍未结算」的工具卡（跨消息/跨轮次按事件流顺序配对）。 */
function findRunningToolStep(
  messages: ChatMessage[],
  toolCallId: string,
): { messageIndex: number; stepIndex: number } | null {
  for (let messageIndex = 0; messageIndex < messages.length; messageIndex += 1) {
    const timeline = messages[messageIndex]?.timeline;
    if (!timeline) continue;
    for (let stepIndex = 0; stepIndex < timeline.length; stepIndex += 1) {
      const step = timeline[stepIndex];
      if (step?.kind === "tool" && step.id === toolCallId && step.state === "running") {
        return { messageIndex, stepIndex };
      }
    }
  }
  return null;
}

/* ---------------------------------- 全量重放 ---------------------------------- */

/**
 * 应用一批内核事件。
 *
 * 幂等与缺口：`seq <= cursor` 的事件一律跳过（重复投递 / 重连补发）；
 * 若某事件的 seq > cursor + 1，说明中间被裁掉了——置 `gap=true` 并**继续**应用后续事件
 * （部分信息仍然有用），由调用方决定是否整表重拉覆盖。
 */
export function applyKernelEvents(state: KernelStreamState, events: readonly KernelWireEvent[]): KernelApplyResult {
  let cursor = state.cursor;
  let activeId = state.activeId;
  let running = state.running;
  let messages = state.messages;
  const tools = { ...state.tools };
  let progress = state.progress ?? [];
  let context = state.context ?? null;
  let error = state.error ?? null;
  let compaction = state.compaction ?? null;
  let gap = false;
  let dropped = 0;

  for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
    if (typeof event.seq !== "number") continue;
    if (event.seq <= cursor) {
      dropped += 1;
      continue;
    }
    if (event.seq > cursor + 1 && cursor > 0) gap = true;
    cursor = event.seq;
    const data = asRecord(event.data);

    switch (event.type) {
      case "turn/start": {
        // 新一轮：开一条新的助手消息（上一轮若还在 streaming，先收尾成 done + 工具落定）。
        messages = messages.map((message) =>
          message.status === "streaming"
            ? {
                ...message,
                status: "done" as const,
                ...(message.timeline ? { timeline: settleAbortedTools(message.timeline) } : {}),
              }
            : message,
        );
        // 对齐 core projectSession：新一轮重置本轮进度/错误/压缩记账（context 跨轮保留）。
        progress = [];
        error = null;
        compaction = null;
        const id = `k-${event.seq}`;
        messages = [...messages, { id, role: "assistant", text: "", status: "streaming", createdAt: event.ts }];
        activeId = id;
        running = true;
        break;
      }
      case "assistant/delta": {
        const text = textOf(event.data);
        if (!activeId || !text) break;
        messages = messages.map((message) =>
          message.id === activeId
            ? {
                ...message,
                text: message.text + text,
                tail: text,
                timeline: appendTimelineStep(message.timeline ?? [], { kind: "body", text }),
              }
            : message,
        );
        break;
      }
      case "assistant/reasoning": {
        // 思考内容不进正文（避免与最终答案混在一起），进时间线 think 节点。
        const text = textOf(event.data);
        if (!text) break;
        messages = patchAssistant(messages, activeId, (message) => ({
          ...message,
          timeline: appendTimelineStep(message.timeline ?? [], { kind: "think", text }),
        }));
        break;
      }
      case "tool/call": {
        const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : `tool-${event.seq}`;
        const name = typeof data.toolName === "string" ? data.toolName : "unknown";
        tools[toolCallId] = {
          name,
          status: "running",
          content: "",
          ...(data.args !== undefined ? { args: data.args } : {}),
        };
        const step: TimelineEvent = {
          kind: "tool",
          id: toolCallId,
          name,
          label: toolDisplayLabel(name),
          detail: extractToolDetail(name, data.args),
          state: "running",
        };
        messages = patchAssistant(messages, activeId, (message) => ({
          ...message,
          timeline: appendTimelineStep(message.timeline ?? [], step),
        }));
        break;
      }
      case "tool/result": {
        const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
        if (!toolCallId) break;
        const toolName = typeof data.toolName === "string" ? data.toolName : tools[toolCallId]?.name ?? "unknown";
        const result = asRecord(data.result);
        const ok = result.ok !== false;
        const content = toolResultText(data.result);
        const errorText = typeof result.error === "string" ? result.error : "";
        const previous = tools[toolCallId] ?? { name: toolName, status: "running" as const, content: "" };
        tools[toolCallId] = {
          ...previous,
          name: previous.name === "unknown" ? toolName : previous.name,
          status: ok ? "ok" : "failed",
          content: content || previous.content,
          ...(errorText ? { error: errorText } : {}),
        };
        // 只结算「该 toolCallId 最早一张仍未结算」的卡；已结算的历史卡片绝不回改。
        // 假上游/重放可能多轮复用同一 toolCallId（演示里 call_file_read_1 ×4），按 id 全表
        // 结算会把先前的成功卡覆盖成最后一轮的失败结果（A5 串卡）。
        const display = content || errorText;
        const target = findRunningToolStep(messages, toolCallId);
        if (target) {
          messages = messages.map((message, messageIndex) => {
            if (messageIndex !== target.messageIndex || !message.timeline) return message;
            const timeline = message.timeline.map((step, stepIndex) => {
              if (stepIndex !== target.stepIndex || step.kind !== "tool") return step;
              return {
                ...step,
                state: "done" as const,
                ok,
                ...(display ? { result: display } : {}),
              };
            });
            return { ...message, timeline };
          });
        } else if (
          !messages.some((message) =>
            message.timeline?.some((step) => step.kind === "tool" && step.id === toolCallId),
          )
        ) {
          // call 丢失/重放：结果也不能吞，补一张已结算卡。
          const step: TimelineEvent = {
            kind: "tool",
            id: toolCallId,
            name: toolName,
            label: toolDisplayLabel(toolName),
            detail: extractToolDetail(toolName, undefined, display),
            state: "done",
            ok,
            ...(display ? { result: display } : {}),
          };
          messages = patchAssistant(messages, activeId, (message) => ({
            ...message,
            timeline: appendTimelineStep(message.timeline ?? [], step),
          }));
        }
        break;
      }
      case "steer": {
        const text = typeof data.text === "string" ? data.text : "";
        if (!text.trim()) break;
        messages = patchAssistant(messages, activeId, (message) => ({
          ...message,
          timeline: appendTimelineStep(message.timeline ?? [], { kind: "steer", text }),
        }));
        break;
      }
      case "progress": {
        const note = typeof data.note === "string" ? data.note : "";
        if (note) {
          progress = [...progress, note];
          if (progress.length > 20) progress = progress.slice(progress.length - 20);
        }
        const nextContext = readContext(data.context);
        if (nextContext) context = nextContext;
        /**
         * 压缩播报进时间线（开始 / 完成两个节点）。
         *
         * 事件里只有 compactionPhase，没有独立事件类型——因为压缩发生在 loop 的
         * 同步代码里，走 progress 通道是最小改动；这里把它投影成时间线节点，
         * 用户看到的就是与 bash 同形的「上下文压缩 → 压缩完成」。
         */
        if (data.compactionPhase === "start" || data.compactionPhase === "end") {
          const phase: "start" | "end" = data.compactionPhase === "start" ? "start" : "end";
          const beforeTokens = numberOrUndefined(data.beforeTokens);
          const afterTokens = numberOrUndefined(data.afterTokens);
          const droppedCount = numberOrUndefined(data.dropped);
          const text =
            phase === "start"
              ? `早期消息折叠进滚动纪要（${context ? Math.round(context.pct) + "% 已用" : "接近阈值"}）`
              : note || (droppedCount !== undefined ? `已折叠 ${droppedCount} 条早期消息` : "早期消息已折叠");
          const step = {
            kind: "compress" as const,
            phase,
            text,
            ...(beforeTokens !== undefined ? { beforeTokens } : {}),
            ...(afterTokens !== undefined ? { afterTokens } : {}),
            ...(droppedCount !== undefined ? { dropped: droppedCount } : {}),
          };
          messages = patchAssistant(messages, activeId, (message) => ({
            ...message,
            timeline: appendTimelineStep(message.timeline ?? [], step),
          }));
        }
        if (data.compressed === true) {
          const beforeChars = numberOrUndefined(data.beforeChars);
          const afterChars = numberOrUndefined(data.afterChars);
          const beforeTokens = numberOrUndefined(data.beforeTokens);
          const afterTokens = numberOrUndefined(data.afterTokens);
          const droppedCount = numberOrUndefined(data.dropped);
          compaction = {
            ...(compaction ?? {}),
            ...(beforeChars !== undefined ? { beforeChars } : {}),
            ...(afterChars !== undefined ? { afterChars } : {}),
            ...(beforeTokens !== undefined ? { beforeTokens } : {}),
            ...(afterTokens !== undefined ? { afterTokens } : {}),
            ...(droppedCount !== undefined ? { dropped: droppedCount } : {}),
          };
          const noteText = note || (droppedCount !== undefined ? `已自动压缩 ${droppedCount} 条早期消息` : "已自动压缩早期消息");
          messages = withCompressNote(messages, activeId, noteText, compaction);
        }
        break;
      }
      case "compaction/start": {
        const beforeChars = numberOrUndefined(data.beforeChars);
        const afterChars = numberOrUndefined(data.afterChars);
        compaction = {
          ...(compaction ?? {}),
          ...(beforeChars !== undefined ? { beforeChars } : {}),
          ...(afterChars !== undefined ? { afterChars } : {}),
        };
        break;
      }
      case "compaction/end": {
        const summary = typeof data.summary === "string" ? data.summary : "";
        const droppedCount = numberOrUndefined(data.dropped);
        compaction = {
          ...(compaction ?? {}),
          ...(summary ? { summary } : {}),
          ...(droppedCount !== undefined ? { dropped: droppedCount } : {}),
        };
        const noteText = summary || (droppedCount !== undefined ? `已自动压缩 ${droppedCount} 条早期消息` : "已自动压缩早期消息");
        messages = withCompressNote(messages, activeId, noteText, compaction);
        break;
      }
      case "error": {
        const message = typeof data.message === "string" ? data.message : "";
        if (message) {
          error = message;
          // 错误标记只打在"本轮进行中"的消息上（activeId 精确命中）：重放边界下
          // activeId 缺失时只记会话级 error——若兜底折到最近一条助手消息，会把
          // 已收尾的历史对话翻成 error（状态失真）。正文/思考的兜底不受影响。
          if (activeId) {
            messages = messages.map((current) =>
              current.id === activeId ? { ...current, status: "error" as const, errorText: message } : current,
            );
          }
        }
        // 错误即停止转圈；本轮真正的收尾仍等 turn/end（那边会用 finalText 覆盖正文）。
        running = false;
        break;
      }
      case "turn/end": {
        const status = typeof data.status === "string" ? data.status : "error";
        const finalText = typeof data.finalText === "string" ? data.finalText : "";
        const reason = typeof data.reason === "string" ? data.reason : "";
        messages = messages.map((message) => {
          if (message.id !== activeId) return message;
          // 权威全文优先：流式增量可能丢段（这正是"看起来被截断"的经典原因）。
          const text = finalText.length > 0 ? finalText : message.text;
          const messageStatus = status === "done" || status === "aborted" ? ("done" as const) : ("error" as const);
          return {
            ...message,
            text,
            status: messageStatus,
            ...(status !== "done" ? { interrupted: { status, reason } } : {}),
            // 错误终态保留错误框；正常收尾则清除本轮 error 事件留下的错误框。
            ...(messageStatus === "error" && error ? { errorText: error } : {}),
            ...(messageStatus === "done" ? { errorText: undefined } : {}),
            ...(status !== "done" && message.timeline ? { timeline: settleAbortedTools(message.timeline) } : {}),
          };
        });
        activeId = null;
        running = false;
        break;
      }
      default:
        break;
    }
  }

  return {
    state: { messages, cursor, activeId, running, tools, progress, context, error, compaction },
    gap,
    dropped,
  };
}

/* ---------------------------------- 投影重建 ---------------------------------- */

export interface KernelProjectionTool {
  toolCallId: string;
  toolName: string;
  status: string;
  content?: string;
  error?: string;
  args?: unknown;
}

/** materializeFromProjection 的输入（KernelProjectionView 的子集；多出的字段忽略）。 */
export interface KernelProjectionSource {
  sessionId: string;
  status: string;
  finalText: string;
  turn: number;
  tools: KernelProjectionTool[];
  lastSeq: number;
  reasoning?: string;
  progress?: unknown[];
  context?: unknown;
}

/**
 * 从内核投影一次性重建消息（首屏/整表重拉用）。
 *
 * 与增量路径保持一致：投影只给「最终状态」，历史轮次只有一条助手消息 + 权威全文；
 * 能拿到的思考/工具/进度按时间线补出来（正文仍以 message.text 为权威，不造 body 节点，
 * 避免和正文重复渲染）。
 */
export function materializeFromProjection(projection: KernelProjectionSource): KernelStreamState {
  const tools: KernelStreamState["tools"] = {};
  for (const tool of projection.tools ?? []) {
    tools[tool.toolCallId] = {
      name: tool.toolName,
      status: tool.status === "failed" ? "failed" : tool.status === "ok" ? "ok" : "running",
      content: tool.content ?? "",
      ...(tool.error ? { error: tool.error } : {}),
      ...(tool.args !== undefined ? { args: tool.args } : {}),
    };
  }
  let timeline: TimelineStep[] = [];
  const reasoning = typeof projection.reasoning === "string" ? projection.reasoning : "";
  if (reasoning) timeline = appendTimelineStep(timeline, { kind: "think", text: reasoning });
  for (const tool of projection.tools ?? []) {
    const resultText = tool.content ?? tool.error ?? "";
    timeline = appendTimelineStep(timeline, {
      kind: "tool",
      id: tool.toolCallId,
      name: tool.toolName,
      label: toolDisplayLabel(tool.toolName),
      detail: extractToolDetail(tool.toolName, tool.args, resultText),
      state: tool.status === "running" ? "running" : "done",
      ok: tool.status !== "failed",
      ...(resultText ? { result: resultText } : {}),
    });
  }
  const hasText = typeof projection.finalText === "string" && projection.finalText.length > 0;
  const messageStatus = projection.status === "running" ? "streaming" : projection.status === "error" ? "error" : "done";
  // 进行中的投影即使正文/时间线都还空，也必须先立一条助手消息并占住 activeId：
  // 否则 turn/end 的 finalText 没有落点，后续 delta 也会因 activeId 为空被丢弃，
  // 表现为「用户消息已显示、助手永远不回」（新会话首轮投影早于首个 delta 时必现）。
  const hasMessage = hasText || timeline.length > 0 || projection.status === "running";
  const messages: ChatMessage[] =
    hasMessage
      ? [
          {
            id: `k-final-${projection.lastSeq}`,
            role: "assistant",
            text: hasText ? projection.finalText : "",
            status: messageStatus,
            ...(timeline.length > 0 ? { timeline } : {}),
          },
        ]
      : [];
  const progress: string[] = [];
  if (Array.isArray(projection.progress)) {
    for (const item of projection.progress) {
      if (typeof item === "string" && item) progress.push(item);
    }
  }
  return {
    messages,
    cursor: projection.lastSeq,
    activeId: projection.status === "running" && messages.length > 0 ? messages[0].id : null,
    running: projection.status === "running",
    tools,
    progress: progress.slice(-20),
    context: readContext(projection.context),
    error: null,
    compaction: null,
  };
}
