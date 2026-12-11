/**
 * 正文抽取（readability-lite）。
 *
 * 真机反馈：挂载网页给模型的是一整段导航（番剧 国创 纪录片…），正文排在几千字之后。
 * 这个测试用一份「导航很重、正文很短」的页面固定住行为。
 */
import { describe, expect, it } from "vitest";
import { extractArticle } from "../../packages/mobile-host/src/pageExtract.ts";

const NAVY_PAGE = [
  "<html><head><title>某站</title>",
  "<style>.a{}</style><script>var x=1</script></head><body>",
  "<header><nav><a href=/ >首页</a><a href=/anime>番剧</a><a href=/doc>纪录片</a></nav></header>",
  "<div class=\"bili-header\">下载 App 首页 番剧 国创 纪录片 电影 电视剧 影视 娱乐</div>",
  "<article><h1>二分查找的时间复杂度</h1>",
  "<p>二分查找是一种在有序数组中查找目标值的算法，每次比较都能把搜索范围缩小一半。</p>",
  "<p>因此它的时间复杂度是 O(log n)，空间复杂度是 O(1)。这是一种非常经典的算法。</p>",
  // 补一段足够长的正文：阈值是 300 字，太短的夹具会把"article"档测成"thin"
  "<p>" + "二分查找每次把区间折半，最多比较 log2(n) 次；实现时注意中点计算不要溢出，循环退出条件写成 left 小于等于 right。".repeat(5) + "</p>",
  "</article>",
  "<footer><p>关于我们 · 联系方式 · 隐私政策</p></footer>",
  "</body></html>",
].join("\n");

describe("正文抽取", () => {
  it("优先取 article，并丢掉导航与脚本", () => {
    const result = extractArticle(NAVY_PAGE);
    expect(result.text).toContain("二分查找");
    expect(result.text).toContain("O(log n)");
    expect(result.text).not.toContain("番剧");
    expect(result.text).not.toContain("隐私政策");
    expect(result.text).not.toContain("var x=1");
  });

  it("正文足够长时质量分档为 article", () => {
    expect(extractArticle(NAVY_PAGE).quality).toBe("article");
  });

  it("只有导航的页面判为 poor，让上层能提示没抓到正文", () => {
    const navOnly = "<html><body><nav><a href=/ >首页</a><a href=/a>番剧</a></nav></body></html>";
    const result = extractArticle(navOnly);
    expect(result.quality).toBe("poor");
    expect(result.chars).toBeLessThan(120);
  });

  it("maxChars 会截断，避免把整本书塞进上下文", () => {
    const long = "<article><p>" + "正文内容。".repeat(2000) + "</p></article>";
    expect(extractArticle(long, { maxChars: 500 }).chars).toBeLessThanOrEqual(500);
  });
});
