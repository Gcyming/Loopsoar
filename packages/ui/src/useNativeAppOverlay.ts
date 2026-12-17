/**
 * App 层的原生视图让位接线：把「整页 DOM 浮层 / 原生浮层预览 / Vibecoding 整页模式」
 * 合并成一个隐藏原因交给共享登记表（见 nativeOverlayReasons.ts）。
 */
import { useEffect } from "react";
import type { LoopsoarAPI } from "./types.js";
import { clearOverlayReasons, setOverlayReason } from "./nativeOverlayReasons.js";

export function useNativeAppOverlay(api: LoopsoarAPI | null, hidden: boolean): void {
  useEffect(() => {
    if (!api) return;
    setOverlayReason(api, "app", hidden);
  }, [api, hidden]);
  // 卸载时复位（只在卸载触发，依赖 api 在运行期不变）。
  useEffect(() => {
    return () => {
      clearOverlayReasons(api);
    };
  }, [api]);
}
