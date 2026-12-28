/**
 * 崩溃恢复：残缺历史必须被补齐，且绝不伪造成功。
 *
 * 两种真实故障由这里守护：
 *   ① assistant(tool_calls) 没配对结果 → 上游 400（该会话永久坏掉）；
 *   ② turn 没收束 → UI 永远显示"思考中"。
 */
import { describe, expect, it } from "vitest";
import { EventLog } from "../../packages/core/src/engine/events.ts";
import {
  INTERRUPTED_REASON,
  TOOL_OUTCOME_UNKNOWN,
  analyzeRun,
  planRecovery,
  recoveryEvents,
} from "../../packages/core/src/engine/recovery.ts";

function build(script: Array<{ type: Parameters<EventLog["append"]>[0]; data: unknown; meta?: { turn?: number; step?: number } }>) {
  const log = new EventLog({ now: () => 1 });
  for (const item of script) log.append(item.type, "s1", item.data, item.meta ?? {});
  return log;
}

describe("analyzeRun", () => {
  it("正常收束的 run 不判为中断", () => {
    const log = build([
      { type: "turn/start", data: { userText: "hi" }, meta: { turn: 1 } },
      { type: "assistant/delta", data: { text: "ok" }, meta: { turn: 1, step: 1 } },
      { type: "turn/end", data: { status: "done", reason: "", finalText: "ok", usage: {} }, meta: { turn: 1 } },
    ]);
    const health = analyzeRun(log.all(), "s1");
    expect(health.interrupted).toBe(false);
    expect(health.openToolCalls).toEqual([]);
    expect(health.lastText).toBe("ok");
  });

  it("turn 未收束 → interrupted，并保留中断前的正文", () => {
    const log = build([
      { type: "turn/start", data: { userText: "hi" }, meta: { turn: 1 } },
      { type: "assistant/delta", data: { text: "正在做" }, meta: { turn: 1, step: 1 } },
    ]);
    const health = analyzeRun(log.all(), "s1");
    expect(health.interrupted).toBe(true);
    expect(health.turn).toBe(1);
    expect(health.lastText).toBe("正在做");
  });

  it("tool/call 没有结果 → 列入 openToolCalls（即使 turn 已收束）", () => {
    const log = build([
      { type: "turn/start", data: { userText: "hi" }, meta: { turn: 1 } },
      { type: "tool/call", data: { toolCallId: "c1", toolName: "file_write", args: {} }, meta: { turn: 1, step: 1 } },
      { type: "turn/end", data: { status: "aborted", reason: "用户停止", finalText: "", usage: {} }, meta: { turn: 1 } },
    ]);
    const health = analyzeRun(log.all(), "s1");
    expect(health.interrupted).toBe(false);
    expect(health.openToolCalls).toEqual([{ toolCallId: "c1", toolName: "file_write", step: 1 }]);
  });

  it("已有结果的调用不再列为 open；不同会话互不影响", () => {
    const log = new EventLog({ now: () => 1 });
    log.append("turn/start", "s1", { userText: "a" }, { turn: 1 });
    log.append("tool/call", "s1", { toolCallId: "c1", toolName: "t" }, { turn: 1 });
    log.append("tool/result", "s1", { toolCallId: "c1", toolName: "t", result: { ok: true } }, { turn: 1 });
    log.append("turn/start", "s2", { userText: "b" }, { turn: 1 });
    expect(analyzeRun(log.all(), "s1").openToolCalls).toEqual([]);
    expect(analyzeRun(log.all(), "s2").interrupted).toBe(true);
  });

  it("上一轮已收束但缺结果的调用跨 turn 仍要补（不因新 turn/start 丢失）", () => {
    const log = build([
      { type: "turn/start", data: { userText: "a" }, meta: { turn: 1 } },
      { type: "tool/call", data: { toolCallId: "c1", toolName: "write_file" }, meta: { turn: 1, step: 1 } },
      { type: "turn/end", data: { status: "error", reason: "x", finalText: "", usage: {} }, meta: { turn: 1 } },
      { type: "turn/start", data: { userText: "b" }, meta: { turn: 2 } },
      { type: "assistant/delta", data: { text: "继续" }, meta: { turn: 2 } },
      { type: "turn/end", data: { status: "done", reason: "", finalText: "继续", usage: {} }, meta: { turn: 2 } },
    ]);
    const health = analyzeRun(log.all(), "s1");
    expect(health.interrupted).toBe(false);
    expect(health.openToolCalls).toEqual([{ toolCallId: "c1", toolName: "write_file", step: 1 }]);
    expect(recoveryEvents(health).map((p) => p.type)).toEqual(["tool/result"]);
  });

  it("跨 turn 复用同一调用 id：旧结果不能替新调用作答", () => {
    const log = build([
      { type: "turn/start", data: { userText: "a" }, meta: { turn: 1 } },
      { type: "tool/call", data: { toolCallId: "c1", toolName: "read_file" }, meta: { turn: 1 } },
      { type: "tool/result", data: { toolCallId: "c1", toolName: "read_file", result: { ok: true } }, meta: { turn: 1 } },
      { type: "turn/end", data: { status: "done", reason: "", finalText: "", usage: {} }, meta: { turn: 1 } },
      { type: "turn/start", data: { userText: "b" }, meta: { turn: 2 } },
      { type: "tool/call", data: { toolCallId: "c1", toolName: "write_file" }, meta: { turn: 2, step: 1 } },
      { type: "turn/end", data: { status: "done", reason: "", finalText: "", usage: {} }, meta: { turn: 2 } },
    ]);
    expect(analyzeRun(log.all(), "s1").openToolCalls).toEqual([
      { toolCallId: "c1", toolName: "write_file", step: 1 },
    ]);
  });
});

