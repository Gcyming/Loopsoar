import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { LoopsoarAPI } from "./types.js";

/**
 * 浮层与原生网页视图的让位策略。
 *
 * Electron 的 WebContentsView 位于渲染层 DOM 之上，菜单压到网页时只能隐藏视图；
 * 但「任意菜单打开就隐藏」会让整个网页变空白。这里只在菜单矩形真的与网页列相交时
 * 才隐藏，并在隐藏前抓一张静态底图，让网页内容在菜单打开期间仍然可见。
 *
 * 定位完成前菜单会先处于 visibility:hidden / 屏幕外；因此不能用一次性的同步测量。
 * 这里用 MutationObserver + ResizeObserver + 窗口几何事件触发的 rAF 合并判定：
 * 菜单下一帧定位、内容伸缩或窗口变化时都会及时重判，静止时则完全不做工作。
 *
 * 这是 UI 层唯一的隐藏判定入口：新增菜单仍通过 usePopover 注册，不需要再改 App。
 */
export interface BrowserPopoverOverlayState {
  pageColumnRef: RefObject<HTMLDivElement | null>;
  popoverOverPage: boolean;
  browserPreview: string | null;
}

export interface BrowserPopoverOverlayOptions {
  api: LoopsoarAPI | null;
  anyPopoverOpen: boolean;
  /** 设置/权限等整页 DOM 已经遮住网页时为 true：此时不需要再抓底图。 */
  baseOverlay: boolean;
  /** 原生网页当前是否真的可见；搜索主页/加载中/错误页时原生视图是隐藏的。 */
  nativePageVisible: boolean;
}

export interface NativePageVisibilityInput {
  miniWindow: boolean;
  currentUrl: string;
  loadFailure: unknown;
  vibeModeActive: boolean;
}

/** 底图抓取兜底：抓图卡住也不能让菜单一直被网页盖住，到点直接让位（只是没有底图）。 */
const CAPTURE_TIMEOUT_MS = 160;

/**
 * 与 BrowserHost.applyLayout 的原生视图 visible 条件保持同源：
 * 空 URL（搜索主页/新标签页）、加载失败、Vibe 会话不显示原生网页；
 * **加载中仍显示**——导航期间原生视图继续画旧页面，绝不让 DOM 加载页盖住网页。
 * 浮层底图只能在这些条件之外抓，否则会把上一个网页的旧画面冻结到主页上。
 */
export function isNativePageVisible(input: NativePageVisibilityInput): boolean {
  return Boolean(!input.miniWindow && input.currentUrl && !input.loadFailure && !input.vibeModeActive);
}

interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 两个矩形是否有真实重叠面积（仅共边不算）。 */
function overlaps(a: RectLike, b: RectLike): boolean {
  const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return width > 0 && height > 0;
}

/** 判定依赖（注入以便单测：真实路径用 window，测试传假实现）。 */
export interface OverlayDetectEnv {
  getComputedStyle(el: HTMLElement): { visibility?: string; display?: string; opacity?: string };
  viewport?: { width: number; height: number };
}

/**
 * 取「真正看得见」的浮层矩形：
 *   · 定位前的测量态（visibility:hidden / display:none / opacity:0）不算；
 *   · 0x0（还没渲染内容）不算；
 *   · 停在屏幕外的矩形（AnchoredPopover 未定位时是 -9999,-9999）不算 ——
 *     这一步正是旧实现漏判的直接原因。
 */
export function visiblePopoverRect(el: HTMLElement, env: OverlayDetectEnv): RectLike | null {
  const style = env.getComputedStyle(el);
  if (style.visibility === "hidden" || style.display === "none") return null;
  const opacity = Number.parseFloat(style.opacity || "1");
  if (Number.isFinite(opacity) && opacity <= 0.01) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  if (rect.right <= 0 || rect.bottom <= 0) return null;
  const viewport = env.viewport ?? { width: 0, height: 0 };
  if (viewport.width > 0 && rect.left >= viewport.width) return null;
  if (viewport.height > 0 && rect.top >= viewport.height) return null;
  return rect;
}

/**
 * 当前是否有任何可见浮层压在主内容（网页列）上。
 *
 * 抽成可注入的纯函数只为一件事：**这条判定必须能被测试钉住**。
 * 它出错的表现是「菜单被网页盖住」这种时有时无的视觉故障，靠人工回归几乎抓不到。
 */
