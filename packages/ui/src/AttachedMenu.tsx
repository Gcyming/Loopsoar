/** 与触发框同宽、零间隙的通用浮层面板；内容可以是选择列表或自定义操作项。 */
import * as React from "react";
import AnchoredPopover from "./AnchoredPopover.js";
import type { PopoverPlacement } from "./popoverPosition.js";
import type { AttachedGeometry } from "./attachedGeometry.js";

export interface AttachedMenuProps {
  anchorRef: React.RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  onPlacementChange?: (placement: PopoverPlacement, geometry?: AttachedGeometry) => void;
  placement?: PopoverPlacement;
  minWidth?: number;
  testId?: string;
  className?: string;
  panelData?: Record<`data-${string}`, string | undefined>;
  children: React.ReactNode;
}

export default function AttachedMenu({
  anchorRef,
  open,
  onClose,
  onPlacementChange,
  placement = "bottom-start",
  minWidth,
  testId,
  className,
  panelData,
  children,
}: AttachedMenuProps): React.ReactElement {
  return (
    <AnchoredPopover
      anchorRef={anchorRef}
      open={open}
      onClose={onClose}
      attached
      matchAnchorWidth
      minWidth={minWidth}
      placement={placement}
      onPlacementChange={onPlacementChange}
    >
      <div
        role="menu"
        data-testid={testId}
        className={`attached-menu${className ? ` ${className}` : ""}`}
        {...panelData}
      >
        {children}
      </div>
    </AnchoredPopover>
  );
}
