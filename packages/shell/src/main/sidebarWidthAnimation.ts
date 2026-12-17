/**
 * 侧栏宽度动画（主进程侧）：与渲染层 CSS 过渡同曲线、同时长（320ms cubic-bezier(0.2,0,0.2,1)）。
 *
 * 为什么放在主进程：此前由渲染层 rAF 逐帧 IPC 驱动，渲染层一旦因为侧栏宽度本身的布局
 * 掉帧，原生视图的边界就跟着掉帧，视觉上出现残影；主进程独立计时只接收一次 IPC，
 * 原生视图边界平滑跟随，也不再为每帧付一次 IPC 序列化成本。
 */
const DURATION_MS = 320;
const FRAME_MS = 16;

/** 与侧栏 DOM 的 cubic-bezier(0.2, 0, 0.2, 1) 同曲线。 */
export function easeSidebar(t: number): number {
  let x = t;
  for (let i = 0; i < 6; i++) {
    const cx = 3 * 0.2 * (1 - x) * (1 - x) * x + 3 * 0.2 * (1 - x) * x * x + x * x * x;
    const dx = 3 * 0.2 * (1 - x) * (1 - 2 * x) + 3 * 0.2 * (2 * x - 3 * x * x) + 3 * x * x;
    if (Math.abs(cx - t) < 1e-4 || Math.abs(dx) < 1e-6) break;
    x -= (cx - t) / dx;
    x = Math.max(0, Math.min(1, x));
  }
  return 3 * (1 - x) * x * x + x * x * x;
}

export class SidebarWidthAnimator {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly apply: (width: number) => void) {}

  set(from: number, target: number, animate: boolean): void {
    this.cancel();
    if (!animate || !Number.isFinite(from) || !Number.isFinite(target) || from === target) {
      this.apply(target);
      return;
    }
    const startedAt = Date.now();
    this.timer = setInterval(() => {
      const t = Math.min(1, (Date.now() - startedAt) / DURATION_MS);
      if (t >= 1) {
        this.cancel();
        this.apply(target);
        return;
      }
      this.apply(Math.round(from + (target - from) * easeSidebar(t)));
    }, FRAME_MS);
  }

  cancel(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
