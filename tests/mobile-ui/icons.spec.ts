/**
 * 图标守卫：名字必须存在、光学尺寸必须落在同一条带里。
 *
 * 这两条都是"静默失败"——名字错了图标是空的，尺寸没归一则地球比箭头大一圈，
 * 两种情况都不会报错，只能靠断言发现。
 */
import { describe, expect, it } from "vitest";
import { ICON_PATHS } from "../../packages/mobile-ui/src/icons/paths.js";

const INK = JSON.parse(
  await import("node:fs").then((fs) =>
    fs.readFileSync(new URL("../../scripts/icon-ink.json", import.meta.url), "utf8"),
  ),
) as Record<string, number>;

describe("图标表", () => {
  it("每个图标都有 viewBox 和内容", () => {
    for (const [name, icon] of Object.entries(ICON_PATHS)) {
      expect(icon.viewBox, name).toMatch(/^0 0 \d+ \d+$/);
      expect(icon.body.length, name).toBeGreaterThan(20);
    }
  });

  it("UI 直接引用的语义名都在表里", () => {
    // 抽查每一屏都会渲染的那几个：它们缺了会直接看到空白按钮
    for (const name of ["globe", "agent", "menu", "plus", "settings", "back", "send"] as const) {
      expect(ICON_PATHS[name], name).toBeDefined();
    }
  });

  it("光学尺寸已归一：墨迹小于 0.6 的图标必须被放大过", () => {
    for (const [name, ratio] of Object.entries(INK)) {
      if (ratio >= 0.6) continue;
      const icon = ICON_PATHS[name as keyof typeof ICON_PATHS];
      if (!icon) continue;
      expect(icon.body, `${name} 墨迹只有 ${ratio}，应被 opticalFixup 放大`).toContain("scale(");
    }
  });
});
