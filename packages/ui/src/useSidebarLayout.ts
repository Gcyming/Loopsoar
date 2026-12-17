/**
 * 侧栏布局状态机（P2-1 状态自持子系统）。
 *
 * 拥有侧栏宽度、Vibecoding 独立宽度、拖拽手势、窗口 resize 夹紧，以及
 * 原生网页视图的逐帧宽度同步。App 只消费有效宽度和拖拽回调。
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import { LAYOUT, computeSidebarMaxWidth, computeSidebarMinWidth, computeVibeSidebarBounds } from "loopsoar-contracts/layout";
import type { LoopsoarAPI, Preferences, SidebarMode } from "./types.js";
import { setOverlayReason } from "./nativeOverlayReasons.js";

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
  /**
   * 侧栏外框（唯一拥有 width 的节点）：拖拽时由本 hook **直接写它的 style.width**，
   * 不走 React 状态 —— 见 startResize 里的注释。
   */
  sidebarWrapperRef: React.RefObject<HTMLDivElement | null>;
  sidebarWidth: number;
  setSidebarWidth: React.Dispatch<React.SetStateAction<number>>;
  vibeSidebarWidth: number;
  sidebarDragging: boolean;
  startResize: (event: React.MouseEvent<HTMLDivElement>) => void;
  activeVibeWidth: number;
  effectiveSidebarWidth: number;
}

