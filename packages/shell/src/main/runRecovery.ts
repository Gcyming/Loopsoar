/**
 * 启动恢复（壳层）：把"上次跑到一半"的会话标成已收束，并补齐未知工具结果。
 *
 * 为什么在启动时做、而不是等用户点开会话：
 *   残缺的 assistant(tool_calls) 会永久留在历史里；只要用户继续这个会话，下一次请求就会被上游 400。
 *   启动时统一扫一遍运行日志，代价是几十毫秒，换来的是"永远不会有永远坏的会话"。
 *
 * 只处理磁盘上有运行日志的会话；没有日志 = 没跑过 = 不用管。
 * 失败隔离：单个会话恢复失败（日志损坏/写盘失败）不影响其它会话，也不影响启动。
 */
import type { EngineKernel, KernelEvent } from "loopsoar-core/engine";
import { planRecovery } from "loopsoar-core/engine";

export interface RunRecoveryDeps {
  kernel: Pick<EngineKernel, "log">;
  runLog: { read(sessionId: string): { events: KernelEvent[]; corrupt: Array<{ line: number; error: string }> } };
  /** 需要检查的会话 id（通常是"磁盘上存在的会话"）。 */
  sessionIds: readonly string[];
  onRecovered?: (info: { sessionId: string; appended: number; openToolCalls: number }) => void;
  onError?: (sessionId: string, err: unknown) => void;
}

export interface RunRecoverySummary {
  checked: number;
  recovered: number;
  appended: number;
  failed: number;
}

/**
 * 扫描并恢复。
 *
 * 注意：追加的事件会同时进入 `RunLogStore.attach` 的写入路径（它订阅的是 kernel.log），
 * 所以恢复事件也会落盘——这正是我们要的（下次启动看到的就是"已收束"）。
 */
export function recoverInterruptedRuns(deps: RunRecoveryDeps): RunRecoverySummary {
  const summary: RunRecoverySummary = { checked: 0, recovered: 0, appended: 0, failed: 0 };
  for (const sessionId of deps.sessionIds) {
    summary.checked += 1;
    try {
      const stored = deps.runLog.read(sessionId);
      if (stored.events.length === 0) continue;
      const { health, pending } = planRecovery(stored.events, sessionId);
      if (pending.length === 0) continue;
      for (const event of pending) {
        deps.kernel.log.append(
          event.type,
          sessionId,
          event.data,
          {
            ...(event.turn !== undefined ? { turn: event.turn } : {}),
            ...(event.step !== undefined ? { step: event.step } : {}),
          },
        );
        summary.appended += 1;
      }
      summary.recovered += 1;
      try {
        deps.onRecovered?.({ sessionId, appended: pending.length, openToolCalls: health.openToolCalls.length });
      } catch {
        // 观察者异常不影响恢复
      }
    } catch (err) {
      summary.failed += 1;
      try {
        deps.onError?.(sessionId, err);
      } catch {
        // 诊断回调失败同样只记账
      }
    }
  }
  return summary;
}
