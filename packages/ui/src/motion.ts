/** 共享的 cubic-bezier 求值器：JS 驱动的原生边界必须与 CSS transition 同曲线。 */
export type CubicBezier = readonly [number, number, number, number];

export const MOTION_EASE: CubicBezier = [0.2, 0, 0.2, 1];
export const WINDOW_FLOAT_EASE: CubicBezier = [0, 0, 0.2, 1];

export function cubicBezier(easing: CubicBezier, rawProgress: number): number {
  const t = Math.max(0, Math.min(1, rawProgress));
  if (t === 0 || t === 1) return t;
  const [x1, y1, x2, y2] = easing;
  let parameter = t;
  for (let i = 0; i < 8; i += 1) {
    const inv = 1 - parameter;
    const x = 3 * inv * inv * parameter * x1
      + 3 * inv * parameter * parameter * x2
      + parameter * parameter * parameter;
    const dx = 3 * inv * inv * x1
      + 6 * inv * parameter * (x2 - x1)
      + 3 * parameter * parameter * (1 - x2);
    if (Math.abs(x - t) < 1e-6 || Math.abs(dx) < 1e-6) break;
    parameter -= (x - t) / dx;
    parameter = Math.max(0, Math.min(1, parameter));
  }
  const inv = 1 - parameter;
  return 3 * inv * inv * parameter * y1
    + 3 * inv * parameter * parameter * y2
    + parameter * parameter * parameter;
}
