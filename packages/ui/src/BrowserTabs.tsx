/**
 * 最顶行标签页（Chrome/Edge 式）：与窗口控制按钮同一行，由 TitleBar 的 tabs 插槽渲染。
 *
 * 视觉契约（用户第 10 轮反馈）：
 *   · 非活动标签：透明底、次级文字色，不画任何描边/白框；
 *   · 活动标签：填充为工具条同色（与下一行导航栏连成一片），文字高亮；
 *   · 关闭按钮只在悬停时出现（预留宽度，不引起重排）；
 *   · 整条标签区都是 `no-drag`（WebkitAppRegion），否则点击标签会被当成拖动窗口。
 *
 * Agent 工作区（Slice H）：Agent 打开/导航过的网页不再占用普通标签位，
 * 而是折叠进标签条最前面的一个 chip；点开在 chip 下方展开列表，点某项进入它所属的页面。
 *
 * 纯展示：选择/关闭/新建/展开全部由 App 注入，组件不碰浏览器状态。
 */
import * as React from "react";
import { createPortal } from "react-dom";
import { BRAND, MOTION, RADIUS } from "./theme.js";
import { Icon } from "./Icon.js";
import { useT } from "./i18n.js";
import HoverMarquee from "./HoverMarquee.js";
import type { TabState } from "./types.js";

/** 所有普通标签保持同一宽度；数量超过标题栏容量后横向滚动，不再压缩或裁掉半张标签。 */
const TAB_WIDTH = 200;
const TAB_EDGE_ZONE = 32;
const TAB_EDGE_SPEED = 14;
const TAB_COMMIT_FALLBACK_MS = 600;

interface TabScrollState {
  overflow: boolean;
  canLeft: boolean;
  canRight: boolean;
  /** 左右两侧被视口裁掉一部分的标签（只用于渐隐和露出关闭键）。 */
  partialLeftId: string | null;
  partialRightId: string | null;
  closeLeftId: string | null;
  closeRightId: string | null;
}

const EMPTY_TAB_SCROLL: TabScrollState = {
  overflow: false,
  canLeft: false,
  canRight: false,
  partialLeftId: null,
  partialRightId: null,
  closeLeftId: null,
  closeRightId: null,
};