export function detectPopoverOverPage(
  pageEl: HTMLElement | null,
  menuEls: readonly HTMLElement[],
  env: OverlayDetectEnv,
): boolean {
  if (!pageEl) return false;
  const page = pageEl.getBoundingClientRect();
  if (page.width <= 0 || page.height <= 0) return false;
  for (const menu of menuEls) {
    // html/body 若被误打 data-popover（浮层窗口标记泄漏），整页都会算成「浮层」——调用方已过滤。
    const rect = visiblePopoverRect(menu, env);
    if (!rect) continue;
    if (overlaps(rect, page)) return true;
  }
  return false;
}

/** 真实运行环境：window.getComputedStyle + 视口尺寸。 */
function browserEnv(): OverlayDetectEnv {
  return {
    getComputedStyle: (el) => window.getComputedStyle(el),
    viewport: { width: window.innerWidth || 0, height: window.innerHeight || 0 },
  };
}

export function useBrowserPopoverOverlay({
  api,
  anyPopoverOpen,
  baseOverlay,
  nativePageVisible,
}: BrowserPopoverOverlayOptions): BrowserPopoverOverlayState {
  const [popoverOverPage, setPopoverOverPage] = useState(false);
  const [browserPreview, setBrowserPreview] = useState<string | null>(null);
  const pageColumnRef = useRef<HTMLDivElement | null>(null);
  /** 已生效的让位状态（比 state 更早更新，避免同一帧重复触发/重复抓图）。 */
  const overRef = useRef(false);

  useEffect(() => {
    if (!api) return;
    // 只有「菜单打开 + 没有整页遮罩 + 原生网页在场」时才需要判定。
    if (!anyPopoverOpen || baseOverlay || !nativePageVisible) {
      overRef.current = false;
      setPopoverOverPage(false);
      setBrowserPreview(null);
      return;
    }

    let disposed = false;
    let frame = 0;
    let capturePending = false;
    let captured: string | null = null;

    const release = (): void => {
      overRef.current = false;
      captured = null;
      setPopoverOverPage(false);
      setBrowserPreview(null);
    };

    /**
     * 先抓底图再让位：视图一旦隐藏，capturePage 只能得到空白。
     * 抓不到或超时也要让位（只是没有底图）—— 菜单被网页盖住是更严重的问题。
     */
    const applyOver = (): void => {
      if (disposed || overRef.current) return;
      overRef.current = true;
      if (captured) {
        setBrowserPreview(captured);
        setPopoverOverPage(true);
        return;
      }
      let settled = false;
      const finish = (image: string | null): void => {
        if (settled) return;
        settled = true;
        capturePending = false;
        if (disposed || !overRef.current) return;
        if (image) captured = image;
        setBrowserPreview(image);
        setPopoverOverPage(true);
      };
      if (capturePending) return;
      capturePending = true;
      const timer = window.setTimeout(() => finish(captured), CAPTURE_TIMEOUT_MS);
      void api.browser
        .screenshot({})
        .then((shot) => {
          window.clearTimeout(timer);
          finish(shot?.ok && shot.data ? `data:image/png;base64,${shot.data}` : null);
        })
        .catch(() => {
          window.clearTimeout(timer);
          finish(null);
        });
    };

    const tick = (): void => {
      frame = 0;
      if (disposed) return;
      const menus = Array.from(document.querySelectorAll<HTMLElement>("[data-popover]")).filter(
        (node) => node !== document.documentElement && node !== document.body,
      );
      if (detectPopoverOverPage(pageColumnRef.current, menus, browserEnv())) applyOver();
      else if (overRef.current) release();
    };

    const schedule = (): void => {
      if (disposed || frame) return;
      frame = window.requestAnimationFrame(tick);
    };

    const resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    const observedMenus = new Set<HTMLElement>();
    const syncMenus = (): void => {
      const menus = new Set(
        Array.from(document.querySelectorAll<HTMLElement>("[data-popover]")).filter(
          (node) => node !== document.documentElement && node !== document.body,
        ),
      );
      for (const menu of observedMenus) {
        if (menus.has(menu)) continue;
        resizeObserver?.unobserve(menu);
        observedMenus.delete(menu);
      }
      for (const menu of menus) {
        if (observedMenus.has(menu)) continue;
        resizeObserver?.observe(menu);
        observedMenus.add(menu);
      }
    };

    const mutationObserver = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
      syncMenus();
      schedule();
    });
    mutationObserver?.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden"],
    });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    syncMenus();
    schedule();
    return () => {
      disposed = true;
      if (frame) window.cancelAnimationFrame(frame);
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
    };
  }, [api, anyPopoverOpen, baseOverlay, nativePageVisible]);

  return { pageColumnRef, popoverOverPage, browserPreview };
}
