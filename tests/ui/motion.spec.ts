import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { cubicBezier, MOTION_EASE, WINDOW_FLOAT_EASE } from "../../packages/ui/src/motion.ts";

describe("共享动效曲线", () => {
  it("端点固定，单调递增且落在 [0,1]", () => {
    let previous = -1;
    for (let i = 0; i <= 40; i += 1) {
      const value = cubicBezier(MOTION_EASE, i / 40);
      expect(value).toBeGreaterThanOrEqual(previous);
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
      previous = value;
    }
    expect(cubicBezier(MOTION_EASE, 0)).toBe(0);
    expect(cubicBezier(MOTION_EASE, 1)).toBe(1);
  });

  it("夹取越界进度，并且不同曲线在中段给出不同速度", () => {
    expect(cubicBezier(WINDOW_FLOAT_EASE, -1)).toBe(0);
    expect(cubicBezier(WINDOW_FLOAT_EASE, 2)).toBe(1);
    expect(cubicBezier(MOTION_EASE, 0.25)).not.toBeCloseTo(cubicBezier(WINDOW_FLOAT_EASE, 0.25), 2);
  });
});

describe("衔接动效性能守卫", () => {
  const read = (file: string): string => fs.readFileSync(file, "utf8");

  it("底部终端与原生网页边界使用同一条贝塞尔曲线", () => {
    const dock = read("packages/ui/src/useBottomDock.ts");
    expect(dock).toContain("cubicBezier(MOTION_EASE, t)");
    expect(dock).not.toContain("1 - Math.pow(1 - t, 3)");
    expect(dock).toContain("lastBottomRef.current = nextBottom");
    expect(dock).toContain("setBottomInset({ bottom: nextBottom })");
  });

  it("Agent 小窗内容淡出跟随窗口几何缓动，而不是线性时间", () => {
    const layout = read("packages/ui/src/useAgentWindowLayout.ts");
    expect(layout).toContain("cubicBezier(WINDOW_FLOAT_EASE, u)");
    expect(layout).toContain("fromW + (toW - fromW) * eased");
  });

  it("卷轴与记忆图谱离开视口后停止 Canvas 动画", () => {
    expect(read("packages/ui/src/TopicRail.tsx")).toContain("const onScreen = useOnScreen(hostRef)");
    expect(read("packages/ui/src/TopicRail.tsx")).toContain("if (!onScreen) return");
    const graph = read("packages/ui/src/MemoryGraphView.tsx");
    expect(graph).toContain("const onScreen = useOnScreen(hostRef)");
    expect(graph).toContain("if (!data || !onScreen) return");
  });

  it("普通锚定菜单按展开方向只做位移与透明度过渡，不再缩放文字", () => {
    const css = read("packages/ui/index.html");
    expect(css).toContain("@keyframes anchored-popover-down");
    expect(css).toContain("@keyframes anchored-popover-up");
    expect(css).toContain("transform: translate3d(0, -5px, 0)");
    expect(css).toContain("transform: translate3d(0, 5px, 0)");
    expect(css).not.toContain("translateY(10px) scale(0.985)");
  });

  it("页面、设置和浮层入口沿用同一条共享缓动曲线", () => {
    const css = read("packages/ui/index.html");
    expect(css).toContain(".panel-card { animation: panelIn 180ms var(--ls-ease); }");
    expect(css).toContain(".settings-panel { animation: panelIn 220ms var(--ls-ease); }");
    expect(css).toContain("animation: popIn 140ms var(--ls-ease) both");
    expect(css).toContain("animation: vibePageIn 240ms var(--ls-ease) both");
    expect(css).not.toContain("panelIn 180ms cubic-bezier(0.2, 0.9, 0.2, 1)");
    expect(css).not.toContain("popIn 140ms ease both");

    expect(read("packages/ui/src/settingsUi.tsx")).toContain("fadeOnly 140ms ${MOTION.ease} both");
    expect(read("packages/ui/src/ChromePage.tsx")).toContain("fadeUp 160ms ${MOTION.ease} both");
    expect(read("packages/ui/src/startPageStyles.ts")).toContain("vibePageIn 260ms ${MOTION.ease} both");
  });
});
