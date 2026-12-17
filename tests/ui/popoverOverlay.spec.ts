/**
 * 浮层压住网页的判定：三个必须成立的事实。
 *
 * 这组断言对应线上故障「展开的模型列表被网页盖住」：
 *   · 定位前的测量态（visibility:hidden / -9999 坐标）绝不能被判成「不相交 → 不用让位」；
 *   · 真有重叠必须让位（含部分重叠）；
 *   · 仅共边不算重叠（否则贴着网页边缘的菜单会让页面白闪一下）。
 */
import { describe, expect, it } from "vitest";
import { detectPopoverOverPage } from "../../packages/ui/src/useBrowserPopoverOverlay.ts";

interface FakeRect { left: number; top: number; width: number; height: number }

function rectOf(r: FakeRect): DOMRect {
  return {
    left: r.left,
    top: r.top,
    width: r.width,
    height: r.height,
    right: r.left + r.width,
    bottom: r.top + r.height,
    x: r.left,
    y: r.top,
    toJSON: () => ({}),
  } as DOMRect;
}

/** 假元素：只实现判定用到的 getBoundingClientRect/getComputedStyle 面。 */
function fakeElement(rect: FakeRect, style: { visibility?: string; display?: string; opacity?: string } = {}): HTMLElement {
  const el = {
    getBoundingClientRect: () => rectOf(rect),
  } as unknown as HTMLElement;
  Object.defineProperty(el, "__style", { value: style });
  return el;
}

describe("浮层压住网页的判定", () => {
  it("部分重叠算压住", () => {
    const page = fakeElement({ left: 0, top: 0, width: 800, height: 600 });
    const menu = fakeElement({ left: 700, top: 300, width: 200, height: 200 });
    expect(detectPopoverOverPage(page, [menu], { getComputedStyle: () => ({ visibility: "visible", display: "block", opacity: "1" }) })).toBe(true);
  });

  it("完全不重叠 / 仅共边都不算压住", () => {
    const page = fakeElement({ left: 0, top: 0, width: 800, height: 600 });
    const beside = fakeElement({ left: 900, top: 10, width: 200, height: 200 });
    const touching = fakeElement({ left: 800, top: 10, width: 100, height: 100 });
    const style = { getComputedStyle: () => ({ visibility: "visible", display: "block", opacity: "1" }) };
    expect(detectPopoverOverPage(page, [beside, touching], style)).toBe(false);
  });

  it("定位前的测量态（visibility:hidden）不算压住 —— 这正是旧实现漏判的根因", () => {
    const page = fakeElement({ left: 0, top: 0, width: 800, height: 600 });
    const hidden = fakeElement({ left: 100, top: 100, width: 300, height: 300 });
    expect(
      detectPopoverOverPage(page, [hidden], { getComputedStyle: () => ({ visibility: "hidden", display: "block", opacity: "1" }) }),
    ).toBe(false);
  });

  it("停在屏幕外的矩形（-9999）不算压住", () => {
    const page = fakeElement({ left: 0, top: 0, width: 800, height: 600 });
    const offscreen = fakeElement({ left: -9999, top: -9999, width: 300, height: 300 });
    expect(
      detectPopoverOverPage(page, [offscreen], { getComputedStyle: () => ({ visibility: "visible", display: "block", opacity: "1" }) }),
    ).toBe(false);
  });
});