export function useSidebarLayout(options: SidebarLayoutOptions): SidebarLayout {
  const { api, preferences, setPreferences, sidebarMode, vibeModeActive, miniWindow, agentWindowOpen } = options;

  const [sidebarWidth, setSidebarWidth] = useState<number>(360);
  /** Vibecoding 模式独立侧栏宽度（0 = 未初始化，进入时用 vibe 最小宽度）。 */
  const [vibeSidebarWidth, setVibeSidebarWidth] = useState<number>(0);
  /** 侧栏拖拽中：拖拽时宽度必须逐帧跟手，不能开 CSS 过渡。 */
  const [sidebarDragging, setSidebarDragging] = useState(false);
  /** 供 IPC effect 同步读取（state 更新是异步的，拖拽时序里必须用 ref）。 */
  const sidebarDraggingRef = useRef(false);
  /** 最近一次逻辑对齐宽度（诊断/动画回退用）。 */
  const nativeSidebarWidthRef = useRef<number | null>(null);
  /** 原生视图宽度是否已完成启动水合：首次同步瞬时落位，之后才允许过渡。 */
  const nativeSidebarReadyRef = useRef(false);
  /** 侧栏外框 DOM 引用（拖拽期间直接改它的 width，避免整棵 App 重渲染）。 */
  const sidebarWrapperRef = useRef<HTMLDivElement | null>(null);
  /** 拖拽中的实时宽度（null = 非拖拽）。 */
  const dragWidthRef = useRef<number | null>(null);
  /** 拖拽绘制的 rAF 句柄（一次鼠标动作可能连发多次 mousemove）。 */
  const dragRafRef = useRef<number | null>(null);

  /**
   * 拖拽期间：任何一次 React 重渲染（比如流式输出）都会把 wrapper 的 width 写回**旧状态值**，
   * 表现为「拖到一半宽度弹回去」。这里在每次渲染后把实时宽度补回去。
   * 只动一个元素的 style.width，不触发重排风暴，也不会引起额外渲染。
   */
  React.useLayoutEffect(() => {
    const el = sidebarWrapperRef.current;
    if (!el || dragWidthRef.current === null) return;
    el.style.width = `${dragWidthRef.current}px`;
  });

  // 侧栏宽度硬约束（ADR-0037）：窗口 resize 与偏好水合后重新夹紧。
  useEffect(() => {
    const clamp = (): void => {
      const min = computeSidebarMinWidth(window.innerWidth);
      const max = computeSidebarMaxWidth(window.innerWidth);
      setSidebarWidth((w) => Math.min(Math.max(min, w), max));
      const vibe = computeVibeSidebarBounds(window.innerWidth);
      setVibeSidebarWidth((w) => (w > 0 ? Math.min(Math.max(vibe.min, w), vibe.max) : vibe.min));
    };
    clamp();
    window.addEventListener("resize", clamp);
    return () => window.removeEventListener("resize", clamp);
  }, [preferences?.sidebarWidth, preferences?.vibeSidebarWidth]);

  // 偏好水合：读取用户上次在 Vibecoding 模式拖出的宽度。
  useEffect(() => {
    const vibe = computeVibeSidebarBounds(window.innerWidth);
    const saved = preferences?.vibeSidebarWidth;
    setVibeSidebarWidth((w) => {
      const base = w > 0 ? w : (typeof saved === "number" ? saved : vibe.min);
      return Math.min(Math.max(vibe.min, base), vibe.max);
    });
  }, [preferences?.vibeSidebarWidth]);

  // 侧栏拖拽：mousemove 实时改 DOM 宽度，松开时持久化 + 同步原生视图。
  const startResize = useCallback(
    (event: React.MouseEvent<HTMLDivElement>): void => {
      event.preventDefault();
      const startX = event.clientX;
      // Vibecoding 模式用独立窄区间；切回搜索模式恢复标准区间。
      const vibe = computeVibeSidebarBounds(window.innerWidth);
      const bounds = vibeModeActive
        ? { min: vibe.min, max: vibe.max }
        : { min: computeSidebarMinWidth(window.innerWidth), max: computeSidebarMaxWidth(window.innerWidth) };
      const startWidth = vibeModeActive
        ? Math.min(Math.max(vibe.min, vibeSidebarWidth || vibe.min), vibe.max)
        : sidebarWidth;
      // 拖拽期间隐藏原生 WebContentsView，否则鼠标移入浏览器区后 mousemove 会被它吞掉。
      setOverlayReason(api, "sidebar-resize", true);
      sidebarDraggingRef.current = true;
      setSidebarDragging(true);
      /**
       * 拖拽中：**不 setState**。
       *
       * 旧实现在每次 mousemove 都 setSidebarWidth —— 那是 App 级状态，一次移动就把
       * 侧栏 / 消息列表 / 输入区 / 标题栏整棵树重渲染一遍；高刷鼠标一秒能发 100+ 次，
       * 于是「一拖就卡」。现在只改 wrapper 的 style.width（合成器友好的单属性写入），
       * 用 rAF 合并多次移动，松手时才提交一次状态。
       */
      const onMove = (e: MouseEvent): void => {
        const next = Math.max(bounds.min, Math.min(bounds.max, startWidth - (e.clientX - startX)));
        dragWidthRef.current = next;
        if (dragRafRef.current !== null) return;
        dragRafRef.current = requestAnimationFrame(() => {
          dragRafRef.current = null;
          const el = sidebarWrapperRef.current;
          if (el && dragWidthRef.current !== null) el.style.width = `${dragWidthRef.current}px`;
        });
      };
      const onUp = (e: MouseEvent): void => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        sidebarDraggingRef.current = false;
        setSidebarDragging(false);
        if (dragRafRef.current !== null) {
          cancelAnimationFrame(dragRafRef.current);
          dragRafRef.current = null;
        }
        const next = Math.max(bounds.min, Math.min(bounds.max, startWidth - (e.clientX - startX)));
        // 先清掉直接写入的宽度，再交给 React 状态：否则被覆盖的 inline style 会挡住新渲染。
        const el = sidebarWrapperRef.current;
        if (el) el.style.width = "";
        dragWidthRef.current = null;
        if (vibeModeActive) setVibeSidebarWidth(next);
        else setSidebarWidth(next);
        setOverlayReason(api, "sidebar-resize", false);
        // 松手时原生视图宽度直接落位（拖拽过程视图是隐藏的，不需要补动画）。
        void api?.browser.setSidebarWidth({ width: next, animate: false }).catch(() => {});
        if (api && preferences) {
          void api.settings
            .setPreferences(
              vibeModeActive
                ? { ...preferences, vibeSidebarWidth: next }
                : { ...preferences, sidebarWidth: next },
            )
            .then((r) => setPreferences(r.preferences))
            .catch(() => {});
        }
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [api, preferences, sidebarWidth, vibeModeActive, vibeSidebarWidth, setPreferences],
  );

  useEffect(() => {
    if (!vibeModeActive) return;
    const vibe = computeVibeSidebarBounds(window.innerWidth);
    setVibeSidebarWidth(vibe.min);
  }, [vibeModeActive]);

  /** 生效的侧栏宽度（收起态只用图标条宽度，让网页区自然变宽）。 */
  const vibeBounds = computeVibeSidebarBounds(typeof window === "undefined" ? 1440 : window.innerWidth);
  /** Vibecoding 生效宽度：始终夹在 [vibe.min, vibe.max]。 */
  const activeVibeWidth = Math.min(
    Math.max(vibeBounds.min, vibeSidebarWidth > 0 ? vibeSidebarWidth : vibeBounds.min),
    vibeBounds.max,
  );
  const effectiveSidebarWidth = agentWindowOpen
    ? 0
    : sidebarMode === "collapsed"
      ? LAYOUT.SIDEBAR_COLLAPSED_WIDTH
      : vibeModeActive
        ? activeVibeWidth
        : sidebarWidth;

  useEffect(() => {
    if (!api || miniWindow || !preferences) return;
    const target = effectiveSidebarWidth;
    const previous = nativeSidebarWidthRef.current;
    // 启动水合必须瞬时落位；拖拽时逐帧跟手且不播动画。
    const animate = nativeSidebarReadyRef.current && !sidebarDraggingRef.current;
    nativeSidebarReadyRef.current = true;
    // 宽度没变（只是其它偏好更新导致 effect 重跑）：不重播动画，否则会留下静态快照遮住网页。
    if (previous === target) {
      return;
    }
    nativeSidebarWidthRef.current = target;
    // 拖拽期间原生网页视图被 overlay 隐藏，逐帧同步 setBounds 没有视觉收益，
    // 反而会以 60 次/秒的频率压主进程布局；拖拽结束的 onUp 会一次性落位。
    if (sidebarDraggingRef.current) {
      return;
    }
    if (!animate) {
      void api.browser.setSidebarWidth({ width: target, animate: false }).catch(() => {});
      return;
    }
    /**
     * 左右同拍：DOM 侧栏 CSS 过渡 320ms；原生网页视图的宽度动画由主进程自己计时、
     * 同一条曲线驱动（只接一次 IPC）。不再从渲染层逐帧 IPC：渲染层重排掉帧时
     * 原生边界反而不受影响，也省掉每帧一次跨进程调用。
     */
    void api.browser.setSidebarWidth({ width: target, animate: true }).catch(() => {});
  }, [api, effectiveSidebarWidth, miniWindow, preferences]);

  return {
    sidebarWrapperRef,
    sidebarWidth,
    setSidebarWidth,
    vibeSidebarWidth,
    sidebarDragging,
    startResize,
    activeVibeWidth,
    effectiveSidebarWidth,
  };
}
