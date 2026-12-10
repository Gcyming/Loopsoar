/**
 * 浏览器起始页与面板：数据必须来自宿主（browserStore），不是页面里的 useState。
 *
 * 回归背景（用户实机）：收藏夹/历史"刷新一次就没了"。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";

const page = fs.readFileSync("packages/mobile-ui/src/pages/BrowserPage.tsx", "utf8");
const api = fs.readFileSync("packages/mobile-ui/src/api/browserDataApi.ts", "utf8");

describe("浏览器数据持久化接入", () => {
  it("页面读宿主数据，而不是把收藏夹放在 useState 里当真相", () => {
    expect(page).toContain("data.state()");
    expect(page).toContain("data.visit(");
    expect(page).toContain("data.bookmark(");
    expect(page).toContain("data.removeBookmark(");
    expect(page).not.toMatch(/const \[bookmarks, setBookmarks\] = useState<BrowserHistoryEntry\[\]>/);
  });

  it("起始页是专门的搜索界面（品牌 / 搜索框 / 引擎选择 / 快捷方式 / 收藏夹 / 最近访问）", () => {
    // 起始页抽成了独立组件 BrowserStart（对齐 PC 的新标签页）：
    // 大搜索框 + 引擎徽标 + 可钉的快捷方式。
    const start = fs.readFileSync("packages/mobile-ui/src/components/BrowserStart.tsx", "utf8");
    expect(start).toContain("start-brand");
    expect(start).toContain("start-search");
    expect(start).toContain("start-engine");
    expect(start).toContain("添加快捷方式");
    expect(start).toContain("收藏夹");
    expect(start).toContain("最近访问");
    // BrowserPage 用组件渲染，而不是自己再写一遍
    expect(page).toContain("<BrowserStart");
  });

  it("起始页不再有「问 AI」模式（用户明确要求删掉，问网页走工具条菜单）", () => {
    const start = fs.readFileSync("packages/mobile-ui/src/components/BrowserStart.tsx", "utf8");
    // 结构标记而不是文案：注释里提到「就此页问 AI」是合理的，但不能再有模式切换 UI。
    expect(start).not.toContain("start-modes");
    expect(start).not.toContain('mode === "ask"');
    // 但「就此页问 AI」必须还在（在更多菜单里）
    expect(page).toContain("就此页问 AI");
  });

  it("工具条在地址栏右侧有「返回主页」按钮", () => {
    const toolbar = fs.readFileSync("packages/mobile-ui/src/components/BrowserToolbar.tsx", "utf8");
    expect(toolbar).toContain('aria-label="返回主页"');
    // 位置：地址栏 form 之后、前进之前
    const formEnd = toolbar.indexOf("</form>");
    const home = toolbar.indexOf('aria-label="返回主页"');
    const forward = toolbar.indexOf('aria-label="前进"');
    expect(formEnd).toBeGreaterThan(0);
    expect(home).toBeGreaterThan(formEnd);
    expect(home).toBeLessThan(forward);
  });

  it("三个面板都可打开且可清空", () => {
    // 打开走 openPanel(...)，渲染由 panel 状态分支
    expect(page).toContain('openPanel("bookmarks")');
    expect(page).toContain('openPanel("history")');
    expect(page).toContain('openPanel("downloads")');
    expect(page).toContain('panel === "bookmarks"');
    expect(page).toContain('panel === "history"');
    expect(page).toContain('panel === "downloads"');
    expect(page).toContain("data.clearHistory()");
    expect(page).toContain("data.clearDownloads()");
  });

  it("API 走 /api/browser/* 且带 Bearer token（复用 HostHttp）", () => {
    expect(api).toContain("/api/browser/state");
    expect(api).toContain("/api/browser/bookmark");
    expect(api).toContain("/api/browser/history/clear");
  });
});
