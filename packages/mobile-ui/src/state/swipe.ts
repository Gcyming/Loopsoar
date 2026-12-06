/**
 * 左右滑手势的判定。
 *
 * 单独抽出来是因为它是纯函数：判定规则（阈值、纵横比）比触发方式更容易出错，
 * 而"在真机上滑了没反应"这类问题，单元测试比手动试快得多。
 *
 * 规则：
 *   · 横向位移至少 56px —— 小于它多半是点击时的手指抖动；
 *   · 横向位移必须大于纵向的 1.4 倍 —— 否则竖向滚动会被误判成切页。
 */
export type SwipeDirection = "left" | "right" | "none";

export const SWIPE_MIN_DISTANCE = 56;
export const SWIPE_SLOPE_RATIO = 1.4;

export function swipeDirection(dx: number, dy: number): SwipeDirection {
  if (Math.abs(dx) < SWIPE_MIN_DISTANCE) return "none";
  if (Math.abs(dx) < Math.abs(dy) * SWIPE_SLOPE_RATIO) return "none";
  return dx < 0 ? "left" : "right";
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
