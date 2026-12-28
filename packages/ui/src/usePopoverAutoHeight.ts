import * as React from "react";
import type { LoopsoarAPI } from "./types.js";

/**
 * 当前窗口可能已经把卡片限制在较小高度；只读 getBoundingClientRect 会把“被压扁后的高度”
 * 当成自然高度，窗口便越缩越小。把最外层纵向滚动区尚未展示的溢出量加回来，才能得到稳定
 * 的自然高度：内容少时贴合卡片，内容多时稳定顶到主进程允许的上限。
 */
export function naturalPopoverCardHeight(
  card: HTMLElement,
  styleOf: (node: HTMLElement) => { overflowY: string } = (node) => window.getComputedStyle(node),
): number {
  // 直接子项被 overflow:hidden 裁掉时，card.scrollHeight 仍保留真实内容高度。
  let height = card.getBoundingClientRect().height
    + Math.max(0, card.scrollHeight - card.clientHeight);
  const scrollers: HTMLElement[] = [];
  for (const node of card.querySelectorAll<HTMLElement>("*")) {
    const style = styleOf(node);
    const scrollable =
      (style.overflowY === "auto" || style.overflowY === "scroll")
      && node.scrollHeight > node.clientHeight + 1;
    if (!scrollable || scrollers.some((parent) => parent.contains(node))) continue;
    scrollers.push(node);
    height += node.scrollHeight - node.clientHeight;
  }
  return height;
}

/**
 * 独立浮层窗口按卡片真实高度贴合内容。
 *
 * 窗口只负责提供上限；卡片自然变矮时应收缩，内容超过上限时保持不变并由内部列表滚动。
 * 使用 ResizeObserver 而不是轮询，收起/展开任务组、加载完成、字体回流都会触发一次合并后的
 * requestAnimationFrame 汇报。
 */
export function usePopoverAutoHeight(
  cardRef: React.RefObject<HTMLElement | null>,
  api: LoopsoarAPI | null,
  ready: boolean,
): void {
  React.useLayoutEffect(() => {
    if (!api?.ui || typeof api.ui.resizePopover !== "function" || !ready) return;
    let frame = 0;
    let disposed = false;
    let lastHeight = -1;

    const report = (): void => {
      frame = 0;
      if (disposed) return;
      const card = cardRef.current;
      if (!card) return;
      const natural = naturalPopoverCardHeight(card);
      if (!Number.isFinite(natural) || natural <= 0) return;
      // .chrome-pop-shell 上下各 8px 透明边距。
      const height = Math.max(64, Math.min(2400, Math.ceil(natural + 16)));
      if (height === lastHeight) return;
      lastHeight = height;
      void api.ui!.resizePopover({ height }).then((result) => {
        if (!result?.ok && lastHeight === height) lastHeight = -1;
      }).catch(() => {
        if (lastHeight === height) lastHeight = -1;
      });
    };

    const schedule = (): void => {
      if (frame || disposed) return;
      frame = window.requestAnimationFrame(report);
    };

    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    if (observer && cardRef.current) observer.observe(cardRef.current);
    const mutations = typeof MutationObserver === "undefined" || !cardRef.current
      ? null
      : new MutationObserver(schedule);
    mutations?.observe(cardRef.current!, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class", "style", "hidden"],
    });
    window.addEventListener("resize", schedule);
    void document.fonts?.ready.then(schedule).catch(() => undefined);
    schedule();

    return () => {
      disposed = true;
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      mutations?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [api, cardRef, ready]);
}
