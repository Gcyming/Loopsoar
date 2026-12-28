/**
 * 原生 WebContentsView 隐藏原因的共享登记表。
 *
 * 应用浮层、整页模式、终端高度拖拽各自声明是否需要隐藏；只要还有一个原因成立，
 * 原生视图就必须让位；全部释放才恢复显示。页面始终实时，不再抓取静态底图。
 */
import type { LoopsoarAPI } from "./types.js";

const reasons = new Set<string>();

/** 登记/释放一个让位原因并同步原生视图。 */
export function setOverlayReason(
  api: Pick<LoopsoarAPI, "browser"> | null,
  reason: string,
  open: boolean,
): Promise<{ open: boolean } | null> {
  if (open) reasons.add(reason);
  else reasons.delete(reason);
  if (!api) return Promise.resolve(null);
  const request = api?.browser.setOverlay({ open: reasons.size > 0 }).catch(() => null);
  return request ?? Promise.resolve(null);
}

/** App 卸载：清空登记并恢复原生视图。 */
export function clearOverlayReasons(api: Pick<LoopsoarAPI, "browser"> | null): void {
  reasons.clear();
  void api?.browser.setOverlay({ open: false }).catch(() => undefined);
}
