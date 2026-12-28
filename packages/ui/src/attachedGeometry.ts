/**
 * 贴合式浮层的逐角拼接规则。
 *
 * 不能按整条边一刀切：触发框很窄，菜单有可读最小宽度（权限菜单、会话行「⋯」等），
 * 浮层只在一侧探出触发框时，探出的那两个外角仍是普通圆角；把它们也切成直角，
 * 浮层就像被裁掉了一块。这里只比较水平投影——连接侧的上下边由 placement 保证贴合。
 */
import type { PopoverPlacement } from "./popoverPosition.js";

/** 判定水平坐标是否落在连接对方边上；容许亚像素布局取整。 */
const EDGE_EPSILON = 0.75;
export const ATTACHED_PANEL_RADIUS = 8;

export interface AttachedCorners {
  topLeft: boolean;
  topRight: boolean;
  bottomLeft: boolean;
  bottomRight: boolean;
}

export interface AttachedGeometry {
  placement: PopoverPlacement;
  /** true = 浮层该角正贴着触发框，应取消圆角。 */
  panel: AttachedCorners;
  /** true = 触发框该角正贴着浮层，应取消圆角。 */
  trigger: AttachedCorners;
}

export interface HorizontalRect {
  left: number;
  right: number;
}

function emptyCorners(): AttachedCorners {
  return { topLeft: false, topRight: false, bottomLeft: false, bottomRight: false };
}

function covers(span: HorizontalRect, x: number): boolean {
  return x >= span.left - EDGE_EPSILON && x <= span.right + EDGE_EPSILON;
}

export function computeAttachedGeometry(
  placement: PopoverPlacement,
  anchor: HorizontalRect,
  panel: HorizontalRect,
): AttachedGeometry {
  const panelCorners = emptyCorners();
  const triggerCorners = emptyCorners();
  const below = placement.startsWith("bottom");

  // 浮层在锚点下方：相接的是浮层上沿和触发框下沿；反之相接的是下沿和上沿。
  const panelEdge = below
    ? { left: "topLeft" as const, right: "topRight" as const }
    : { left: "bottomLeft" as const, right: "bottomRight" as const };
  const triggerEdge = below
    ? { left: "bottomLeft" as const, right: "bottomRight" as const }
    : { left: "topLeft" as const, right: "topRight" as const };

  panelCorners[panelEdge.left] = covers(anchor, panel.left);
  panelCorners[panelEdge.right] = covers(anchor, panel.right);
  triggerCorners[triggerEdge.left] = covers(panel, anchor.left);
  triggerCorners[triggerEdge.right] = covers(panel, anchor.right);
  return { placement, panel: panelCorners, trigger: triggerCorners };
}

export function sameAttachedGeometry(
  left: AttachedGeometry | null,
  right: AttachedGeometry | null,
): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return (
    left.placement === right.placement &&
    left.panel.topLeft === right.panel.topLeft &&
    left.panel.topRight === right.panel.topRight &&
    left.panel.bottomLeft === right.panel.bottomLeft &&
    left.panel.bottomRight === right.panel.bottomRight &&
    left.trigger.topLeft === right.trigger.topLeft &&
    left.trigger.topRight === right.trigger.topRight &&
    left.trigger.bottomLeft === right.trigger.bottomLeft &&
    left.trigger.bottomRight === right.trigger.bottomRight
  );
}

/**
 * 触发框连接侧的逐角 modifier，例如 `is-joined-bottom-left`。
 * CSS 只给真正贴住浮层的那个角去圆角，另一角保持自己的形状。
 */
export function attachedTriggerCornerClasses(geometry: AttachedGeometry | null | undefined): string {
  if (!geometry) return "";
  const classes: string[] = [];
  if (geometry.trigger.topLeft) classes.push("is-joined-top-left");
  if (geometry.trigger.topRight) classes.push("is-joined-top-right");
  if (geometry.trigger.bottomLeft) classes.push("is-joined-bottom-left");
  if (geometry.trigger.bottomRight) classes.push("is-joined-bottom-right");
  return classes.join(" ");
}

/** 浮层的四角圆角值（顺序：左上 右上 右下 左下）。 */
export function attachedPanelBorderRadius(geometry: AttachedGeometry | null | undefined): string {
  const r = (joined: boolean): string => (joined ? "0px" : `${ATTACHED_PANEL_RADIUS}px`);
  if (!geometry) return `${ATTACHED_PANEL_RADIUS}px`;
  const { topLeft, topRight, bottomRight, bottomLeft } = geometry.panel;
  return `${r(topLeft)} ${r(topRight)} ${r(bottomRight)} ${r(bottomLeft)}`;
}
