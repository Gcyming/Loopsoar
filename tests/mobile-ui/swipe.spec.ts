/**
 * 回归：真机上"在屏幕中心左右滑毫无动静"。
 *
 * 当时的实现把 pointerdown 挂在滑轨那一层，手指落在聊天流里事件到不了，
 * 于是怎么滑都没反应。判定逻辑本身也有坑：没有纵向比值约束时，
 * 竖向滚动会被误判成切页。这两条都锁在这里。
 */
import { describe, expect, it } from "vitest";
import { swipeAction, swipeDirection } from "../../packages/mobile-ui/src/state/swipe.js";

describe("滑动方向判定", () => {
  it("横向位移不足 56px 视为点击抖动", () => {
    expect(swipeDirection(-40, 4)).toBe("none");
    expect(swipeDirection(40, 4)).toBe("none");
  });

  it("竖向为主的拖动不算切页", () => {
    // 60px 横向、120px 纵向：这是滚动，不是滑动
    expect(swipeDirection(-60, 120)).toBe("none");
    expect(swipeDirection(60, -120)).toBe("none");
  });

  it("横向明显大于纵向才判定方向", () => {
    expect(swipeDirection(-120, 20)).toBe("left");
    expect(swipeDirection(120, 20)).toBe("right");
  });
});

describe("滑动动作", () => {
  it("左滑去浏览器", () => {
    expect(swipeAction("left", "agent")).toBe("to-browser");
  });

  it("已在浏览器再左滑不做任何事", () => {
    expect(swipeAction("left", "browser")).toBe("none");
  });

  it("浏览器里右滑回到 Agent", () => {
    expect(swipeAction("right", "browser")).toBe("to-agent");
  });

  it("Agent 里右滑拉出会话列表", () => {
    expect(swipeAction("right", "agent")).toBe("open-drawer");
  });

  it("没有方向时不动", () => {
    expect(swipeAction("none", "agent")).toBe("none");
  });
});
