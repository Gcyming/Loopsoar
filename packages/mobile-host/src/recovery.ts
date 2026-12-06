/**
 * 启动恢复（移动端宿主）：把「上次跑到一半」的会话标成已收束，并补齐未知工具结果。
 *
 * 与桌面壳（shell/src/main/runRecovery.ts）同一机制，宿主侧平移（不能 import shell）。
 *
 * 为什么在启动时做、而不是等用户点开会话：残缺的 assistant/tool_calls 会永久留在历史里，
 * 用户只要继续这个会话，下一次请求就会被上游拒绝。启动时统一扫一遍磁盘上的运行日志，
 * 代价是几十毫秒，换来的是「永远不会有永远坏的会话」。
 *
 * 落盘语义（与 journal 的 seq 去重一致）：恢复事件先追加进内存日志（投影立即收束），
 * RunLogStore 的订阅会尝试把它们写回磁盘；但重启场景下新进程的 seq 从 1 重新开始，
 * 与磁盘上已有 seq 重叠且内容不同 → appendEventStream 记 conflicts 并跳过（fail-visible，
 * 不把两份不同的历史接成一条）。磁盘保持原样，下次启动重复恢复——幂等且安全。
 *
 * 失败隔离：单个会话恢复失败（日志损坏/写盘失败）不影响其它会话，也不影响启动。
 */
import type { EngineKernel, KernelEvent } from "loopsoar-core/engine";
import { planRecovery } from "loopsoar-core/engine";

export interface RunRecoveryDeps {
  kernel: Pick<EngineKernel, "log">;
  runLog: {
    read(sessionId: string): {
      events: KernelEvent[];
      corrupt: Array<{ line: number; error: string }>;
    };
  };
  /** 需要检查的会话 id（磁盘上存在的会话，由 RunLogStore.sessionIds() 扫出）。 */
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

/** 扫描并恢复：只追加、不改历史。 */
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
