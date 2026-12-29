/**
 * 选中引用的文本拼装（纯函数）。
 */
import { describe, expect, it } from "vitest";
import {
  buildQuoteText,
  parseQuotedMessage,
  QUOTE_MAX_CHARS,
} from "../../packages/ui/src/quoteSelection.ts";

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

  it("发送后的用户消息还原为结构化引用与正文，不再展示原始 > 标记", () => {
    const text = [
      buildQuoteText(
        { text: "待确认\n第二行", role: "assistant" },
        { fromUser: "引用自我的提问", fromAssistant: "引用自 Loopsoar 的回复" },
      ),
      buildQuoteText(
        { text: "另一段", role: "user" },
        { fromUser: "引用自我的提问", fromAssistant: "引用自 Loopsoar 的回复" },
      ),
      "不急，以后再定。",
    ].join("");
    expect(parseQuotedMessage(text)).toEqual([
      { kind: "quote", text: "待确认\n第二行", source: "引用自 Loopsoar 的回复" },
      { kind: "quote", text: "另一段", source: "引用自我的提问" },
      { kind: "text", text: "不急，以后再定。" },
    ]);
  });

  it("普通用户文本保持原样，不被误拆", () => {
    expect(parseQuotedMessage("普通问题\n第二行")).toEqual([
      { kind: "text", text: "普通问题\n第二行" },
    ]);
  });
});