function tabMotionReduced(): boolean {
  return document.documentElement.dataset.animations === "off"
    || Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

export type TabMenuAction =
  | "new-right"
  | "reload"
  | "duplicate"
  | "mute"
  | "unmute"
  | "pin"
  | "unpin"
  | "close"
  | "reopen"
  | "close-others"
  | "close-right"
  | "copy-url";

export interface BrowserTabsProps {
  /** 普通标签（用户自己的标签；Agent 绑定标签已由调用方分到 boundTabs）。 */
  tabs: TabState[];
  /** Agent 工作区里的标签（顺序与宿主 listTabs 一致）。 */
  boundTabs: TabState[];
  /** 点 chip：由 App 打开独立浮层（网页既不消失也不被挤）。 */
  onToggleWorkspace: () => void;
  onSelectTab: (tabId: string) => void;
  /** 拖拽重排：把 tabId 插到 targetTabId 左侧/右侧。 */
  onMoveTab: (tabId: string, targetTabId: string, after: boolean) => void;
  onCloseTab: (tabId: string) => void;
  onNewTab: () => void;
  /** 标签右键菜单动作统一交给 App：组件不直接碰 IPC，保持纯展示。 */
  onTabAction: (action: TabMenuAction, tabId: string) => void;
  /** 右键标签：交给 App 打开独立浮层窗口（浮在原生网页之上，不隐藏/不重绘网页）。 */
  onOpenTabMenu: (tabId: string, anchor: { x: number; y: number; width: number; height: number }) => void;
  /** 跨会话任务条：所有带 Agent 工作区的会话。 */
  agentTasks: { sessionId: string; tabs: TabState[] }[];
}

function BrowserTabs({
  tabs,
  boundTabs,
  onToggleWorkspace,
  onSelectTab,
  onMoveTab,
  onCloseTab,
  onNewTab,
  onTabAction,
  onOpenTabMenu,
  agentTasks,
}: BrowserTabsProps): React.ReactElement {
  const tr = useT();
  const taskCount = Math.max(agentTasks.length, boundTabs.length > 0 ? 1 : 0);
  const [dragTabId, setDragTabId] = React.useState<string | null>(null);
  /** 拖拽期间的本地顺序：拖动时实时重排，松手才提交给宿主。 */
  const [dragOrder, setDragOrder] = React.useState<string[] | null>(null);
  /** 拖拽中的浮层标签：位置被限制在标签条内，绝不跟着鼠标跑到网页上。 */
  const [ghost, setGhost] = React.useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const stripRef = React.useRef<HTMLDivElement | null>(null);
  const viewportRef = React.useRef<HTMLDivElement | null>(null);
  const tabElsRef = React.useRef(new Map<string, HTMLDivElement>());
  const knownIdsRef = React.useRef(new Set<string>());
  const prevLayoutRectsRef = React.useRef(new Map<string, number>());
  const motionAnimationsRef = React.useRef(new Map<string, Animation>());
  const [scrollState, setScrollState] = React.useState<TabScrollState>(EMPTY_TAB_SCROLL);
  const [hoveredTabId, setHoveredTabId] = React.useState<string | null>(null);
  const [closeGhost, setCloseGhost] = React.useState<{
    tab: TabState;
    title: string;
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const closeGhostTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(() => () => {
    if (closeGhostTimerRef.current) clearTimeout(closeGhostTimerRef.current);
    for (const animation of motionAnimationsRef.current.values()) animation.cancel();
    motionAnimationsRef.current.clear();
  }, []);
  const dragIdRef = React.useRef<string | null>(null);
  const dragOrderRef = React.useRef<string[] | null>(null);
  const ghostElRef = React.useRef<HTMLDivElement | null>(null);
  const commitTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingOrderRef = React.useRef<string[] | null>(null);
  const dragXRef = React.useRef(0);
  const dragSpeedRef = React.useRef(0);
  const dragFrameRef = React.useRef<number | null>(null);
  const [pointerTracking, setPointerTracking] = React.useState(false);
  const tabsRef = React.useRef(tabs);
  tabsRef.current = tabs;
  const pointerRef = React.useRef<{
    tabId: string;
    pointerId: number;
    startX: number;
    startY: number;
    grabOffset: number;
    stripRect: DOMRect;
    left: number;
    top: number;
    width: number;
    height: number;
    /** 右侧功能键/侧栏左缘：浮层最多到这里。 */
    maxRight: number;
    started: boolean;
  } | null>(null);

  const openMenu = (event: React.MouseEvent, tabId: string): void => {
    event.preventDefault();
    event.stopPropagation();
    onOpenTabMenu(tabId, { x: Math.round(event.clientX), y: Math.round(event.clientY), width: 1, height: 1 });
  };
  const orderedTabs = React.useMemo(() => {
    if (!dragOrder) return tabs;
    const byId = new Map(tabs.map((tab) => [tab.id, tab]));
    const list = dragOrder.map((id) => byId.get(id)).filter((tab): tab is TabState => Boolean(tab));
    for (const tab of tabs) if (!dragOrder.includes(tab.id)) list.push(tab);
    return list;
  }, [dragOrder, tabs]);
  const orderedTabsRef = React.useRef(orderedTabs);
  orderedTabsRef.current = orderedTabs;

  const measureScroll = React.useCallback((): void => {
    const strip = stripRef.current;
    if (!strip) return;
    const overflow = strip.scrollWidth - strip.clientWidth > 1;
    const next = {
      overflow,
      canLeft: overflow && strip.scrollLeft > 1,
      canRight: overflow && strip.scrollLeft < strip.scrollWidth - strip.clientWidth - 1,
      partialLeftId: null as string | null,
      partialRightId: null as string | null,
      closeLeftId: null as string | null,
      closeRightId: null as string | null,
    };
    // 用布局坐标判断裁剪（不受 FLIP/拖拽浮层 transform 影响）。关闭键左右各有
    // 6px 留白，所以只有它真的越过视口边缘时才需要另画一个贴边的关闭键。
    const visibleStart = strip.scrollLeft;
    const visibleEnd = visibleStart + strip.clientWidth;
    for (const [id, el] of tabElsRef.current) {
      if (id === dragIdRef.current || el.offsetWidth <= 0) continue;
      const start = el.offsetLeft;
      const end = start + el.offsetWidth;
      if (end <= visibleStart + 1 || start >= visibleEnd - 1) continue;
      if (start < visibleStart - 1) {
        next.partialLeftId = id;
        if (end - 24 < visibleStart - 1) next.closeLeftId = id;
      }
      if (end > visibleEnd + 1) {
        next.partialRightId = id;
        if (end - 6 > visibleEnd + 1) next.closeRightId = id;
      }
    }
    setScrollState((previous) => (
      previous.overflow === next.overflow && previous.canLeft === next.canLeft && previous.canRight === next.canRight
        && previous.partialLeftId === next.partialLeftId && previous.partialRightId === next.partialRightId
        && previous.closeLeftId === next.closeLeftId && previous.closeRightId === next.closeRightId
        ? previous
        : next
    ));
  }, []);

  const stopAutoScroll = React.useCallback((): void => {
    if (dragFrameRef.current !== null) cancelAnimationFrame(dragFrameRef.current);
    dragFrameRef.current = null;
    dragSpeedRef.current = 0;
  }, []);

  const clearCommitTimer = React.useCallback((): void => {
    if (commitTimerRef.current !== null) clearTimeout(commitTimerRef.current);
    commitTimerRef.current = null;
  }, []);

  React.useEffect(() => () => {
    stopAutoScroll();
    clearCommitTimer();
  }, [clearCommitTimer, stopAutoScroll]);

  const stopTabMotion = React.useCallback((id: string): void => {
    const running = motionAnimationsRef.current.get(id);
    if (!running) return;
    running.cancel();
    motionAnimationsRef.current.delete(id);
  }, []);

  const animateTabMotion = React.useCallback((id: string, el: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions): void => {
    stopTabMotion(id);
    const animation = el.animate(frames, options);
    animation.id = `tab-motion-${id}`;
    motionAnimationsRef.current.set(id, animation);
    const forget = (): void => {
      if (motionAnimationsRef.current.get(id) === animation) motionAnimationsRef.current.delete(id);
    };
    animation.onfinish = forget;
    animation.oncancel = forget;
  }, [stopTabMotion]);

  const commitDrag = React.useCallback((): void => {
    const source = dragIdRef.current;
    const order = dragOrderRef.current;
    dragIdRef.current = null;
    dragOrderRef.current = null;
    stopAutoScroll();
    setDragTabId(null);
    setGhost(null);
    if (!source || !order) {
      setDragOrder(null);
      return;
    }
    if (order.join("\u0000") === tabsRef.current.map((tab) => tab.id).join("\u0000")) {
      setDragOrder(null);
      return;
    }
    // 本地先保留落点顺序，等宿主的快照真正追上后再释放。否则松手瞬间会先弹回原位、
    // 再跳到新位置；快速连续拖动/大量标签时还会把点击落点算错。
    setDragOrder(order);
    pendingOrderRef.current = order;
    clearCommitTimer();
    commitTimerRef.current = setTimeout(() => {
      if (pendingOrderRef.current !== order) return;
      pendingOrderRef.current = null;
      setDragOrder(null);
    }, TAB_COMMIT_FALLBACK_MS);
    const index = order.indexOf(source);
    const nextId = order[index + 1];
    const prevId = order[index - 1];
    if (nextId) onMoveTab(source, nextId, false);
    else if (prevId) onMoveTab(source, prevId, true);
  }, [clearCommitTimer, onMoveTab, stopAutoScroll]);

  const cancelDrag = React.useCallback((): void => {
    dragIdRef.current = null;
    dragOrderRef.current = null;
    stopAutoScroll();
    setDragTabId(null);
    setDragOrder(null);
    setGhost(null);
  }, [stopAutoScroll]);

  // 宿主快照与落点一致后释放乐观顺序；标签被外部关闭时也立即退出本地排序。
  React.useEffect(() => {
    if (dragTabId || !dragOrder) return;
    const actual = tabs.map((tab) => tab.id);
    const missing = dragOrder.some((id) => !actual.includes(id));
    const settled = actual.length === dragOrder.length && actual.every((id, index) => id === dragOrder[index]);
    if (!settled && !missing && actual.length === dragOrder.length) return;
    pendingOrderRef.current = null;
    clearCommitTimer();
    setDragOrder(null);
  }, [clearCommitTimer, dragOrder, dragTabId, tabs]);

  // 单一的布局位移 FLIP：排序、补位、关闭都只从上一次布局坐标平滑走到新坐标。
  // offsetLeft 不受进行中的 transform 影响，避免把动画中间帧当成新的落点。
  React.useLayoutEffect(() => {
    const previous = prevLayoutRectsRef.current;
    const next = new Map<string, number>();
    const reduced = tabMotionReduced();
    if (reduced) for (const animation of motionAnimationsRef.current.values()) animation.cancel();
    for (const tab of orderedTabs) {
      const el = tabElsRef.current.get(tab.id);
      if (!el) continue;
      const left = el.offsetLeft;
      next.set(tab.id, left);
      const before = previous.get(tab.id);
      if (reduced || before === undefined || dragTabId === tab.id) continue;
      const delta = before - left;
      if (Math.abs(delta) < 0.5) continue;
      animateTabMotion(
        tab.id,
        el,
        [{ transform: `translate3d(${delta}px, 0, 0)` }, { transform: "translate3d(0, 0, 0)" }],
        { duration: 160, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      );
    }
    prevLayoutRectsRef.current = next;
    measureScroll();
  }, [dragTabId, orderedTabs]);

  // 新标签只做一次“从压扁到舒展”的入场：单向缓出，不越过终态，也没有随后回弹。
  React.useLayoutEffect(() => {
    const known = knownIdsRef.current;
    const reduced = tabMotionReduced();
    for (const id of [...known]) if (!tabs.some((tab) => tab.id === id)) known.delete(id);
    if (!reduced) {
      for (const tab of tabs) {
        if (known.has(tab.id)) continue;
        const el = tabElsRef.current.get(tab.id);
        if (!el) continue;
        animateTabMotion(
          tab.id,
          el,
          [
            { opacity: 0, transform: "translate3d(0, 4px, 0) scale(0.95, 0.88)" },
            { opacity: 1, transform: "translate3d(0, 0, 0) scale(1, 1)" },
          ],
          { duration: 220, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
        );
      }
    }
    for (const tab of tabs) known.add(tab.id);
  }, [animateTabMotion, tabs]);

  const draggedTab = dragTabId ? orderedTabs.find((tab) => tab.id === dragTabId) ?? null : null;
  const activeTabId = tabs.find((tab) => tab.active)?.id ?? null;

  /** 用滚动内容坐标找落点；布局坐标不受 FLIP transform 与瞬时滚动偏移影响。 */
  const findTarget = React.useCallback((clientX: number, dragId: string): { id: string; after: boolean } | null => {
    const strip = stripRef.current;
    if (!strip) return null;
    const x = clientX - strip.getBoundingClientRect().left + strip.scrollLeft;
    let last: string | null = null;
    for (const tab of orderedTabsRef.current) {
      if (tab.id === dragId) continue;
      const el = tabElsRef.current.get(tab.id);
      if (!el) continue;
      last = tab.id;
      if (x < el.offsetLeft + el.offsetWidth / 2) return { id: tab.id, after: false };
    }
    return last ? { id: last, after: true } : null;
  }, []);

  const reorderTo = React.useCallback((target: { id: string; after: boolean }, dragId: string): void => {
    const dragged = tabsRef.current.find((tab) => tab.id === dragId);
    const targetTab = tabsRef.current.find((tab) => tab.id === target.id);
    if (!dragged || !targetTab || (dragged.pinned === true) !== (targetTab.pinned === true)) return;
    const current = dragOrderRef.current;
    if (!current) return;
    const next = current.filter((id) => id !== dragId);
    const targetIndex = next.indexOf(target.id);
    if (targetIndex < 0) return;
    next.splice(target.after ? targetIndex + 1 : targetIndex, 0, dragId);
    if (next.join("\u0000") === current.join("\u0000")) return;
    dragOrderRef.current = next;
    setDragOrder(next);
  }, []);

  /** 指针停在可视边缘时连续滚动。用布局坐标重算落点，滚动多少都不会被旧几何骗到。 */
  const tickDragScroll = (): void => {
    dragFrameRef.current = null;
    const p = pointerRef.current;
    const strip = stripRef.current;
    const speed = dragSpeedRef.current;
    if (!p?.started || !strip || speed === 0) return;
    const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
    const before = strip.scrollLeft;
    const after = Math.max(0, Math.min(max, before + speed));
    if (after !== before) {
      strip.scrollLeft = after;
      measureScroll();
      const target = findTarget(dragXRef.current, p.tabId);
      if (target) reorderTo(target, p.tabId);
    }
    if (dragSpeedRef.current !== 0) dragFrameRef.current = requestAnimationFrame(tickDragScroll);
  };

  const beginPointer = (tab: TabState, event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    if ((event.target as Element).closest("button")) return;
    if (pointerRef.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const stripRect = stripRef.current?.getBoundingClientRect();
    if (!stripRect) return;
    // 右界 = 最小化按钮左侧；左界 = 标签条左缘（展开工作区按钮右侧）。
    const minimize = document.querySelector('[data-window-control="minimize"]');
    const maxRight = Math.max(stripRect.left, (minimize?.getBoundingClientRect().left ?? window.innerWidth) - 4);
    pointerRef.current = {
      tabId: tab.id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grabOffset: event.clientX - rect.left,
      stripRect,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      maxRight,
      started: false,
    };
    setPointerTracking(true);
    try {
      // 捕获在标签条上，而不是会被重排移动的标签本身：
      // 标签 DOM 一旦 insertBefore，元素级 pointer capture 可能丢失，拖动就“断”了。
      stripRef.current?.setPointerCapture(event.pointerId);
    } catch {
      // 指针已失效时忽略；后续 pointerup 仍会走取消路径。
    }
  };

  const movePointer = (event: React.PointerEvent<HTMLDivElement>): void => {
    const p = pointerRef.current;
    if (!p) return;
    if (!p.started) {
      if (Math.hypot(event.clientX - p.startX, event.clientY - p.startY) < 4) return;
      p.started = true;
      clearCommitTimer();
      pendingOrderRef.current = null;
      for (const animation of motionAnimationsRef.current.values()) animation.cancel();
      motionAnimationsRef.current.clear();
      dragIdRef.current = p.tabId;
      dragOrderRef.current = orderedTabsRef.current.map((item) => item.id);
      setDragTabId(p.tabId);
      setDragOrder(dragOrderRef.current);
      setGhost({ left: p.left, top: p.top, width: p.width, height: p.height });
    }
    event.preventDefault();
    const stripRect = p.stripRect;
    const left = Math.min(
      Math.max(event.clientX - p.grabOffset, p.stripRect.left),
      Math.max(p.stripRect.left, p.maxRight - p.width),
    );
    // 直接改 DOM transform，不走 setState：每帧移动不再触发整棵标签树重渲染。
    if (ghostElRef.current) ghostElRef.current.style.transform = `translate3d(${left}px, 0, 0)`;
    else setGhost((prev) => (prev ? { ...prev, left } : prev));
    // 只要还在拖，就按横向位置继续让位；指针划到标签条上方/下方也不中断挤压效果。
    const target = findTarget(event.clientX, p.tabId);
    if (target) reorderTo(target, p.tabId);
    dragXRef.current = event.clientX;
    const viewport = p.stripRect;
    const strip = stripRef.current;
    let speed = 0;
    if (strip) {
      const fromLeft = event.clientX - viewport.left;
      const fromRight = viewport.right - event.clientX;
      const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
      if (fromLeft < TAB_EDGE_ZONE && strip.scrollLeft > 0) {
        speed = -Math.max(4, Math.ceil((1 - Math.max(0, fromLeft) / TAB_EDGE_ZONE) * TAB_EDGE_SPEED));
      } else if (fromRight < TAB_EDGE_ZONE && strip.scrollLeft < max - 1) {
        speed = Math.max(4, Math.ceil((1 - Math.max(0, fromRight) / TAB_EDGE_ZONE) * TAB_EDGE_SPEED));
      }
    }
    dragSpeedRef.current = speed;
    if (speed !== 0 && dragFrameRef.current === null) dragFrameRef.current = requestAnimationFrame(tickDragScroll);
    else if (speed === 0) stopAutoScroll();
  };

  const endPointer = (event: React.PointerEvent<HTMLDivElement>): void => {
    const p = pointerRef.current;
    if (!p || event.pointerId !== p.pointerId) return;
    pointerRef.current = null;
    setPointerTracking(false);
    stopAutoScroll();
    try {
      stripRef.current?.releasePointerCapture(event.pointerId);
    } catch {
      // 已释放时忽略。
    }
    if (p.started) commitDrag();
    else onSelectTab(p.tabId);
  };

  const closeWithMotion = (tab: TabState, button: HTMLElement | null): void => {
    const row = button?.closest<HTMLElement>(".tab-item") ?? tabElsRef.current.get(tab.id) ?? null;
    const rect = row?.getBoundingClientRect();
    if (rect && document.documentElement.dataset.animations !== "off") {
      const title = tab.sessionTitle || (tab.url || tab.pageKind ? tab.title : tr("browser.startNewTabTitle"));
      setCloseGhost({ tab, title, left: rect.left, top: rect.top, width: rect.width, height: rect.height });
      if (closeGhostTimerRef.current) clearTimeout(closeGhostTimerRef.current);
      closeGhostTimerRef.current = setTimeout(() => setCloseGhost(null), 170);
    }
    onCloseTab(tab.id);
  };

  const cancelPointer = React.useCallback((): void => {
    const p = pointerRef.current;
    pointerRef.current = null;
    setPointerTracking(false);
    if (p) {
      try {
        stripRef.current?.releasePointerCapture(p.pointerId);
      } catch {
        // 已释放时忽略。
      }
    }
    cancelDrag();
  }, [cancelDrag]);

  React.useEffect(() => {
    if (!dragTabId && !pointerTracking) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") cancelPointer();
    };
    const onBlur = (): void => cancelPointer();
    const onVisibility = (): void => {
      if (document.hidden) cancelPointer();
    };
    // 切到其他应用/最小化/指针捕获丢失时 pointerup 可能永远不来：主动复位。
    const onPointerEnd = (event: PointerEvent): void => {
      const p = pointerRef.current;
      if (!p || event.pointerId !== p.pointerId) return;
      const strip = stripRef.current;
      if (!strip || !(event.target instanceof Node) || !strip.contains(event.target)) cancelPointer();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointerup", onPointerEnd, true);
    window.addEventListener("pointercancel", onPointerEnd, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointerup", onPointerEnd, true);
      window.removeEventListener("pointercancel", onPointerEnd, true);
    };
  }, [cancelPointer, dragTabId, pointerTracking]);

  React.useEffect(() => {
    if (dragTabId && !tabs.some((tab) => tab.id === dragTabId)) cancelPointer();
  }, [cancelPointer, dragTabId, tabs]);

  /** 激活页切换或新标签插入后把它完整滚进视野；宽度固定，不会留下被裁半张的标签。 */
  React.useLayoutEffect(() => {
    if (!activeTabId || dragIdRef.current) return;
    const strip = stripRef.current;
    const el = tabElsRef.current.get(activeTabId);
    if (!strip || !el) return;
    const margin = 6;
    const visibleStart = strip.scrollLeft;
    const visibleEnd = visibleStart + strip.clientWidth;
    let target = visibleStart;
    if (el.offsetLeft < visibleStart + margin) target = el.offsetLeft - margin;
    else if (el.offsetLeft + el.offsetWidth > visibleEnd - margin) target = el.offsetLeft + el.offsetWidth - strip.clientWidth + margin;
    const max = Math.max(0, strip.scrollWidth - strip.clientWidth);
    const clamped = Math.max(0, Math.min(max, target));
    if (Math.abs(clamped - strip.scrollLeft) >= 1) {
      strip.scrollLeft = clamped;
      measureScroll();
    }
  }, [activeTabId, measureScroll, scrollState.overflow]);

  // 垂直滚轮 / 横向触控板手势都驱动标签条；不依赖可见滚动条，也不把事件交给窗口滚动。
  React.useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey || event.altKey || strip.scrollWidth <= strip.clientWidth) return;
      const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? strip.clientWidth : 1;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (delta === 0) return;
      event.preventDefault();
      strip.scrollLeft += delta * unit;
      measureScroll();
    };
    strip.addEventListener("wheel", onWheel, { passive: false });
    return () => strip.removeEventListener("wheel", onWheel);
  }, [measureScroll]);

  React.useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    measureScroll();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measureScroll());
    observer?.observe(strip);
    window.addEventListener("resize", measureScroll);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measureScroll);
    };
  }, [measureScroll]);

  const scrollTabsByPage = (direction: -1 | 1): void => {
    const strip = stripRef.current;
    if (!strip) return;
    const distance = Math.max(120, Math.floor(strip.clientWidth * 0.72));
    const target = Math.max(0, Math.min(strip.scrollWidth - strip.clientWidth, strip.scrollLeft + direction * distance));
    if (typeof strip.scrollTo === "function") {
      strip.scrollTo({ left: target, behavior: tabMotionReduced() ? "auto" : "smooth" });
    } else {
      strip.scrollLeft = target;
      measureScroll();
    }
  };

  // 被右侧裁掉的关闭键改在视口边缘绘制；它不属于滚动内容，因此渐隐遮罩不会把它一起遮住。
  const edgeSide: "left" | "right" | null = !dragTabId && hoveredTabId
    ? scrollState.closeRightId === hoveredTabId
      ? "right"
      : scrollState.closeLeftId === hoveredTabId ? "left" : null
    : null;
  const edgeCloseTab = edgeSide ? orderedTabs.find((tab) => tab.id === hoveredTabId) ?? null : null;
  let edgeCloseTop = 6;
  if (edgeCloseTab) {
    const tabRect = tabElsRef.current.get(edgeCloseTab.id)?.getBoundingClientRect();
    const viewportRect = viewportRef.current?.getBoundingClientRect();
    if (tabRect && viewportRect) edgeCloseTop = Math.round(tabRect.top - viewportRect.top + (tabRect.height - 18) / 2);
  }
  const leaveEdgeClose = (event: React.MouseEvent<HTMLButtonElement>): void => {
    const next = event.relatedTarget as Element | null;
    if (next?.closest?.(".tab-item")?.getAttribute("data-tab-id") === edgeCloseTab?.id) return;
    setHoveredTabId((current) => (current === edgeCloseTab?.id ? null : current));
  };

  return (
    // strip 是独立横向滚动视口；新建键留在视口外始终可点。右键菜单由独立浮层窗口渲染。
    <div style={styles.wrap}>
      {scrollState.overflow ? (
        <button
          type="button"
          className="icon-btn tab-scroll-button"
          aria-label={tr("browser.scrollTabsLeft")}
          title={tr("browser.scrollTabsLeft")}
          data-tab-scroll="left"
          disabled={!scrollState.canLeft || dragTabId !== null}
          style={styles.tabScroll}
          onClick={() => scrollTabsByPage(-1)}
        >
          <Icon name="chevron-down" size={12} style={{ transform: "rotate(90deg)" }} />
        </button>
      ) : null}
      <div ref={viewportRef} style={styles.viewport} className="tab-viewport">
      <div
        ref={stripRef}
        style={styles.strip}
        className={`tab-strip${scrollState.partialLeftId ? " has-partial-left" : ""}${scrollState.partialRightId ? " has-partial-right" : ""}`}
        role="tablist"
        aria-label={tr("browser.tabsAria")}
        onScroll={measureScroll}
        onPointerMove={movePointer}
        onPointerUp={endPointer}
        onPointerCancel={cancelPointer}
        onLostPointerCapture={(event) => {
          if (pointerRef.current?.pointerId === event.pointerId) cancelPointer();
        }}
      >
        {taskCount > 0 ? (
          <button
            type="button"
            style={styles.chip}
            className={`task-workspace-chip${boundTabs.length > 0 ? " is-active" : ""}`}
            title={tr("browser.taskWorkspace")}
            aria-label={`${tr("browser.taskWorkspace")} · ${taskCount}`}
            aria-haspopup="menu"
            data-chrome-popover-trigger=""
            data-workspace-chip="1"
            onClick={onToggleWorkspace}
          >
            <Icon name="layers-linked" size={12} style={styles.chipIcon} />
            <span style={styles.chipLabel}>{tr("browser.taskWorkspace")}</span>
            <span style={styles.chipCount}>{taskCount}</span>
            <Icon name="chevron-down" size={10} style={{ flex: "none" }} />
          </button>
        ) : null}
        {orderedTabs.map((tab) => {
          const tabTitle = tab.sessionTitle || (tab.url || tab.pageKind ? tab.title : tr("browser.startNewTabTitle"));
          return (
          <div
            key={tab.id}
            data-tab-id={tab.id}
            role="tab"
            aria-selected={tab.active}
            tabIndex={0}
            className={`tab-item${tab.active ? " is-active" : ""}`}
            ref={(el) => {
              if (el) tabElsRef.current.set(tab.id, el);
              else tabElsRef.current.delete(tab.id);
            }}
            style={{
              ...styles.tab,
              ...(dragTabId === tab.id ? { opacity: 0 } : null),
            }}
            title={tab.url || tab.title}
            onPointerDown={(event) => beginPointer(tab, event)}
            onContextMenu={(event) => openMenu(event, tab.id)}
            onMouseEnter={() => setHoveredTabId(tab.id)}
            onMouseLeave={(event) => {
              const next = event.relatedTarget as Element | null;
              if (next?.closest?.("[data-tab-edge-close]")?.getAttribute("data-tab-edge-close") === tab.id) return;
              setHoveredTabId((current) => (current === tab.id ? null : current));
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onSelectTab(tab.id);
              }
              if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                event.preventDefault();
                const rect = event.currentTarget.getBoundingClientRect();
                onOpenTabMenu(tab.id, {
                  x: Math.round(rect.left),
                  y: Math.round(rect.top),
                  width: 300,
                  height: Math.max(1, Math.round(rect.height)),
                });
              }
            }}
          >
            {tab.pinned ? <Icon name="pin" size={11} style={styles.tabPinned} /> : null}
            {tab.url ? (
              tab.favicon ? (
                <img src={tab.favicon} alt="" width={14} height={14} style={styles.tabFavicon} />
              ) : (
                <span style={styles.tabLetter}>{(tab.title || tab.url).trim().charAt(0).toUpperCase() || "·"}</span>
              )
            ) : (
              <Icon name="globe" size={12} style={styles.tabFaviconFallback} />
            )}
            <HoverMarquee
              text={tabTitle}
              title={tabTitle}
              className="tab-title ls-marquee"
              triggerSelector=".tab-item"
              style={styles.tabTitle}
            />
            {tab.audible || tab.muted ? (
              <button
                type="button"
                className="icon-btn tab-audio"
                title={tab.muted ? tr("browser.tabAudioUnmute") : tr("browser.tabAudioMute")}
                aria-label={tab.muted ? tr("browser.tabAudioUnmute") : tr("browser.tabAudioMute")}
                aria-pressed={tab.muted === true}
                style={styles.tabAudio}
                data-tab-audio={tab.muted ? "muted" : "audible"}
                onClick={(event) => {
                  event.stopPropagation();
                  onTabAction(tab.muted ? "unmute" : "mute", tab.id);
                }}
              >
                <Icon name={tab.muted ? "volume-x" : "volume-2"} size={18} />
              </button>
            ) : null}
            <button
              type="button"
              className="icon-btn tab-close"
              title={tr("browser.closeTab")}
              aria-label={tr("browser.closeTab")}
              style={styles.tabClose}
              onClick={(event) => {
                event.stopPropagation();
                closeWithMotion(tab, event.currentTarget);
              }}
            >
              <Icon name="close" size={10} />
            </button>
          </div>
          );
        })}
      </div>
      {edgeCloseTab && edgeSide ? (
        <button
          type="button"
          className="icon-btn tab-close tab-edge-close"
          title={tr("browser.closeTab")}
          aria-label={tr("browser.closeTab")}
          data-tab-edge-close={edgeCloseTab.id}
          data-tab-edge-side={edgeSide}
          style={{
            ...styles.tabClose,
            ...styles.edgeClose,
            ...(edgeSide === "right" ? { right: 6 } : { left: 6 }),
            top: edgeCloseTop,
          }}
          onMouseEnter={() => setHoveredTabId(edgeCloseTab.id)}
          onMouseLeave={leaveEdgeClose}
          onClick={(event) => {
            event.stopPropagation();
            closeWithMotion(edgeCloseTab, event.currentTarget);
          }}
        >
          <Icon name="close" size={10} />
        </button>
      ) : null}
      </div>
      {scrollState.overflow ? (
        <button
          type="button"
          className="icon-btn tab-scroll-button"
          aria-label={tr("browser.scrollTabsRight")}
          title={tr("browser.scrollTabsRight")}
          data-tab-scroll="right"
          disabled={!scrollState.canRight || dragTabId !== null}
          style={styles.tabScroll}
          onClick={() => scrollTabsByPage(1)}
        >
          <Icon name="chevron-down" size={12} style={{ transform: "rotate(-90deg)" }} />
        </button>
      ) : null}
        <button
          type="button"
          className="icon-btn tab-add-button"
          title={tr("browser.newTab")}
          aria-label={tr("browser.newTab")}
          data-tab-add="1"
          style={{
            ...styles.tabAdd,
            opacity: dragTabId ? 0 : 1,
            pointerEvents: dragTabId ? "none" : "auto",
            transition: "opacity 120ms ease",
          }}
          onClick={onNewTab}
        >
          <Icon name="plus" size={13} />
        </button>
        {closeGhost ? createPortal(
          <div
            className="tab-close-ghost"
            aria-hidden="true"
            style={{
              ...styles.tab,
              ...styles.ghost,
              left: 0,
              top: closeGhost.top,
              width: closeGhost.width,
              height: closeGhost.height,
              transform: `translate3d(${closeGhost.left}px, 0, 0)`,
              pointerEvents: "none",
              zIndex: 9998,
            }}
          >
            {closeGhost.tab.favicon ? (
              <img src={closeGhost.tab.favicon} alt="" width={14} height={14} style={styles.tabFavicon} />
            ) : (
              <Icon name="globe" size={12} style={styles.tabFaviconFallback} />
            )}
            <span style={styles.tabTitle}>{closeGhost.title}</span>
          </div>,
          document.body,
        ) : null}
        {draggedTab && ghost ? createPortal(
          <div
            ref={ghostElRef}
            className="tab-item is-active"
            aria-hidden="true"
            style={{
              ...styles.tab,
              ...styles.ghost,
              left: 0,
              top: ghost.top,
              width: ghost.width,
              height: ghost.height,
              transform: `translate3d(${ghost.left}px, 0, 0)`,
            }}
          >
            {draggedTab.pinned ? <Icon name="pin" size={11} style={styles.tabPinned} /> : null}
            {draggedTab.url ? (
              draggedTab.favicon ? (
                <img src={draggedTab.favicon} alt="" width={14} height={14} style={styles.tabFavicon} />
              ) : (
                <span style={styles.tabLetter}>{(draggedTab.title || draggedTab.url).trim().charAt(0).toUpperCase() || "·"}</span>
              )
            ) : (
              <Icon name="globe" size={12} style={styles.tabFaviconFallback} />
            )}
            <HoverMarquee
              text={draggedTab.sessionTitle || (draggedTab.url || draggedTab.pageKind ? draggedTab.title : tr("browser.startNewTabTitle"))}
              title={draggedTab.sessionTitle || draggedTab.title || draggedTab.url}
              className="tab-title ls-marquee"
              triggerSelector=".tab-item"
              style={styles.tabTitle}
            />
            <Icon name="close" size={10} style={{ ...styles.tabClose, opacity: 1 }} />
          </div>,
          document.body,
        ) : null}
    </div>
  );
}

