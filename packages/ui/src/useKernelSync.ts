/**
 * 内核同步的组合入口：权威收敛（useKernelCorrection）+ 重进续读（useKernelResume）。
 *
 * 为什么再包一层：App.tsx 有体量棘轮（只降不升），组合根只能保留一行调用；
 * 两条订阅共享同一组参数（api / sessionId / per-session 缓存），合在一处才不会被拆散。
 * 各自动作仍在原来的 hook 里：这里只做组合，不改任何一条的行为。
 */
import { useKernelCorrection, type UseKernelCorrectionOptions } from "./useKernelCorrection.js";
import { useKernelResume } from "./useKernelResume.js";

export interface UseKernelSyncOptions extends UseKernelCorrectionOptions {
  /** 打字机序号来源（与 chat:stream 共用；缺省则不写 tailSeq）。 */
  tailSeqRef?: { current: number };
}

export function useKernelSync(options: UseKernelSyncOptions): void {
  const { tailSeqRef, enabled, ...rest } = options;
  useKernelCorrection({ ...rest, ...(enabled !== undefined ? { enabled } : {}) });
  useKernelResume({
    api: rest.api,
    sessionId: rest.sessionId,
    updateSessionMessages: rest.updateSessionMessages,
    ...(tailSeqRef ? { tailSeqRef } : {}),
    ...(enabled !== undefined ? { enabled } : {}),
  });
}
