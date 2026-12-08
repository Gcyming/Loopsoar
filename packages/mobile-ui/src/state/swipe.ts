/**
 * 左右滑手势的判定（纯函数部分）。
 *
 * 手势这件事上一版错在两个地方，都是"范围"问题而不是阈值问题：
 *   ① 判据只有位移：在记忆页拖 SVG 图（横向拖动）被当成"左滑切浏览器"；
 *   ② 触发面是 document：任何地方按下再松开都可能命中，而真正该工作的聊天区/网页区
 *      反而因为内容可滚动、指针被容器吃掉，只有从顶部拖才生效。
 *
 * 现在把两件事分开：
 *   · **能不能在这块区域起手** → hasSwipeSurface()：只有显式标记 data-swipe-ok 的容器才允许，
 *     且一旦祖先里有 data-no-swipe（画布/终端/输入框/抽屉/浮层）立即否决；
 *   · **这一次拖动算不算滑**  → judgeSwipe()：需要位移、方向、时长、单调性全部通过。
 *     单调性是关键：先竖后横的"斜拖"（用户其实在滚列表）不会被判成切页。
 */
export type SwipeDirection = "left" | "right" | "none";

/** 最小横向位移：小于它是点击时的手指抖动。 */
export const SWIPE_MIN_DISTANCE = 72;
/** 纵横比：横向位移至少是纵向的 2.2 倍，才认为用户意图是"横向切页"。 */
export const SWIPE_SLOPE_RATIO = 2.2;
/** 起手后这么久还没结束，就不算滑（用户大概率在长按/慢慢拖）。 */
export const SWIPE_MAX_DURATION_MS = 700;
/** 低于这个时长视为点击抖动。 */
export const SWIPE_MIN_DURATION_MS = 40;

export interface SwipeTrace {
  dx: number;
  dy: number;
  /** 起手到松手的毫秒数。 */
  durationMs: number;
  /** 过程中出现过的最大纵向偏移（用于识别"先竖后横"）。 */
  maxAbsDy: number;
}

export function swipeDirection(dx: number, dy: number): SwipeDirection {
  if (Math.abs(dx) < SWIPE_MIN_DISTANCE) return "none";
  if (Math.abs(dx) < Math.abs(dy) * SWIPE_SLOPE_RATIO) return "none";
  return dx < 0 ? "left" : "right";
}

/** 完整判定：方向 + 时长 + 单调性。 */
export function judgeSwipe(trace: SwipeTrace): SwipeDirection {
  if (trace.durationMs < SWIPE_MIN_DURATION_MS) return "none";
  if (trace.durationMs > SWIPE_MAX_DURATION_MS) return "none";
  const direction = swipeDirection(trace.dx, trace.dy);
  if (direction === "none") return "none";
  // 过程中纵向跑太远 → 用户是在滚内容，不是切页（斜拖最常见的形态）
  if (trace.maxAbsDy > Math.abs(trace.dx) * 0.8) return "none";
  return direction;
}

/**
 * 一次滑动应该做什么。
 *
 * 左滑去浏览器、右滑回 Agent；已经在 Agent 时右滑改为拉出会话列表
 * （与 PC 的"右滑拉出侧栏"一致，同一手势在两端语义连续）。
 */
export type SwipeAction = "to-browser" | "to-agent" | "open-drawer" | "none";

export function swipeAction(direction: SwipeDirection, engine: "agent" | "browser"): SwipeAction {
  if (direction === "none") return "none";
  if (direction === "left") return engine === "browser" ? "none" : "to-browser";
  return engine === "browser" ? "to-agent" : "open-drawer";
}

/**
 * 手势是否允许在这块区域起手。
 *
 * 规则（从内到外逐层看）：
 *   · 命中 data-no-swipe → 否决（画布、终端、输入框、抽屉、浮层都用它自查）；
 *   · 命中常见交互元素（input/textarea/select/a/按钮）→ 否决，否则点按钮会顺手切页；
 *   · 必须有一个祖先带 data-swipe-ok → 才允许。
 * 这样"没标记的地方"默认不触发，正是上一版最缺的默认值。
 */
export function hasSwipeSurface(start: Element | null): boolean {
  let node: Element | null = start;
  while (node) {
    if (node.hasAttribute("data-no-swipe")) return false;
    if (node.hasAttribute("data-swipe-ok")) return true;
    const tag = node.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "IFRAME" || tag === "CANVAS") return false;
    if (tag === "BUTTON" || tag === "A") return false;
    node = node.parentElement;
  }
  return false;
}
