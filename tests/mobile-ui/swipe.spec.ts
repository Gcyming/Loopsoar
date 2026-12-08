/**
 * 手势判定与触发范围。
 *
 * 实机反馈（m12117，paraphrase）：正常使用时只有从程序顶部拖才触发；
 * 在记忆页拖动查看却很容易触发，直接跳到浏览器/Agent。
 * 两个症状同一个根因：判定只看位移、触发面是 document。
 */
import { describe, expect, it } from "vitest";
import {
  judgeSwipe,
  hasSwipeSurface,
  swipeAction,
  swipeDirection,
  SWIPE_MIN_DISTANCE,
} from "../../packages/mobile-ui/src/state/swipe.ts";

/** 造一个最小 DOM 元素链（Node 环境没有真实 DOM）。 */
function fakeElement(attrs: Record<string, string>, tag = "DIV", parent: any = null): any {
  return {
    tagName: tag,
    parentElement: parent,
    hasAttribute: (name: string) => Object.prototype.hasOwnProperty.call(attrs, name),
  };
}

describe("方向判定", () => {
  it("位移不足不触发", () => {
    expect(swipeDirection(SWIPE_MIN_DISTANCE - 1, 0)).toBe("none");
  });

  it("纵向占优不触发（滚动列表）", () => {
    expect(swipeDirection(90, 120)).toBe("none");
  });

  it("明确横向才触发", () => {
    expect(swipeDirection(-120, 10)).toBe("left");
    expect(swipeDirection(120, 10)).toBe("right");
  });
});

describe("完整判定", () => {
  it("斜拖（先竖后横）不触发：纵向最大偏移超过横向一半", () => {
    expect(judgeSwipe({ dx: -140, dy: 20, maxAbsDy: 130, durationMs: 220 })).toBe("none");
  });

  it("正常横滑触发", () => {
    expect(judgeSwipe({ dx: -140, dy: 8, maxAbsDy: 20, durationMs: 220 })).toBe("left");
  });

  it("长按后拖动不触发（超过 700ms）", () => {
    expect(judgeSwipe({ dx: -140, dy: 8, maxAbsDy: 20, durationMs: 1200 })).toBe("none");
  });

  it("抖动（<40ms）不触发", () => {
    expect(judgeSwipe({ dx: -140, dy: 2, maxAbsDy: 6, durationMs: 20 })).toBe("none");
  });
});

describe("触发范围", () => {
  it("没有任何标记的地方默认不触发", () => {
    expect(hasSwipeSurface(fakeElement({}))).toBe(false);
  });

  it("带 data-swipe-ok 的容器可以起手", () => {
    const body = fakeElement({ "data-swipe-ok": "" });
    const inner = fakeElement({}, "SPAN", body);
    expect(hasSwipeSurface(inner)).toBe(true);
  });

  it("内部 data-no-swipe 优先否决（记忆图画布 / 终端）", () => {
    const body = fakeElement({ "data-swipe-ok": "" });
    const canvasWrap = fakeElement({ "data-no-swipe": "" }, "DIV", body);
    expect(hasSwipeSurface(canvasWrap)).toBe(false);
  });

  it("按钮/输入框上起手不算滑（否则点按钮会顺手切页）", () => {
    const body = fakeElement({ "data-swipe-ok": "" });
    expect(hasSwipeSurface(fakeElement({}, "BUTTON", body))).toBe(false);
    expect(hasSwipeSurface(fakeElement({}, "TEXTAREA", body))).toBe(false);
    expect(hasSwipeSurface(fakeElement({}, "CANVAS", body))).toBe(false);
  });
});

describe("动作映射", () => {
  it("Agent 左滑去浏览器，浏览器右滑回 Agent", () => {
    expect(swipeAction("left", "agent")).toBe("to-browser");
    expect(swipeAction("right", "browser")).toBe("to-agent");
  });

  it("已经在浏览器时左滑不再动作", () => {
    expect(swipeAction("left", "browser")).toBe("none");
  });

  it("Agent 右滑拉出会话列表", () => {
    expect(swipeAction("right", "agent")).toBe("open-drawer");
  });
});
