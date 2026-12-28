/**
 * 侧栏布局状态机（模式切换双端同拍过渡 + 合成层拖拽提示）。
 *
 * 性能取舍：
 *   · 收起/展开/vibe 切换：DOM 用 320ms 宽度过渡，主进程用同曲线 SidebarWidthAnimator
 *     驱动 WebContentsView，两边只提交目标宽度，不靠渲染层逐帧 IPC；也不截图冻结页面。
 *   · 拖拽只移动一个 transform 驱动的 guide；DOM 布局、React 状态和原生 bounds 都保持不动，
 *     松手时一次性提交最终宽度。
 *   · 展开期间内容暂不排版，过渡结束后淡入，避免文字在半宽容器里逐帧重排。
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { LAYOUT, computeSidebarMaxWidth, computeSidebarMinWidth, computeVibeSidebarBounds } from "loopsoar-contracts/layout";
import type { LoopsoarAPI, Preferences, SidebarMode } from "./types.js";

export interface SidebarLayoutOptions {
  api: LoopsoarAPI | null;
  preferences: Preferences | null;
  setPreferences: React.Dispatch<React.SetStateAction<Preferences | null>>;
  sidebarMode: SidebarMode;
  vibeModeActive: boolean;
  miniWindow: boolean;
  agentWindowOpen: boolean;
}

export interface SidebarLayout {
  sidebarWrapperRef: React.RefObject<HTMLDivElement | null>;
  /** 拖拽/落位时显示在网页与会话栏交界处的竖线，只写 transform，不触发布局。 */
  resizeGuideRef: React.RefObject<HTMLDivElement | null>;
  sidebarWidth: number;
  setSidebarWidth: React.Dispatch<React.SetStateAction<number>>;
  vibeSidebarWidth: number;
  sidebarDragging: boolean;
  /** 仅收起/展开等模式切换为 true；驱动 wrapper 的宽度过渡，拖拽/水合保持瞬时落位。 */
  sidebarAnimating: boolean;
  /** 展开内容是否可见；宽度原子跳变后下一帧再淡入，避免半宽文字重排帧。 */
  contentVisible: boolean;
  startResize: (event: React.MouseEvent<HTMLDivElement>) => void;
  activeVibeWidth: number;
  /** 外层 wrapper 实际渲染的宽度（原子落位，不做 width CSS 过渡）。 */
  effectiveSidebarWidth: number;
}

