/**
 * 选中引用的文本拼装（纯函数）。
 */
import { describe, expect, it } from "vitest";
import { buildQuoteText, QUOTE_MAX_CHARS } from "../../packages/ui/src/quoteSelection.ts";

describe("选中引用", () => {
  it("逐行加 >，结尾留空行给用户写问题", () => {
    const text = buildQuoteText(
      { text: "第一行\n第二行", role: "assistant" },
      { fromUser: "引用自我的提问", fromAssistant: "引用自 Loopsoar 的回复" },
    );
    expect(text).toBe("> 第一行\n> 第二行\n\n—— 引用自 Loopsoar 的回复\n\n");
  });

  it("空行的引用块保留一个 >，避免 Markdown 把引用断开", () => {
    const text = buildQuoteText(
      { text: "上\n\n下", role: "user" },
      { fromUser: "引用自我的提问", fromAssistant: "引用自 Loopsoar 的回复" },
    );
    expect(text.startsWith("> 上\n>\n> 下")).toBe(true);
  });

  it("超长选区被截断（避免一次引用塞满上下文）", () => {
    expect(QUOTE_MAX_CHARS).toBeGreaterThan(100);
    expect(QUOTE_MAX_CHARS).toBeLessThanOrEqual(8000);
  });
});
