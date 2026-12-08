import { describe, expect, it } from "vitest";
import fs from "node:fs";

const source = fs.readFileSync("packages/mobile-ui/src/pages/ChatPage.tsx", "utf8");

describe("软固定自动滚动", () => {
  it("跟随的触发条件包含正文长度（不只是消息条数）", () => {
    expect(source).toContain("lastTextLength");
    expect(source).toMatch(/\[lastTextLength, messages\.length/);
  });

  it("程序滚动不解除固定：解绑需要用户在 700ms 内动过", () => {
    expect(source).toContain("userScrollAt");
    expect(source).toMatch(/Date\.now\(\) - userScrollAt\.current < 700/);
  });

  it("有用户意图的三种来源（触摸 / 滚轮 / 按下）", () => {
    expect(source).toContain("onTouchMove={markUserScroll}");
    expect(source).toContain("onWheel={markUserScroll}");
    expect(source).toContain("onPointerDown={markUserScroll}");
  });

  it("滚动用容器 scrollTo，而不是 scrollIntoView（后者会连带滚动外层容器）", () => {
    expect(source).toContain("el.scrollTo({ top: el.scrollHeight");
    const calls = source
      .split("\n")
      .filter((line) => line.includes("scrollIntoView(") && !line.trim().startsWith("*") && !line.trim().startsWith("//"));
    expect(calls).toEqual([]);
  });
});