export function useSidebarLayout(options: SidebarLayoutOptions): SidebarLayout {
  const { api, preferences, setPreferences, sidebarMode, vibeModeActive, miniWindow, agentWindowOpen } = options;

  const [sidebarWidth, setSidebarWidth] = useState<number>(LAYOUT.SIDEBAR_WIDTH);
  const [vibeSidebarWidth, setVibeSidebarWidth] = useState<number>(0);
  const [sidebarDragging, setSidebarDragging] = useState(false);
  const [sidebarAnimating, setSidebarAnimating] = useState(false);
  const [contentVisible, setContentVisible] = useState(true);

  const sidebarWrapperRef = useRef<HTMLDivElement | null>(null);
  const resizeGuideRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const dragRafRef = useRef<number | null>(null);
  const dragWidthRef = useRef(0);
  const revealRafRef = useRef<number | null>(null);
  const apiRef = useRef(api);
  apiRef.current = api;

  const viewportWidth = typeof window === "undefined" ? 1440 : window.innerWidth;
  const vibeBounds = computeVibeSidebarBounds(viewportWidth);
  const activeVibeWidth = Math.min(
    Math.max(vibeBounds.min, vibeSidebarWidth > 0 ? vibeSidebarWidth : vibeBounds.min),
    vibeBounds.max,
  );
  const logicalSidebarWidth = agentWindowOpen
    ? 0
    : sidebarMode === "collapsed"
      ? LAYOUT.SIDEBAR_COLLAPSED_WIDTH
      : vibeModeActive
        ? activeVibeWidth
        : sidebarWidth;
  const [displayWidth, setDisplayWidth] = useState<number>(logicalSidebarWidth);
  const displayWidthRef = useRef(displayWidth);
  displayWidthRef.current = displayWidth;
  const revealTimerRef = useRef<number | null>(null);
  const nativeSidebarReadyRef = useRef(false);
  const animationMode = preferences?.animations ?? "full";

  const cancelReveal = (): void => {
    if (revealRafRef.current !== null) {
      cancelAnimationFrame(revealRafRef.current);
      revealRafRef.current = null;
    }
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
  };

  /** 模式切换：DOM 与原生视图同曲线走 320ms；拖拽/首次水合仍走瞬时落位。 */
  const commitWidth = useCallback((target: number, revealing: boolean, animate: boolean): void => {
    cancelReveal();
    const previous = displayWidthRef.current;
    const motion =
      animate
      && animationMode === "full"
      && previous > 0
      && target > 0
      && Math.abs(target - previous) > 0.5;
    displayWidthRef.current = target;
    setDisplayWidth(target);
    setSidebarAnimating(motion);
    void apiRef.current?.browser.setSidebarWidth({ width: target, animate: motion }).catch(() => undefined);
    if (motion) {
      // 展开时先隐藏内容，宽度到位后再淡入；收起时让内容跟随裁切淡出，到位后停止排版。
      setContentVisible(!revealing);
      revealTimerRef.current = window.setTimeout(() => {
        revealTimerRef.current = null;
        setSidebarAnimating(false);
        setContentVisible(revealing);
      }, LAYOUT.SIDEBAR_MOTION_MS + 20);
    } else {
      setSidebarAnimating(false);
      setContentVisible(target > LAYOUT.SIDEBAR_COLLAPSED_WIDTH);
    }
  }, [animationMode]);

  // 窗口缩放与偏好水合：把宽度夹在合法区间，随后由统一落位 effect 同步原生视图。
  useEffect(() => {
    const clamp = (): void => {
      const min = computeSidebarMinWidth(window.innerWidth);
      const max = computeSidebarMaxWidth(window.innerWidth);
      setSidebarWidth((current) => Math.min(Math.max(min, current), max));
      const vibe = computeVibeSidebarBounds(window.innerWidth);
      setVibeSidebarWidth((current) => (current > 0 ? Math.min(Math.max(vibe.min, current), vibe.max) : vibe.min));
    };
    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [preferences?.sidebarWidth, preferences?.vibeSidebarWidth]);

  useEffect(() => {
    const vibe = computeVibeSidebarBounds(window.innerWidth);
    const saved = preferences?.vibeSidebarWidth;
    setVibeSidebarWidth((current) => {
      const base = current > 0 ? current : typeof saved === "number" ? saved : vibe.min;
      return Math.min(Math.max(vibe.min, base), vibe.max);
    });
  }, [preferences?.vibeSidebarWidth]);

  useEffect(() => {
    if (!vibeModeActive) return;
    const vibe = computeVibeSidebarBounds(window.innerWidth);
    setVibeSidebarWidth(vibe.min);
  }, [vibeModeActive]);

  // 目标宽度变化：模式切换时 DOM 与原生网页同拍过渡；拖拽松手与启动水合保持瞬时落位。
  useEffect(() => {
    if (draggingRef.current) return;
    if (!preferences) return;
    const target = logicalSidebarWidth;
    if (target === displayWidthRef.current) {
      nativeSidebarReadyRef.current = true;
      return;
    }
    const expanding = target > displayWidthRef.current;
    const animate =
      nativeSidebarReadyRef.current
      && !miniWindow
      && !agentWindowOpen;
    nativeSidebarReadyRef.current = true;
    commitWidth(target, expanding, animate);
  }, [agentWindowOpen, commitWidth, logicalSidebarWidth, miniWindow, preferences]);

  useEffect(() => () => {
    cancelReveal();
    if (dragRafRef.current !== null) cancelAnimationFrame(dragRafRef.current);
  }, []);

  const startResize = useCallback(
    (event: React.MouseEvent<HTMLDivElement>): void => {
      event.preventDefault();
      cancelReveal();
      setSidebarAnimating(false);
      setContentVisible(true);
      const startX = event.clientX;
      const vibe = computeVibeSidebarBounds(window.innerWidth);
      const bounds = vibeModeActive
        ? { min: vibe.min, max: vibe.max }
        : { min: computeSidebarMinWidth(window.innerWidth), max: computeSidebarMaxWidth(window.innerWidth) };
      const startWidth = displayWidthRef.current;
      if (startWidth <= LAYOUT.SIDEBAR_COLLAPSED_WIDTH || miniWindow || agentWindowOpen) return;

      draggingRef.current = true;
      setSidebarDragging(true);
      dragWidthRef.current = startWidth;
      const guide = resizeGuideRef.current;
      const label = guide?.querySelector<HTMLElement>("[data-resize-guide-label]") ?? null;
      const showGuide = (): void => {
        if (!guide) return;
        guide.style.right = `${startWidth}px`;
        guide.style.opacity = "1";
        guide.style.transform = "translate3d(0, 0, 0)";
        if (label) label.textContent = `${Math.round(startWidth)} px`;
      };
      showGuide();
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";

      const onMove = (e: MouseEvent): void => {
        const next = Math.max(bounds.min, Math.min(bounds.max, startWidth - (e.clientX - startX)));
        dragWidthRef.current = next;
        if (dragRafRef.current !== null) return;
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null;
          const latest = dragWidthRef.current;
          const delta = latest - startWidth;
          if (guide) guide.style.transform = `translate3d(${-delta}px, 0, 0)`;
          if (label) label.textContent = `${Math.round(latest)} px`;
        });
      };

      const finishGuide = (): void => {
        if (guide) {
          guide.style.opacity = "0";
          guide.style.transform = "translate3d(0, 0, 0)";
        }
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };

      const onUp = (e: MouseEvent): void => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onBlur);
        if (dragRafRef.current !== null) {
          cancelAnimationFrame(dragRafRef.current);
          dragRafRef.current = null;
        }
        const next = Math.max(bounds.min, Math.min(bounds.max, startWidth - (e.clientX - startX)));
        draggingRef.current = false;
        setSidebarDragging(false);
        setSidebarAnimating(false);
        finishGuide();
        if (vibeModeActive) setVibeSidebarWidth(next);
        else setSidebarWidth(next);
        if (api) void api.browser.setSidebarWidth({ width: next, animate: false }).catch(() => undefined);
        displayWidthRef.current = next;
        setDisplayWidth(next);
        if (api && preferences) {
          void api.settings
            .setPreferences(
              vibeModeActive
                ? { ...preferences, vibeSidebarWidth: next }
                : { ...preferences, sidebarWidth: next },
            )
            .then((result) => setPreferences(result.preferences))
            .catch(() => undefined);
        }
      };

      const onBlur = (): void => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("blur", onBlur);
        if (dragRafRef.current !== null) {
          cancelAnimationFrame(dragRafRef.current);
          dragRafRef.current = null;
        }
        draggingRef.current = false;
        setSidebarDragging(false);
        finishGuide();
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("blur", onBlur);
    },
    [agentWindowOpen, api, miniWindow, preferences, setPreferences, vibeModeActive],
  );

  return {
    sidebarWrapperRef,
    resizeGuideRef,
    sidebarWidth,
    setSidebarWidth,
    vibeSidebarWidth,
    sidebarDragging,
    sidebarAnimating,
    contentVisible,
    startResize,
    activeVibeWidth,
    effectiveSidebarWidth: displayWidth,
  };
}
