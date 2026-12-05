/**
 * 压缩切点：assistant(tool_calls) 与它的 tool 结果必须同侧。
 *
 * 旧实现遇到「切点落在 tool 上」会 shift 掉孤儿结果——那是真丢数据：
 * 模型看不到那次工具做了什么，用户也看不到「丢了什么」。这里钉住「回退而不丢弃」。
 */
import { describe, expect, it } from "vitest";
import { alignToolBoundary, compressConversation } from "../../packages/core/src/contextCompress.ts";

type Msg = { role: "user" | "assistant" | "tool" | "system"; content: string; tool_calls?: { id: string; name: string; args: unknown }[]; tool_call_id?: string };

function exchange(index: number): Msg[] {
  return [
    { role: "user", content: `任务 ${index}：${"需求".repeat(200)}` },
    { role: "assistant", content: "", tool_calls: [{ id: `t${index}`, name: "file_read", args: { path: `f${index}` } }] },
    { role: "tool", content: `文件 ${index} 的内容：${"正文".repeat(300)}`, tool_call_id: `t${index}` },
  ];
}

describe("alignToolBoundary", () => {
  it("切点落在 tool 上 → 回退到该交换之前", () => {
    const messages: Msg[] = [{ role: "user", content: "a" }, { role: "assistant", content: "", tool_calls: [] }, { role: "tool", content: "r", tool_call_id: "t" }];
    expect(alignToolBoundary(messages, 2)).toBe(1);
    expect(alignToolBoundary(messages, 1)).toBe(1);
    expect(alignToolBoundary(messages, 0)).toBe(0);
    expect(alignToolBoundary(messages, 99)).toBe(3);
  });

  it("连续多个 tool 结果一起回退（并行工具批）", () => {
    const messages: Msg[] = [
      { role: "user", content: "a" },
      { role: "assistant", content: "", tool_calls: [] },
      { role: "tool", content: "r1", tool_call_id: "t1" },
      { role: "tool", content: "r2", tool_call_id: "t2" },
    ];
    expect(alignToolBoundary(messages, 3)).toBe(1);
    expect(alignToolBoundary(messages, 2)).toBe(1);
  });
});

describe("compressConversation：不丢弃工具结果", () => {
  it("压缩后保留窗口不以孤儿 tool 开头，且工具内容进了纪要（不静默消失）", () => {
    const messages: Msg[] = [];
    for (let i = 0; i < 12; i++) messages.push(...exchange(i));
    const result = compressConversation(messages, { budgetChars: 4_000, keepRecent: 2, minKeepRecent: 2 });
    expect(result.compressed).toBe(true);
    const kept = result.messages;
    // 第一段对话消息不能是孤立 tool（否则上游 400）
    const firstConversation = kept.find((message) => message.role !== "system");
    expect(firstConversation?.role).not.toBe("tool");
    // 被压缩掉的工具结果仍以摘要行的形式可追溯（不是凭空消失）
    const summary = kept.find((message) => message.role === "system" && message.content.includes("早期对话摘要"));
    expect(summary).toBeTruthy();
    expect(summary!.content).toContain("工具");
  });
});
