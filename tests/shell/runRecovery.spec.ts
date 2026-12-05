/**
 * 启动恢复扫描：只处理有日志的会话、失败隔离、事件进入内核日志（从而落盘）。
 */
import { describe, expect, it } from "vitest";
import { EventLog } from "../../packages/core/src/engine/events.ts";
import { recoverInterruptedRuns } from "../../packages/shell/src/main/runRecovery.ts";
import type { KernelEvent } from "../../packages/core/src/engine/events.ts";

function makeLog(interrupt = true) {
  const log = new EventLog({ now: () => 1 });
  log.append("turn/start", "s1", { userText: "hi" }, { turn: 1 });
  if (interrupt) log.append("tool/call", "s1", { toolCallId: "c1", toolName: "t" }, { turn: 1 });
  else log.append("turn/end", "s1", { status: "done", reason: "", finalText: "", usage: {} }, { turn: 1 });
  return log;
}

describe("recoverInterruptedRuns", () => {
  it("恢复中断会话：补结果 + 收束 turn，事件进入 kernel.log", () => {
    const stored = makeLog(true);
    const kernel = { log: new EventLog({ now: () => 2 }) };
    const summary = recoverInterruptedRuns({
      kernel,
      runLog: { read: (id) => ({ events: stored.all() as KernelEvent[], corrupt: [] }) },
      sessionIds: ["s1"],
    });
    expect(summary).toMatchObject({ checked: 1, recovered: 1, appended: 2, failed: 0 });
    const appendedTypes = kernel.log.all().map((e) => e.type);
    expect(appendedTypes).toEqual(["tool/result", "turn/end"]);
  });

  it("已正常收束的会话不追加任何事件", () => {
    const stored = makeLog(false);
    const kernel = { log: new EventLog({ now: () => 2 }) };
    const summary = recoverInterruptedRuns({
      kernel,
      runLog: { read: () => ({ events: stored.all() as KernelEvent[], corrupt: [] }) },
      sessionIds: ["s1"],
    });
    expect(summary).toMatchObject({ checked: 1, recovered: 0, appended: 0 });
    expect(kernel.log.all()).toHaveLength(0);
  });

  it("没有日志的会话直接跳过（不计数为恢复）", () => {
    const kernel = { log: new EventLog() };
    const summary = recoverInterruptedRuns({
      kernel,
      runLog: { read: () => ({ events: [], corrupt: [] }) },
      sessionIds: ["s1", "s2"],
    });
    expect(summary).toMatchObject({ checked: 2, recovered: 0, appended: 0 });
  });

  it("单个会话读失败不影响其它会话，并计入 failed", () => {
    const stored = makeLog(true);
    const errors: string[] = [];
    const kernel = { log: new EventLog({ now: () => 2 }) };
    const summary = recoverInterruptedRuns({
      kernel,
      runLog: {
        read: (id) => {
          if (id === "bad") throw new Error("日志损坏");
          return { events: stored.all() as KernelEvent[], corrupt: [] };
        },
      },
      sessionIds: ["bad", "s1"],
      onError: (id) => errors.push(id),
    });
    expect(summary).toMatchObject({ checked: 2, recovered: 1, failed: 1 });
    expect(errors).toEqual(["bad"]);
  });

  it("恢复回调拿到恢复条数与未知工具数", () => {
    const stored = makeLog(true);
    const seen: Array<{ sessionId: string; appended: number; openToolCalls: number }> = [];
    recoverInterruptedRuns({
      kernel: { log: new EventLog({ now: () => 2 }) },
      runLog: { read: () => ({ events: stored.all() as KernelEvent[], corrupt: [] }) },
      sessionIds: ["s1"],
      onRecovered: (info) => seen.push(info),
    });
    expect(seen).toEqual([{ sessionId: "s1", appended: 2, openToolCalls: 1 }]);
  });
});
