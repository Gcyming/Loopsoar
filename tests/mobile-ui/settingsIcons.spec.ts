/**
 * 设置分区的图标不能撞脸。
 *
 * 真机反馈：权限/规则、技能/关于 图标一样，用户以为是同一页。
 * 这条守卫从 SETTINGS_SECTIONS 里读图标名，重复就失败——比人肉看截图可靠。
 */
import { describe, expect, it } from "vitest";
import { SETTINGS_SECTIONS } from "../../packages/mobile-ui/src/state/settingsSections.ts";
import { ICON_PATHS } from "../../packages/mobile-ui/src/icons/paths.ts";

describe("设置分区图标", () => {
  it("每个分区一个图标，没有重复", () => {
    const names = SETTINGS_SECTIONS.map((row) => row.icon as string);
    const seen = new Map<string, string[]>();
    for (const [index, name] of names.entries()) {
      const id = SETTINGS_SECTIONS[index]?.id ?? "?";
      seen.set(name, [...(seen.get(name) ?? []), id]);
    }
    const dupes = [...seen.entries()].filter(([, ids]) => ids.length > 1).map(([name, ids]) => name + " ← " + ids.join(","));
    expect(dupes, "这些分区共用了同一个图标：" + dupes.join(" | ")).toEqual([]);
  });

  it("引用的图标都真实存在于图标表", () => {
    const missing = SETTINGS_SECTIONS.map((row) => row.icon as string).filter((name) => !(name in ICON_PATHS));
    expect(missing, "图标表里没有这些名字：" + missing.join(", ")).toEqual([]);
  });
});
