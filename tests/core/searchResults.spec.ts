/**
 * 搜索结果解析（移动端搜索质量的核心）。
 *
 * 回归背景（用户实机 + 排查报告）：
 *   Bing 的 `<li class="b_algo">` 内部**嵌套 <li>**（相关搜索/面包屑），
 *   旧解析器用 `[\s\S]*?<\/li>` 懒匹配，会在第一个内层 `</li>` 处截断，
 *   捕获到的块里没有 `<h2>` → 整条结果被跳过 → 用户看到"搜到 0 条"。
 *   同一份 HTML 手工提取能拿到 10 条。
 *
 * 这条测试用一份带嵌套 <li> 的 Bing 结构，断言 10 条都能解析出来。
 */
import { describe, expect, it } from "vitest";
import {
  formatSearchResults,
  looksLikeBlockPage,
  parseSearchResults,
} from "../../packages/core/src/searchResults.ts";

/** 造一条 b_algo：内部含嵌套 <li>（正是旧解析器踩雷的地方）。 */
function bingBlock(index: number): string {
  return [
    '<li class="b_algo">',
    '<div class="b_tpcn"><a class="b_tilk" href="https://example.com/' + index + '">x</a></div>',
    '<ul class="b_rs">',
    '<li><a href="https://related.example.com/' + index + '">related</a></li>',
    '</ul>',
    '<h2><a href="https://example.com/' + index + '">Result ' + index + '</a></h2>',
    '<div class="b_caption"><p>Snippet ' + index + ' 的摘要</p></div>',
    '</li>',
  ].join("\n");
}

const PAGE = '<html><body><ol id="b_results">' + Array.from({ length: 10 }, (_v, i) => bingBlock(i)).join("") + "</ol></body></html>";

describe("Bing 解析", () => {
  it("嵌套 <li> 不再导致结果被整条丢弃（10 条全出）", () => {
    const results = parseSearchResults("bing", PAGE, "https://www.bing.com/search?q=x");
    expect(results).toHaveLength(10);
    expect(results[0]?.title).toBe("Result 0");
    expect(results[0]?.url).toBe("https://example.com/0");
    expect(results[9]?.title).toBe("Result 9");
  });

  it("摘要从 b_caption 里取，且去标签/解实体", () => {
    const results = parseSearchResults("bing", PAGE, "https://www.bing.com/");
    expect(results[3]?.snippet).toContain("Snippet 3");
  });

  it("按 URL 去重", () => {
    const dup = PAGE + bingBlock(0);
    const results = parseSearchResults("bing", dup, "https://www.bing.com/");
    expect(results.filter((item) => item.url === "https://example.com/0")).toHaveLength(1);
  });

  it("Bing 的 /ck/a?u=a1<base64> 跳转链接还原成真实地址", () => {
    const target = "https://docs.python.org/3/whatsnew/3.14.html";
    const encoded = Buffer.from(target, "utf8").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const html =
      '<li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=a1' +
      encoded +
      '&ntb=1">Python 3.14</a></h2><div class="b_caption"><p>released</p></div></li>';
    const results = parseSearchResults("bing", html, "https://www.bing.com/");
    expect(results[0]?.url).toBe(target);
  });
});

describe("DuckDuckGo 解析", () => {
  it("result__a 标题 + 紧随的 result__snippet", () => {
    const html = [
      '<a class="result__a" href="//duckduckgo.com/l/?uddg=' + encodeURIComponent("https://example.org/a") + '">Title A</a>',
      '<a class="result__snippet">Summary A</a>',
    ].join("");
    const results = parseSearchResults("duckduckgo", html, "https://html.duckduckgo.com/html/");
    expect(results[0]?.url).toBe("https://example.org/a");
    expect(results[0]?.title).toBe("Title A");
    expect(results[0]?.snippet).toContain("Summary A");
  });
});

describe("反爬页识别", () => {
  it("captcha / unusual traffic / 安全校验 都判为拦截页", () => {
    expect(looksLikeBlockPage("<html>Our systems have detected unusual traffic</html>")).toBe(true);
    expect(looksLikeBlockPage("<div>请完成人机验证</div>")).toBe(true);
    expect(looksLikeBlockPage("<div>安全校验中…</div>")).toBe(true);
    expect(looksLikeBlockPage(PAGE)).toBe(false);
  });
});

describe("格式化", () => {
  it("编号 + 标题 + URL + 摘要", () => {
    const text = formatSearchResults([
      { title: "T1", url: "https://a.example", snippet: "S1" },
      { title: "T2", url: "https://b.example", snippet: "" },
    ]);
    expect(text).toContain("1. T1");
    expect(text).toContain("https://a.example");
    expect(text).toContain("S1");
    expect(text).not.toContain("S2");
  });
});
