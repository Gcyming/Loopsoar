/**
 * 模型菜单的高度上限（点击位置与视觉位置必须一致）。
 *
 * 现场：菜单高到超出视口，搜索框的可点区域与它看到的位置错位 ——
 * 根因是整块浮层一边被视口裁掉、一边还在滚动。
 * 现在把上限放在列表这一层：顶部搜索+档位钉住，列表在自己的盒子里滚。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("模型菜单高度", () => {
  it("列表区有独立滚动与高度上限", () => {
    const menu = read("packages/ui/src/ModelMenu.tsx");
    expect(menu).toContain("model-menu-scroll");
    expect(menu).toContain("min(48vh, 380px)");
    expect(menu).toContain("overscrollBehavior");
  });

  it("Vibecoding 的菜单同样受限（两个入口观感一致）", () => {
    const vibe = read("packages/ui/src/VibeControls.tsx");
    // VibeControls 已迁到共用的 AttachedMenu（AnchoredPopover 承载）：
    // 高度上限与滚动由统一浮层负责（maxHeight 视口夹取 + overflowY:auto），
    // 不再在组件里内联 min(48vh, 380px)。
    expect(vibe).toContain("AttachedMenu");
    expect(vibe).not.toContain("min(48vh, 380px)");
    const popover = read("packages/ui/src/AnchoredPopover.tsx");
    expect(popover).toContain("maxHeight: position.maxHeight");
    expect(popover).toContain('overflowY: "auto"');
  });
});
