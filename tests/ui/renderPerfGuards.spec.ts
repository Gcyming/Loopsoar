/**
 * 性能守卫：交互热点上不许再出现「每次事件都重活」的写法。
 *
 * 这些断言来自真实卡顿：拖侧栏 / 滚动 / 切 Vibecoding 时，主线程被
 * 「每个 mousemove 一次 setState」「每个 scroll 一次逐节点 getBoundingClientRect」
 * 「每帧一次 canvas shadowBlur」拖垮。守卫在这里，是为了让下次改动没法悄悄退回去。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("交互性能守卫", () => {
  it("侧栏拖拽期间不 setState、不逐帧改页面宽度（只移动合成层 guide）", () => {
    const text = read("packages/ui/src/useSidebarLayout.ts");
    const start = text.indexOf("const onMove = (e: MouseEvent)");
    const end = text.indexOf("const onUp = (e: MouseEvent)");
    expect(start).toBeGreaterThan(-1);
    const onMove = text.slice(start, end);
    // 拖拽中常见的写法是 setSidebarWidth(next) —— 一次移动重渲染整棵 App，直接卡死。
    expect(onMove).not.toContain("setSidebarWidth(");
    expect(onMove).not.toContain("setVibeSidebarWidth(");
    expect(onMove).not.toContain("browser.setSidebarWidth");
    expect(onMove).toContain("translate3d");
    expect(onMove).toContain("requestAnimationFrame");
  });

  it("卷轴不在每个 scroll 事件里逐节点测量（按内容高度缓存锚点）", () => {
    const text = read("packages/ui/src/TopicRail.tsx");
    expect(text).toContain("syncPoints");
    const onScroll = text.slice(text.indexOf("const onScroll"), text.indexOf("const onRepaint"));
    expect(onScroll).not.toContain("collect()");
  });

  it("卷轴不再用 canvas shadowBlur 画光晕（每帧一次模糊 = 最大开销）", () => {
    const text = read("packages/ui/src/TopicRail.tsx");
    const body = text.slice(text.indexOf("const paint = "));
    expect(body).not.toContain("shadowBlur = 6");
    expect(body).not.toContain("shadowBlur = 8");
  });

  it("切 Vibecoding 不卸载对话子树（否则切回要整段重新挂载 + 重解析 Markdown）", () => {
    const text = read("packages/ui/src/AgentSidebar.tsx");
    expect(text).toContain("display: vibeMode ? \"none\" : \"flex\"");
  });
});