export default React.memo(BrowserTabs);

const styles: Record<string, React.CSSProperties> = {
  wrap: { position: "relative", display: "flex", alignItems: "flex-end", minWidth: 0, maxWidth: "100%", height: "100%" },
  viewport: { position: "relative", display: "flex", alignItems: "flex-end", flex: "1 1 auto", minWidth: 0, height: "100%" },
  strip: {
    position: "relative",
    display: "flex",
    alignItems: "flex-end",
    gap: 2,
    height: "100%",
    minWidth: 0,
    flex: "1 1 auto",
    overflowX: "auto",
    overflowY: "hidden",
    scrollbarWidth: "none",
    msOverflowStyle: "none",
    overscrollBehaviorX: "contain",
    paddingLeft: 6,
    paddingRight: 6,
    touchAction: "pan-x",
    WebkitAppRegion: "no-drag",
  } as React.CSSProperties,
  chipWrap: { position: "relative", display: "inline-flex", alignItems: "center", flex: "none" },
  chip: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    height: 26,
    marginBottom: 2,
    padding: "0 9px",
    borderRadius: RADIUS.pill,
    // 无边框：交互反馈只用高亮（用户 m01968：反馈不要框，高亮就够了）。
    border: "none",
    background: "transparent",
    color: BRAND.linenMuted,
    fontSize: 12,
    cursor: "pointer",
    flex: "none",
    maxWidth: 220,
    userSelect: "none",
    transition: MOTION.hover,
  },
  chipIcon: { flex: "none", color: BRAND.ochreHover },
  chipLabel: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontWeight: 600 },
  chipCount: { flex: "none", color: BRAND.linenFaint, fontSize: 11 },
  tab: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    height: 30,
    width: TAB_WIDTH,
    minWidth: TAB_WIDTH,
    maxWidth: TAB_WIDTH,
    boxSizing: "border-box",
    padding: "0 6px 0 11px",
    borderRadius: "10px 10px 0 0",
    fontSize: 12,
    cursor: "pointer",
    flex: `0 0 ${TAB_WIDTH}px`,
    minHeight: 0,
    userSelect: "none",
    overflow: "hidden",
    transformOrigin: "center bottom",
  },
  /** 拖拽浮层：固定到视口，但 top 锁定在标题栏；形状与真实标签一致（上圆下方、无边框/阴影），和下方工具栏连成一片。 */
  ghost: {
    position: "fixed",
    zIndex: 9999,
    pointerEvents: "none",
    borderRadius: "10px 10px 0 0",
    boxSizing: "border-box",
    opacity: 1,
    cursor: "grabbing",
  },
  tabFavicon: { flex: "none", borderRadius: 3, objectFit: "contain" },
  tabLetter: { flex: "none", width: 16, height: 16, borderRadius: 3, display: "inline-flex", alignItems: "center", justifyContent: "center", background: "rgba(255,255,255,0.06)", color: BRAND.linenMuted, fontSize: 10, fontWeight: 700 },
  tabFaviconFallback: { flex: "none", color: BRAND.linenFaint },
  tabTitle: { minWidth: 0, flex: "1 1 auto", lineHeight: "20px" },
  tabPinned: { flex: "none", color: BRAND.linenFaint, transform: "rotate(45deg)" },
  tabAudio: { width: 20, height: 20, flex: "none", color: BRAND.linenMuted },
  tabClose: { width: 18, height: 18, flex: "none" },
  edgeClose: { position: "absolute", zIndex: 4, opacity: 1, pointerEvents: "auto" },
  tabAdd: { width: 26, height: 26, flex: "none", marginBottom: 2, marginLeft: 2 },
  tabScroll: { width: 20, height: 26, flex: "none", marginBottom: 2, borderRadius: 6, color: BRAND.linenMuted },
};
