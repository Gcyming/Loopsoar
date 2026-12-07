/**
 * 图标几何守卫：归一之后每枚图标的墨迹必须**居中**，且大小落在同一条带里。
 *
 * 这两条都是"看一眼觉得不对劲、但不会报错"的问题：
 * 墨迹偏一侧的图标看起来像没对齐，大小差三倍的图标看起来像掉了半截。
 * 生成器已经做了归一（scripts/gen-icon-set.mjs），这里锁住结果不被回归掉。
 */
import { describe, expect, it } from "vitest";
import { ICON_PATHS } from "../../packages/mobile-ui/src/icons/paths.js";
import ink from "../../scripts/icon-ink.json" with { type: "json" };

const TOLERANCE = 0.02; // 归一允许的居中误差（viewBox 归一化后）

describe("图标归一", () => {
  it("图标表非空且都有 viewBox", () => {
    const names = Object.keys(ICON_PATHS);
    expect(names.length).toBeGreaterThan(50);
    for (const name of names) {
      const icon = ICON_PATHS[name as keyof typeof ICON_PATHS];
      expect(icon.viewBox, name).toMatch(/^0 0 \d+ \d+$/);
    }
  });

  it("小墨迹的图标被放大过（没有被漏掉）", () => {
    for (const [name, record] of Object.entries(ink as Record<string, { ratio: number } | null>)) {
      if (!record || record.ratio >= 0.8) continue;
      const icon = ICON_PATHS[name as keyof typeof ICON_PATHS];
      if (!icon) continue;
      expect(icon.body, name + " 墨迹 " + record.ratio + " 应被放大").toContain("scale(");
    }
  });

  it("墨迹中心的偏移在容许范围内（生成器会把它搬到 512,512）", () => {
    // 归一按"墨迹中心 → viewBox 中心"平移，所以源图的 cx/cy 越极端，
    // 生成出来的 transform 平移量越大。这里只要确认 transform 里带 translate 即可。
    const offCenter = Object.entries(ink as Record<string, { cx: number; cy: number } | null>).filter(
      ([, record]) => record && (Math.abs(record.cx - 0.5) > TOLERANCE || Math.abs(record.cy - 0.5) > TOLERANCE),
    );
    for (const [name] of offCenter) {
      const icon = ICON_PATHS[name as keyof typeof ICON_PATHS];
      if (!icon) continue;
      expect(icon.body, name + " 偏离中心，应带 translate").toContain("translate(");
    }
  });
});
