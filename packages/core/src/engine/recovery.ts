/**
 * 崩溃恢复（recovery）：让"上次跑到一半被杀"变成一个**可以安全继续**的状态。
 *
 * 为什么这是内核职责（DSH / Codex 都这么做）：
 *   进程被杀时，事件日志通常停在三种位置之一：turn 中途、工具调用已发出但结果没落、
 *   或者刚好在 turn 结束之后。若启动时不做处理，下一次请求会出现两种真实故障：
 *     ① 历史里 assistant(tool_calls) 没有配对的 tool 结果 → 上游直接 400（"tool_call_id 未匹配"）；
 *     ② 会话状态永远停在 running，UI 显示"正在思考"，用户以为卡死。
 *
 * 所以恢复必须做三件事，且**只追加、不改历史**：
 *   ① 给每个"已发出但没结果"的工具调用补一条 `TOOL_OUTCOME_UNKNOWN` 结果（结果未知，绝不伪造成功）；
 *   ② 给中断的 turn 补一条 `turn/end(status=aborted)`，让人读得到"这一轮被中断了"；
 *   ③ 让下一次请求的历史是**配对完整**的，可以直接继续。
 *
 * 纯函数：只读事件、产出"应当追加什么"，不直接写日志（由调用方 append，便于测试与回放）。
 */
import type { KernelEvent, KernelEventType } from "./events.js";

/** 未知工具结果的错误码（与 DSH 的 TOOL_OUTCOME_UNKNOWN 同义，便于跨平台识别）。 */
export const TOOL_OUTCOME_UNKNOWN = "TOOL_OUTCOME_UNKNOWN";
/** 中断原因（写进 turn/end.reason）。 */
export const INTERRUPTED_REASON = "上一次运行被中断（进程退出/崩溃），本轮已收束";

export interface OpenToolCall {
  toolCallId: string;
  toolName: string;
  /** 调用发生在第几步（诊断用）。 */
  step?: number;
}

export interface RunHealth {
  sessionId: string;
  /** 是否存在"未收束的 turn"。 */
  interrupted: boolean;
  /** 中断时所在轮次（0 = 还没有任何 turn）。 */
  turn: number;
  /** 中断时所在步骤。 */
  step: number;
  /** 已发出但没有结果的工具调用（下一次请求前必须补结果）。 */
  openToolCalls: OpenToolCall[];
  /** 中断前已经产生的正文（用于给用户/模型一句上下文）。 */
  lastText: string;
  /** 已消费到的最后一条事件序号。 */
  lastSeq: number;
}

/** 需要追加的一条事件（seq/ts 由 EventLog 赋）。 */
export interface PendingAppend {
  type: KernelEventType;
  data: unknown;
  turn?: number;
  step?: number;
}

/**
 * 分析一段事件流，判断是否"跑到一半就断了"。
 *
 * 判据（顺序即优先级）：
 *   · 有 `turn/start` 却没有对应的 `turn/end` → interrupted；
 *   · `tool/call` 之后没有同 id 的 `tool/result` → 该调用结果未知（即使 turn 已收束也要补，
 *     因为这类残缺会跨越 turn 边界留在历史里，导致下一次请求永久 400）。
 */
export function analyzeRun(events: readonly KernelEvent[], sessionId?: string): RunHealth {
  const filtered = sessionId ? events.filter((event) => event.sessionId === sessionId) : [...events];
  filtered.sort((a, b) => a.seq - b.seq);
  let turn = 0;
  let step = 0;
  let open = false;
  let lastText = "";
  // 未配对的调用必须跨 turn 保留：上一轮已经 turn/end、但 tool/call 缺结果的残缺
  // 历史同样会在下一次请求触发 400。turn/start 时清空会把旧缺口静默丢掉。
  // 这里用单 Map 记录「当前仍未回答」的调用：call 入、result 出；若模型复用同一 id，
  // 新 call 会重新置为未回答，不会因早先的结果被误判为已配对。
  const pendingCalls = new Map<string, OpenToolCall>();

  for (const event of filtered) {
    if (event.turn !== undefined) turn = Math.max(turn, event.turn);
    if (event.step !== undefined) step = Math.max(step, event.step);
    switch (event.type) {
      case "turn/start":
        open = true;
        lastText = "";
        break;
      case "turn/end":
        open = false;
        break;
      case "assistant/delta": {
        const text = (event.data as { text?: unknown } | null)?.text;
        if (typeof text === "string") lastText += text;
        break;
      }
      case "tool/call": {
        const data = (event.data as { toolCallId?: unknown; toolName?: unknown } | null) ?? {};
        const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
        if (toolCallId) {
          // 先删后插：重复 id 的新调用也排在待补列表尾部，顺序与事件流一致。
          pendingCalls.delete(toolCallId);
          pendingCalls.set(toolCallId, {
            toolCallId,
            toolName: typeof data.toolName === "string" ? data.toolName : "unknown",
            ...(event.step !== undefined ? { step: event.step } : {}),
          });
        }
        break;
      }
      case "tool/result": {
        const data = (event.data as { toolCallId?: unknown } | null) ?? {};
        if (typeof data.toolCallId === "string") pendingCalls.delete(data.toolCallId);
        break;
      }
      default:
        break;
    }
  }

  const openToolCalls = [...pendingCalls.values()];
  const lastSeq = filtered.length > 0 ? filtered[filtered.length - 1]!.seq : 0;
  return {
    sessionId: sessionId ?? filtered[filtered.length - 1]?.sessionId ?? "",
    interrupted: open,
    turn,
    step,
    openToolCalls,
    lastText,
    lastSeq,
  };
}

/**
 * 生成恢复需要追加的事件（顺序固定：先补工具结果、再收束 turn）。
 *
 * 为什么先补工具结果：turn/end 一旦写入，UI 就会收起"运行中"状态；
 * 而残缺的 tool_call 仍需在**下一次请求**前补齐，先补能保证"收束那一刻历史已经完整"。
 */
export function recoveryEvents(health: RunHealth): PendingAppend[] {
  const pending: PendingAppend[] = [];
  for (const call of health.openToolCalls) {
    pending.push({
      type: "tool/result",
      turn: health.turn,
      ...(call.step !== undefined ? { step: call.step } : {}),
      data: {
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        result: {
          ok: false,
          content: `[中断] 上一次运行在 ${call.toolName} 执行期间退出，本次调用的结果未知（可能已生效，也可能没有）。请先核实当前状态再决定是否重试。`,
          error: TOOL_OUTCOME_UNKNOWN,
        },
      },
    });
  }
  if (health.interrupted) {
    pending.push({
      type: "turn/end",
      turn: health.turn,
      data: {
        status: "aborted",
        reason: INTERRUPTED_REASON,
        finalText: health.lastText,
        usage: { rounds: health.turn, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
      },
    });
  }
  return pending;
}

/** 一步到位：分析并返回"是否需要恢复 + 要追加什么"（调用方遍历 append 即可）。 */
export function planRecovery(events: readonly KernelEvent[], sessionId?: string): { health: RunHealth; pending: PendingAppend[] } {
  const health = analyzeRun(events, sessionId);
  return { health, pending: recoveryEvents(health) };
}
