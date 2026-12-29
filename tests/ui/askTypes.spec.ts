import React from "react";
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import AskUserDialog from "../../packages/ui/src/AskUserDialog.tsx";
import {
  normalizeAskUserOptions,
  normalizeAskUserRequest,
} from "../../packages/ui/src/askTypes.ts";

describe("ask_user 事件与结构化选项", () => {
  it("保留结构化选项、推荐项、分类徽章、多选和自由文本设置", () => {
    const request = normalizeAskUserRequest({
      requestId: "ask-1",
      question: "接下来怎么处理？",
      header: "执行策略",
      options: [
        { label: "先预览", description: "不改动文件", value: "preview", recommended: true },
        "直接执行",
        { label: "  ", description: "无效项" },
      ],
      multiSelect: true,
      allowFreeText: false,
      sessionId: "sess-1",
      expiresAt: 12_345,
    });

    expect(request).toEqual({
      requestId: "ask-1",
      question: "接下来怎么处理？",
      header: "执行策略",
      options: [
        { label: "先预览", description: "不改动文件", value: "preview", recommended: true },
        { label: "直接执行" },
      ],
      multiSelect: true,
      allowFreeText: false,
      sessionId: "sess-1",
      expiresAt: 12_345,
    });
  });

  it("兼容字符串选项并拒绝缺少请求标识或问题的负载", () => {
    expect(normalizeAskUserOptions(["A", { label: "B", recommended: true }])).toEqual([
      { label: "A" },
      { label: "B", recommended: true },
    ]);
    expect(normalizeAskUserRequest({ requestId: "", question: "q" })).toBeNull();
    expect(normalizeAskUserRequest({ requestId: "ask-2", question: "   " })).toBeNull();
    expect(normalizeAskUserRequest(null)).toBeNull();
  });

  it("结构化请求进入输入区内联卡片后仍显示选项、后果与推荐标记", () => {
    const request = normalizeAskUserRequest({
      requestId: "ask-3",
      question: "选择部署目标",
      header: "部署",
      options: [
        { label: "测试环境", description: "快速验证，不影响线上", recommended: true },
        { label: "生产环境", description: "立即影响真实用户" },
      ],
      allowFreeText: false,
    })!;
    const html = renderToStaticMarkup(
      React.createElement(AskUserDialog, { request, inline: true, onRespond: () => undefined }),
    );

    expect(html).toContain('class="ask-inline"');
    expect(html).toContain("选择部署目标");
    expect(html).toContain("测试环境");
    expect(html).toContain("快速验证，不影响线上");
    expect(html).toContain("生产环境");
    expect(html).toContain("推荐");
  });

  it("ask:user 事件桥接直接归一化完整请求，不再只筛字符串选项", () => {
    const bridge = fs.readFileSync(
      path.join(process.cwd(), "packages/ui/src/useChatStreamEvents.ts"),
      "utf8",
    );
    expect(bridge).toContain("normalizeAskUserRequest(payload)");
    expect(bridge).not.toContain("item is string");
  });
});