describe("recoveryEvents", () => {
  it("先补工具结果（未知，不是成功），再收束 turn", () => {
    const log = build([
      { type: "turn/start", data: { userText: "hi" }, meta: { turn: 3 } },
      { type: "tool/call", data: { toolCallId: "c1", toolName: "browser_click", args: {} }, meta: { turn: 3, step: 2 } },
    ]);
    const health = analyzeRun(log.all(), "s1");
    const pending = recoveryEvents(health);
    expect(pending.map((p) => p.type)).toEqual(["tool/result", "turn/end"]);
    const result = pending[0]!.data as { result: { ok: boolean; error: string } };
    expect(result.result.ok).toBe(false);
    expect(result.result.error).toBe(TOOL_OUTCOME_UNKNOWN);
    const end = pending[1]!.data as { status: string; reason: string };
    expect(end.status).toBe("aborted");
    expect(end.reason).toBe(INTERRUPTED_REASON);
  });

  it("只有残缺工具调用（turn 已收束）时只补结果，不重复收束", () => {
    const log = build([
      { type: "turn/start", data: { userText: "hi" }, meta: { turn: 1 } },
      { type: "tool/call", data: { toolCallId: "c1", toolName: "t" }, meta: { turn: 1 } },
      { type: "turn/end", data: { status: "error", reason: "x", finalText: "", usage: {} }, meta: { turn: 1 } },
    ]);
    const pending = recoveryEvents(analyzeRun(log.all(), "s1"));
    expect(pending.map((p) => p.type)).toEqual(["tool/result"]);
  });

  it("恢复后再次分析即为干净状态（幂等：不会每次都补）", () => {
    const log = build([
      { type: "turn/start", data: { userText: "hi" }, meta: { turn: 1 } },
      { type: "tool/call", data: { toolCallId: "c1", toolName: "t" }, meta: { turn: 1 } },
    ]);
    const { pending } = planRecovery(log.all(), "s1");
    for (const item of pending) {
      log.append(item.type, "s1", item.data, {
        ...(item.turn !== undefined ? { turn: item.turn } : {}),
        ...(item.step !== undefined ? { step: item.step } : {}),
      });
    }
    const again = planRecovery(log.all(), "s1");
    expect(again.health.interrupted).toBe(false);
    expect(again.health.openToolCalls).toEqual([]);
    expect(again.pending).toEqual([]);
  });

  it("空日志：无中断、无待补（不制造假事件）", () => {
    const health = analyzeRun([], "s1");
    expect(health.interrupted).toBe(false);
    expect(recoveryEvents(health)).toEqual([]);
  });
});
