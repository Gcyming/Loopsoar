/**
 * Markdown 渲染：正文必须真的变成结构，而不是原样显示 `## 标题`。
 *
 * 用户在截图中看到的正是"标记原样出现"——移动端此前根本没有渲染器。
 * 这里用 renderToStaticMarkup 断言产出结构，不依赖浏览器。
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderMarkdown } from "../../packages/mobile-ui/src/components/Markdown.js";

const html = (text: string): string => renderToStaticMarkup(createElement("div", null, renderMarkdown(text)));

describe("Markdown 渲染", () => {
  it("标题变成 md-h* 而不是井号原文", () => {
    const out = html("## 我的看法");
    expect(out).toContain("md-h2");
    expect(out).toContain("我的看法");
    expect(out).not.toContain("## 我的看法");
  });

  it("粗体与行内代码", () => {
    const out = html("这是 **粗体** 与 `code`。");
    expect(out).toContain("<strong>粗体</strong>");
    expect(out).toContain('class="md-code"');
  });

  it("无序列表与有序列表分别渲染", () => {
    expect(html("- 一\n- 二")).toContain("<ul");
    expect(html("1. 一\n2. 二")).toContain("<ol");
  });

  it("引用与分隔线", () => {
    expect(html("> 引用一句")).toContain("md-quote");
    expect(html("---")).toContain("md-hr");
  });

  it("代码块保留原文并标注语言", () => {
    const out = html("```ts\nconst a = 1;\n```");
    expect(out).toContain("md-codeblock");
    expect(out).toContain("ts");
    expect(out).toContain("const a = 1;");
  });

  it("表格渲染成 table", () => {
    const out = html("| a | b |\n| --- | --- |\n| 1 | 2 |");
    expect(out).toContain("<table");
    expect(out).toContain("<th");
    expect(out).toContain("<td");
  });

  it("链接只接受 http(s)，点击交给外部", () => {
    const out = html("看 [文档](https://example.com/x)");
    expect(out).toContain('href="https://example.com/x"');
    expect(out).toContain("md-link");
  });

  it("空文本不产出节点", () => {
    // 外层 div 是测试用的包裹，断言的是它内部没有任何结构
    expect(html("")).toBe("<div></div>");
  });
});
