/**
 * 贴合式浮层的触发端状态：与 AnchoredPopover 的 attached 模式配套。
 *
 * 浮层实际落在锚点下方时去掉触发框下圆角，落到上方时去掉上圆角；
 * 再配合零间隙定位，视觉上就是一个从选择框拉出的抽屉。
 */
import * as React from "react";
import type { PopoverPlacement } from "./popoverPosition.js";
import {
  attachedTriggerCornerClasses,
  sameAttachedGeometry,
  type AttachedGeometry,
} from "./attachedGeometry.js";
import { usePopover } from "./popover.js";

export interface AttachedTrigger<T extends HTMLElement = HTMLButtonElement> {
  triggerRef: React.RefObject<T | null>;
  triggerClass: string;
  onPlacementChange: (placement: PopoverPlacement) => void;
}

export function useAttachedTrigger<T extends HTMLElement = HTMLButtonElement>(
  id: string,
  open: boolean,
  setOpen: (next: boolean) => void,
): AttachedTrigger<T> {
  const triggerRef = React.useRef<T | null>(null);
  const [side, setSide] = React.useState<"top" | "bottom" | null>(null);
  const [geometry, setGeometry] = React.useState<AttachedGeometry | null>(null);

  usePopover(id, open, (next) => {
    setOpen(next);
    if (!next) {
      setSide(null);
      setGeometry(null);
    }
  });

  React.useEffect(() => {
    if (!open) {
      setSide(null);
      setGeometry(null);
    }
  }, [open]);

  const onPlacementChange = React.useCallback((next: PopoverPlacement, nextGeometry?: AttachedGeometry): void => {
    setSide(next.startsWith("top") ? "top" : "bottom");
    setGeometry((previous) => (sameAttachedGeometry(previous, nextGeometry ?? null) ? previous : nextGeometry ?? null));
  }, []);

  const triggerClass = [
    "connected-model-trigger",
    open ? "is-open" : "",
    open && side === "bottom" ? "is-below" : "",
    open && side === "top" ? "is-above" : "",
    open ? attachedTriggerCornerClasses(geometry) : "",
  ]
    .filter(Boolean)
    .join(" ");

  return { triggerRef, triggerClass, onPlacementChange };
}
