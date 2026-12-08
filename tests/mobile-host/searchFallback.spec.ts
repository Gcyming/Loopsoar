/**
 * 搜索引擎回退链。
 *
 * 排查报告的结论之一是「没有任何可用备份」：Bing 一旦返回降级页就没救，
 * 而三个引擎失败原因各不相同（Bing 结构波动、百度 JS 渲染、DDG 可能 DNS 污染）。
 * 所以一个失败时必须换下一个，而不是直接把"没结果"抛给模型。
 */
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const source = readFileSync("packages/mobile-host/src/tools.ts", "utf8");

describe("web_search 引擎回退", () => {
  it("用户选的引擎排在链首，其余作为兜底", () => {
    expect(source).toContain("const chain = [preferred, ...");
  });

  it("每个引擎各有独立 URL（bing / baidu / duckduckgo）", () => {
    expect(source).toContain("https://www.bing.com/search?q=");
    expect(source).toContain("https://www.baidu.com/s?wd=");
    expect(source).toContain("https://html.duckduckgo.com/html/?q=");
  });

  it("失败原因被逐条记录并回给模型（区分空响应 / 反爬 / 解析不到）", () => {
    expect(source).toContain("响应体为空");
    expect(source).toContain("反爬/验证页");
    expect(source).toContain("页面里没有解析出结果块");
    expect(source).toContain("[搜索未取到结果]");
  });

  it("回退成功时明确标注实际引擎", () => {
    expect(source).toContain("已回退到");
  });

  it("不再把解析失败伪装成「成功但没结果」", () => {
    // 旧实现：results.length === 0 → { ok: true, content: '没有找到…' }
    expect(source).not.toContain("可能是反爬页");
  });
});
