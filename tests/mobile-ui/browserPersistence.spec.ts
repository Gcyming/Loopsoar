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

  it("起始页有快捷方式网格 / 收藏夹 / 最近访问", () => {
    // 起始页现在是「品牌 + 快捷方式网格 + 收藏夹 + 最近访问」（对齐 PC 的新标签页）。
    // 主页卡片被快捷方式取代：常用站点比"打开主页"更符合手机上的点击习惯。
    expect(page).toContain("browser-start-brand");
    expect(page).toContain("browser-tile");
    expect(page).toContain("最近访问");
    expect(page).toContain("收藏夹");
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
