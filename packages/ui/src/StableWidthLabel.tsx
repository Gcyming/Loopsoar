/**
 * 触发按钮里的当前文案标签。
 *
 * 组件名保留给已有调用方：只跟随当前文案的宽度，不叠放其他候选的隐藏副本。
 * 超长时不再折行把胶囊撑高，而是保持单行、以省略号收尾；鼠标悬停在整颗按钮上时，
 * 由共享的 HoverMarquee 循环滚动显示完整文案。
 */
import * as React from "react";
import HoverMarquee from "./HoverMarquee.js";

/** 胶囊内长文案（模型名、权限名、档位名）的最大排版宽度；再长就省略 + 悬停滚动。 */
export const CHIP_LABEL_MAX_WIDTH = 220;
/** 工作区名的最大排版宽度：工作区胶囊还带文件夹和下拉箭头，留出更紧凑的上限。 */
export const WORKSPACE_LABEL_MAX_WIDTH = 170;

export interface StableWidthLabelProps {
  /** 当前实际显示的文案。 */
  current: string;
  /** 文案最大排版宽度（px）；不传时只受可用空间约束。 */
  maxWidth?: number;
  style?: React.CSSProperties;
  className?: string;
  /** 悬停触发容器（通常是整颗按钮）的选择器；未命中时退化为标签自身。 */
  triggerSelector?: string;
}

export function StableWidthLabel({
  current,
  maxWidth,
  style,
  className,
  triggerSelector,
}: StableWidthLabelProps): React.JSX.Element {
  return (
    <HoverMarquee
      text={current}
      className={className}
      triggerSelector={triggerSelector}
      style={{ ...(maxWidth !== undefined ? { maxWidth } : {}), ...style }}
    />
  );
}
