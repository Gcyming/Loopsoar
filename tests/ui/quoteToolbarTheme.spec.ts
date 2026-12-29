/**
 * 选区工具条必须明确使用主题色。.btn-ghost 只是交互态，不带基础按钮外观；
 * 若组件自己不提供底色/文字/边框，Chromium 会落回白底黑字默认按钮。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("选区与引用工具条主题", () => {
  it("引用/复制按钮显式继承主题令牌，不显示浏览器默认白底", () => {
    const source = read("packages/ui/src/QuoteToolbar.tsx");
    const start = source.indexOf("btn: {");
    const end = source.indexOf("divider: {", start);
    const btn = source.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(btn).toContain('background: "transparent"');
    expect(btn).toContain("color: BRAND.linen");
    expect(btn).toContain("border:");
    expect(btn).toContain("borderColor: \"transparent\"");
  });

  it("文本选区使用当前主题的强调色，而不是系统默认高亮", () => {
    const html = read("packages/ui/index.html");
    expect(html).toMatch(/::selection\s*\{/);
    const at = html.indexOf("::selection");
    const block = html.slice(at, html.indexOf("}", at) + 1);
    expect(block).toContain("var(--ls-accent-rgb");
    expect(block).toContain("var(--ls-text");
  });
});
