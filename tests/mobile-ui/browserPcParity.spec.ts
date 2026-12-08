/**
 * 浏览器（对齐 PC）：原生搜索结果、导航栈、阅读模式、菜单遮罩。
 *
 * 回归背景（用户实机）：把搜索引擎结果页塞进无 same-origin 的 sandbox iframe，
 * 渲染出来只剩空白框和几个巨大图标（截图证实）；「更多」菜单是裸的绝对定位块，
 * 直接压在网页上没有边界；胶囊态默认开启且把后退键整个藏起来。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";

const page = fs.readFileSync("packages/mobile-ui/src/pages/BrowserPage.tsx", "utf8");
const toolbar = fs.readFileSync("packages/mobile-ui/src/components/BrowserToolbar.tsx", "utf8");
const routes = fs.readFileSync("packages/mobile-host/src/browseRoutes.ts", "utf8");
const app = fs.readFileSync("packages/mobile-ui/src/App.tsx", "utf8");

describe("原生搜索结果", () => {
  it("宿主提供 /api/browse/results（解析后的结构化结果，不是 HTML）", () => {
    expect(routes).toContain('"/api/browse/results"');
    expect(routes).toContain("parseSearchResults");
    expect(routes).toContain("looksLikeBlockPage");
  });

  it("结果页路由也走引擎链，并回报每个引擎的失败原因", () => {
    expect(routes).toContain("const chain: BrowseSearchEngine[] = [preferred, ...");
    expect(routes).toContain("failures");
  });

  it("浏览器页把结果画成原生列表，而不是 iframe 里的 SERP", () => {
    expect(page).toContain("api.results(");
    expect(page).toContain("browser-result-main");
    expect(page).toContain('view === "results"');
  });
});

describe("导航栈", () => {
  it("栈里能存搜索结果页，后退能回到列表而不是起始页", () => {
    expect(page).toContain('type NavEntry = { kind: "page"; url: string } | { kind: "results"; query: string }');
    expect(page).toContain('pushNav({ kind: "results", query })');
    expect(page).toContain("applyEntry(nav.entries[index]!)");
  });

  it("后退/前进的副作用在 setState updater 之外（updater 可能被重放）", () => {
    const backBody = page.slice(page.indexOf("const goBack"), page.indexOf("const goForward"));
    expect(backBody).not.toContain("setNav((prev)");
  });
});

describe("工具条", () => {
  it("后退/前进始终渲染（胶囊态不得隐藏）", () => {
    expect(toolbar).toContain('aria-label="后退"');
    expect(toolbar).toContain('aria-label="前进"');
    // 不能出现 "!compact ? ( <按钮 后退" 这种条件包裹
    expect(toolbar).not.toMatch(/!compact \? \(\s*<button[\s\S]{0,120}aria-label="后退"/);
  });

  it("收藏星标内嵌在地址栏里", () => {
    expect(toolbar).toContain("browser-omnibox-star");
  });

  it("更多菜单有遮罩（不再是压在网页上的裸浮层）", () => {
    expect(toolbar).toContain("browser-menu-backdrop");
  });

  it("默认形态是传统（胶囊会把后退藏起来的历史已修正，但默认仍取 normal）", () => {
    expect(app).toContain('"normal" | "capsule" | null) ?? "normal"');
  });
});

describe("阅读模式", () => {
  it("沙箱里渲染不出来的页面可以切纯文本阅读", () => {
    expect(page).toContain("openReadingMode");
    expect(page).toContain("browser-reading-text");
    expect(page).toContain("阅读模式");
  });
});
