/**
 * 侧栏动效性能守卫：页面是活的 WebContentsView，不得为了掩盖 resize 卡顿把它截图冻结。
 *
 * 目标形态：
 *   · 拖拽只移动合成层 guide，不改 React 状态、不逐帧 setBounds；
 *   · 松手一次性提交最终宽度；
 *   · 收起/展开由 DOM 宽度过渡与主进程原生视图动画同曲线衔接，仍不截图冻结。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("侧栏动效不再冻结网页截图", () => {
  const hook = read("packages/ui/src/useSidebarLayout.ts");
  const app = read("packages/ui/src/App.tsx");
  const overlay = read("packages/ui/src/PageColumnFreeze.tsx");

  it("侧栏 hook 不再抓图、采样底色或登记原生视图让位", () => {
    expect(hook).not.toContain("peekPagePreview");
    expect(hook).not.toContain("samplePreviewBackdrop");
    expect(hook).not.toContain("freezePreview");
    expect(hook).not.toContain("sidebarPreview");
    expect(hook).not.toContain("setOverlayReason");
  });

  it("App 与页面叠加层不再渲染 sidebar-drag-preview 静态底图", () => {
    expect(app).not.toContain("sidebar-drag-preview");
    expect(app).not.toContain("sidebarPreview");
    expect(overlay).not.toContain("sidebarPreviewImageStyle");
    expect(overlay).not.toContain("sidebarPreview");
  });

  it("拖拽中的 mousemove 只更新 guide，不调用 IPC、不写 React 状态", () => {
    const start = hook.indexOf("const onMove = (e: MouseEvent)");
    const end = hook.indexOf("const onUp = (e: MouseEvent)", start);
    expect(start).toBeGreaterThan(-1);
    const onMove = hook.slice(start, end);
    expect(onMove).toContain("guide.style.transform");
    expect(onMove).toContain("translate3d");
    expect(onMove).not.toContain("setSidebarWidth(");
    expect(onMove).not.toContain("setVibeSidebarWidth(");
    expect(onMove).not.toContain("setSidebarDragging(");
    expect(onMove).not.toContain("setOverlayReason(");
    expect(onMove).not.toContain("browser.setSidebarWidth");
  });

  it("拖拽结束才一次性提交 DOM 与原生网页的最终宽度", () => {
    const start = hook.indexOf("const onUp = (e: MouseEvent)");
    const end = hook.indexOf("window.addEventListener(\"mouseup\"", start);
    expect(start).toBeGreaterThan(-1);
    const onUp = hook.slice(start, end);
    expect(onUp).toContain("setSidebarWidth(next)");
    expect(onUp).toContain("setSidebarWidth({ width: next, animate: false })");
    expect(onUp).not.toContain("freezePreview");
  });

  it("收起/展开恢复宽度过渡，并与主进程原生视图同拍", () => {
    expect(hook).toContain("LAYOUT.SIDEBAR_MOTION_MS + 20");
    expect(hook).toContain("setSidebarWidth({ width: target, animate: motion })");
    expect(hook).toContain("animationMode === \"full\"");
    expect(app).toContain("MOTION.sidebarDuration");
    expect(app).toContain("MOTION.sidebarDuration} ${MOTION.ease}");
    expect(read("packages/ui/src/AgentSidebar.tsx")).toContain(
      'contentVisibility: modeSwitching || !contentVisible ? "hidden" : "visible"',
    );
  });
});
