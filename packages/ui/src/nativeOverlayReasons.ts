/**
 * 原生 WebContentsView 隐藏原因的共享登记表。
 *
 * 应用浮层、Vibecoding 整页模式、侧栏拖拽、终端高度拖拽各自声明自己是否需要隐藏；
 * 只要还有一个原因成立，原生视图就必须让位；全部释放才恢复显示。
 * （旧的直接 setOverlay(false) 会让拖拽结束顺手揭开 Vibecoding 页或浮层。）
 */
import type { LoopsoarAPI } from "./types.js";

const reasons = new Set<string>();

export function setOverlayReason(
  api: Pick<LoopsoarAPI, "browser"> | null,
  reason: string,
  open: boolean,
): void {
  if (open) reasons.add(reason);
  else reasons.delete(reason);
  void api?.browser.setOverlay({ open: reasons.size > 0 }).catch(() => undefined);
}

/** App 卸载：清空登记并恢复原生视图（与旧清理行为一致）。 */
export function clearOverlayReasons(api: Pick<LoopsoarAPI, "browser"> | null): void {
  reasons.clear();
  void api?.browser.setOverlay({ open: false }).catch(() => undefined);
}
