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
 */
import type { ChatMessage } from "./chatStreamState.js";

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

export interface KernelStreamState {
  messages: ChatMessage[];
  /** 已消费的最大 seq（续读游标）。 */
  cursor: number;
  /** 当前轮次的助手消息 id（null = 没有进行中的轮）。 */
  activeId: string | null;
  /** 当前轮是否在跑（turn/start 后、turn/end 前）。 */
  running: boolean;
  /** 工具卡按 toolCallId 索引，结束后保留以便回放。 */
  tools: Record<string, { name: string; status: "running" | "ok" | "failed"; content: string; error?: string }>;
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
  const lastIndex = messages.length - 1;
  const last = lastIndex >= 0 ? messages[lastIndex] : undefined;
  if (last && last.role === "assistant") {
    if (last.text === finalText && last.status !== "streaming") return messages as ChatMessage[];
    const next = messages.slice();
    next[lastIndex] = {
      ...last,
      text: finalText,
      status: status === "error" ? "error" : "done",
      ...(status !== "done" && status !== "error"
        ? { interrupted: { status, reason: info.reason ?? "" } }
        : {}),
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
        status: status === "error" ? "error" : "done",
        ...(status !== "done" && status !== "error" ? { interrupted: { status, reason: info.reason ?? "" } } : {}),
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
      status: status === "error" ? "error" : "done",
      ...(info.createdAt ? { createdAt: info.createdAt } : {}),
      ...(status !== "done" && status !== "error" ? { interrupted: { status, reason: info.reason ?? "" } } : {}),
    },
  ];
}

export function createKernelStreamState(): KernelStreamState {
  return { messages: [], cursor: 0, activeId: null, running: false, tools: {} };
}

function textOf(data: unknown): string {
  const value = (data ?? {}) as { text?: unknown };
  return typeof value.text === "string" ? value.text : "";
}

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

    switch (event.type) {
      case "turn/start": {
        // 新一轮：开一条新的助手消息（上一轮若还在 streaming，先收尾成 interrupted）。
        messages = messages.map((message) =>
          message.status === "streaming" ? { ...message, status: "done" as const } : message,
        );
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
          message.id === activeId ? { ...message, text: message.text + text, tail: text } : message,
        );
        break;
      }
      case "assistant/reasoning": {
        // 思考内容不进正文（避免与最终答案混在一起），只有正文需要复原。
        break;
      }
      case "tool/call": {
        const data = (event.data ?? {}) as { toolCallId?: unknown; toolName?: unknown };
        const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : `tool-${event.seq}`;
        tools[toolCallId] = {
          name: typeof data.toolName === "string" ? data.toolName : "unknown",
          status: "running",
          content: "",
        };
        break;
      }
      case "tool/result": {
        const data = (event.data ?? {}) as {
          toolCallId?: unknown;
          result?: { ok?: unknown; content?: unknown; error?: unknown };
        };
        const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
        if (!toolCallId) break;
        const previous = tools[toolCallId] ?? { name: "unknown", status: "running" as const, content: "" };
        tools[toolCallId] = {
          ...previous,
          status: data.result?.ok === false ? "failed" : "ok",
          content: typeof data.result?.content === "string" ? data.result.content : previous.content,
          ...(typeof data.result?.error === "string" ? { error: data.result.error } : {}),
        };
        break;
      }
      case "turn/end": {
        const data = (event.data ?? {}) as { status?: unknown; finalText?: unknown };
        const status = typeof data.status === "string" ? data.status : "error";
        const finalText = typeof data.finalText === "string" ? data.finalText : "";
        messages = messages.map((message) => {
          if (message.id !== activeId) return message;
          // 权威全文优先：流式增量可能丢段（这正是"看起来被截断"的经典原因）。
          const text = finalText.length > 0 ? finalText : message.text;
          return {
            ...message,
            text,
            status: status === "done" ? ("done" as const) : status === "aborted" ? ("done" as const) : ("error" as const),
            ...(status !== "done"
              ? { interrupted: { status, reason: String((data as { reason?: unknown }).reason ?? "") } }
              : {}),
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

  return { state: { messages, cursor, activeId, running, tools }, gap, dropped };
}

/**
 * 从内核投影一次性重建消息（首屏/整表重拉用）。
 *
 * 与增量路径保持一致：投影只给「最终状态」，历史轮次只有一条助手消息 + 权威全文。
 */
export function materializeFromProjection(projection: {
  sessionId: string;
  status: string;
  finalText: string;
  turn: number;
  tools: Array<{ toolCallId: string; toolName: string; status: string; content?: string; error?: string }>;
  lastSeq: number;
}): KernelStreamState {
  const tools: KernelStreamState["tools"] = {};
  for (const tool of projection.tools ?? []) {
    tools[tool.toolCallId] = {
      name: tool.toolName,
      status: tool.status === "failed" ? "failed" : tool.status === "ok" ? "ok" : "running",
      content: tool.content ?? "",
      ...(tool.error ? { error: tool.error } : {}),
    };
  }
  const hasText = typeof projection.finalText === "string" && projection.finalText.length > 0;
  return {
    messages: hasText
      ? [
          {
            id: `k-final-${projection.lastSeq}`,
            role: "assistant",
            text: projection.finalText,
            status: projection.status === "running" ? "streaming" : projection.status === "error" ? "error" : "done",
          },
        ]
      : [],
    cursor: projection.lastSeq,
    activeId: projection.status === "running" ? `k-final-${projection.lastSeq}` : null,
    running: projection.status === "running",
    tools,
  };
}
