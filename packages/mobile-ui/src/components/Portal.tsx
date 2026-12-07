/**
 * 把子树渲染到 document.body。
 *
 * 为什么必须有它：模态层用 position: fixed 定位，但 CSS 规定——
 * **祖先只要有 transform / filter / perspective / contain，fixed 的包含块就变成那个祖先**。
 * 移动端的页面进入动画（.app-tab-panel > * 上的 page-in）正好用了 transform，
 * 于是弹窗被钉在"供应商编辑页"的坐标系里：位置随内容高度浮动、超出屏幕还要整页滚动，
 * 报上来的现象就是"弹窗错位、还能上下滑"。
 *
 * 与其给每个可能被包住的祖先写 transform: none（动画还要用），不如把模态层搬出这棵树。
 * 这也顺带解决 z-index 战：body 下没有其他层叠上下文与它竞争。
 */
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface PortalProps {
  children: ReactNode;
}

export function Portal({ children }: PortalProps) {
  // 首帧没有 document（SSR/测试环境下 renderToString 时），用 state 让第二帧再挂 portal。
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setHost(document.body);
  }, []);
  if (!host) return null;
  return createPortal(children, host);
}
