import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import UserMessageContent from "../../packages/ui/src/UserMessageContent.tsx";
import { buildQuoteText } from "../../packages/ui/src/quoteSelection.ts";

describe("用户消息里的引用渲染", () => {
  it("引用块与来源分行展示，正文和用户问题都完整保留", () => {
    const text =
      buildQuoteText(
        { text: "待确认：是否把远程通道一并降为 view\n第二行", role: "assistant" },
        { fromUser: "引用自我的提问", fromAssistant: "引用自 Loopsoar 的回复" },
      ) + "不急，以后再定。";
    const html = renderToStaticMarkup(React.createElement(UserMessageContent, { text }));

    expect(html).toContain('data-quote-block="true"');
    expect(html).toContain("待确认：是否把远程通道一并降为 view");
    expect(html).toContain("引用自 Loopsoar 的回复");
    expect(html).toContain("不急，以后再定。");
    expect(html).not.toContain("&gt; 待确认");
  });
});
