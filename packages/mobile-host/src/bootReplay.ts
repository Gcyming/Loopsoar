/**
 * 启动时的日志重放与恢复。
 *
 * 为什么单独成文件：这段是"把磁盘上的历史装回内存"的纯装配步骤——
 * 读 journal → 合并按 seq 重放 → 补半轮 → 建只读投影 → 对齐磁盘 → 开始增量落盘。
 * 它与 HTTP 路由、工具注册没有关系，放在 server.ts 里只是让那个文件更长。
 */
import { EventLog, EngineKernel, type KernelEventType, type KernelProjection } from "loopsoar-core/engine";
import { projectSession } from "loopsoar-core/engine";
import type { KernelEvent } from "loopsoar-core/engine";
import type { RunLogStore } from "./runLog.js";

interface LoadedJournal {
  sessionId: string;
  events: KernelEvent[];
}
import { recoverInterruptedRuns, type RunRecoverySummary } from "./recovery.js";

export interface BootReplayOptions {
  runLog: RunLogStore;
  now: () => number;
  /** 事件日志容量下限；默认按历史量放宽。 */
  eventCapacity?: number;
  defaultCapacity: number;
}

export interface BootReplayResult {
  kernel: EngineKernel;
  /** 启动快照投影（/api/view 读盘失败时兜底）。 */
  journalViews: Map<string, KernelProjection>;
  recovery: RunRecoverySummary;
  sessionIds: string[];
  detachRunLog: () => void;
}

export function replayJournals(opts: BootReplayOptions): BootReplayResult {
  const { runLog, now } = opts;
  const sessionIds = runLog.sessionIds();
  const journals: LoadedJournal[] = sessionIds.map((sessionId) => ({
    sessionId,
    events: runLog.read(sessionId).events as KernelEvent[],
  }));
  let loadedEvents = 0;
  for (const journal of journals) loadedEvents += journal.events.length;
  const capacity = opts.eventCapacity ?? Math.max(opts.defaultCapacity, loadedEvents + 512);
  const kernel = new EngineKernel({ log: new EventLog({ capacity, now }), now });

  // ① 重放：所有会话事件按全局 seq 合并后写入内存日志。
  //    seq 是全进程单调的，按升序重放能把原 seq 原样复现（journal 无缺口时），
  //    随后的恢复事件与实时事件因此能无缝续写回磁盘。
  const replay = journals
    .flatMap((journal) => journal.events.map((event) => ({ sessionId: journal.sessionId, event })))
    .sort((a, b) => a.event.seq - b.event.seq);
  for (const { sessionId, event } of replay) {
    kernel.log.append(event.type as KernelEventType, sessionId, event.data, {
      ...(event.turn !== undefined ? { turn: event.turn } : {}),
      ...(event.step !== undefined ? { step: event.step } : {}),
      ...(event.ts !== undefined ? { ts: event.ts } : {}),
    } as never);
  }

  // ② 恢复：半轮会话补 tool/result(unknown) + turn/end(aborted)（机制与桌面壳同源）
  const recovery = recoverInterruptedRuns({ kernel, runLog, sessionIds });

  // ③ 只读投影（启动快照）
  const journalViews = new Map<string, KernelProjection>();
  for (const journal of journals) {
    journalViews.set(journal.sessionId, projectSession(journal.events));
  }

  // ④ 对齐磁盘；⑤ 开始增量落盘
  for (const sessionId of sessionIds) runLog.reconcile(sessionId, kernel.log.since(0, sessionId));
  const detachRunLog = runLog.attach(kernel);

  return { kernel, journalViews, recovery, sessionIds, detachRunLog };
}
