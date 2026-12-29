import type { ScreenStatusPayload } from "loopsoar-contracts";

/** 新的本机待批请求只自动抢占一次界面；同一 requestId 被用户收起后不反复弹出。 */
export function screenPromptKey(status: ScreenStatusPayload | null | undefined): string | null {
  if (status?.pendingDisclosure?.requestId) {
    return `disclosure:${status.pendingDisclosure.requestId}`;
  }
  if (status?.pendingApproval?.requestId) {
    return `approval:${status.pendingApproval.requestId}`;
  }
  return null;
}
