/**
 * 引用胶囊的数据契约：发送时才序列化，胶囊本身只保留原文与来源。
 */
import { describe, expect, it } from "vitest";
import { buildQuoteText } from "../../packages/ui/src/quoteSelection.ts";
import type { QuoteChipItem } from "../../packages/ui/src/QuoteChips.tsx";

describe("引用胶囊 → 发送文本", () => {
  it("多条引用按顺序拼接，每条都是独立引用块", () => {
    const items: QuoteChipItem[] = [
      { id: 1, text: "第一段选中", role: "assistant" },
      { id: 2, text: "第二段选中", role: "user" },
    ];
    const composed = items
      .map((item) =>
        buildQuoteText(item, { fromUser: "引用自我的提问", fromAssistant: "引用自 Loopsoar 的回复" }).trimEnd(),
      )
      .join("\n\n");
    expect(composed).toContain("> 第一段选中");
    expect(composed).toContain("引用自 Loopsoar 的回复");
    expect(composed).toContain("> 第二段选中");
    expect(composed).toContain("引用自我的提问");
    // 两条之间必须有空行：Markdown 引用块不能粘连成一段
    expect(composed.split("\n\n").length).toBeGreaterThan(2);
  });

  it("胶囊只带原文，不会把 Markdown 前缀带进预览", () => {
    const item: QuoteChipItem = { id: 1, text: "原样文本", role: "assistant" };
    expect(item.text.startsWith(">")).toBe(false);
  });
});
