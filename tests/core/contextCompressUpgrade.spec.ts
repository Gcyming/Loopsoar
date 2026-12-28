/**
 * 上下文压缩升级回归：摘要质量/去重、旧摘要合并、字符与行数硬上限、
 * measured/tools/overhead 触发口径以及「不咀嚼摘要」。
 */
import { describe, expect, it } from "vitest";
import {
  CONVERSATION_SUMMARY_MARKER,
  LOOP_SUMMARY_MARKER,
  compressConversation,
  compressForLoop,
  estimateMessagesTokens,
  isCompressedSummaryMessage,
  mergeSummaryLines,
  type CompactableMessage,
  type TokenizableMessage,
} from "../../packages/core/src/contextCompress.ts";

function msg(role: CompactableMessage["role"], content: string): CompactableMessage {
  return { role, content };
}

function tmsg(role: TokenizableMessage["role"], content: string): TokenizableMessage {
  return { role, content };
}

describe("mergeSummaryLines：硬上限与去重", () => {
  it("整行去重；maxLines=2 时仍保住首行目标与最新进展", () => {
    const out = mergeSummaryLines(
      "- 用户：目标必须保留\n- 重复行\n- 重复行",
      ["- 重复行", "- 最新进展"],
      2,
      200,
    );
    expect(out.split("\n")).toEqual(["- 用户：目标必须保留", "- 最新进展"]);
  });

  it("字符预算不足时优先丢折叠提示，而不是挤掉最新纪要行", () => {
    const out = mergeSummaryLines(
      "- 用户：目标",
      ["- 最新进展：" + "长".repeat(100)],
      2,
      38,
    );
    expect(out.length).toBeLessThanOrEqual(38);
    expect(out.split("\n").length).toBeLessThanOrEqual(2);
    expect(out).not.toContain("已折叠");
  });

  it("同时遵守行数与字符硬上限，且不叠加旧折叠提示", () => {
    const previous = ["- 首行目标", "- 中段一", "- 中段二", "- （更早的 9 条纪要行已折叠；本地会话记录仍保留原文）"].join("\n");
    const out = mergeSummaryLines(previous, ["- 末尾进展"], 3, 60);
    expect(out.length).toBeLessThanOrEqual(60);
    expect(out.split("\n").length).toBeLessThanOrEqual(3);
    expect(out.split("\n").filter((line) => line.includes("已折叠")).length).toBeLessThanOrEqual(1);
    expect(out).toContain("末尾进展");
  });
});

describe("compressConversation：旧摘要只合并一次", () => {
  it("持久化 assistant 旧摘要（带时间前缀）合并进唯一新摘要，且硬上限生效", () => {
    const messages: CompactableMessage[] = [
      {
        role: "assistant",
        content: `[2026-12-24 12:00] ${CONVERSATION_SUMMARY_MARKER}\n- 旧目标：不能忘记部署约束`,
      },
    ];
    for (let i = 0; i < 24; i += 1) {
      messages.push(msg(i % 2 === 0 ? "user" : "assistant", `第${i}条-早期-目标-` + "长".repeat(300)));
    }
    const last = messages[messages.length - 1]!;
    const result = compressConversation(messages, {
      budgetChars: 4000,
      keepRecent: 2,
      minKeepRecent: 2,
      summaryItemChars: 80,
      maxSummaryLines: 3,
      maxSummaryChars: 500,
    });

    expect(result.compressed).toBe(true);
    const summaries = result.messages.filter(isCompressedSummaryMessage);
    expect(summaries).toHaveLength(1);
    const content = String(summaries[0]!.content);
    expect(content.startsWith(CONVERSATION_SUMMARY_MARKER)).toBe(true);
    expect(content.length).toBeLessThanOrEqual(500);
    expect(result.summaryLines).toBeLessThanOrEqual(3);
    expect(content).toContain("不能忘记部署约束");
    // 旧 assistant 摘要不能再作为独立消息留在结果里
    expect(result.messages.some((m) => m.role === "assistant" && String(m.content).includes("不能忘记部署约束"))).toBe(false);
    // 最近一条消息原样保留
    expect(result.messages[result.messages.length - 1]).toBe(last);
  });

  it("极小的 maxSummaryChars 也不会截断识别标记", () => {
    const messages: CompactableMessage[] = [];
    for (let i = 0; i < 16; i += 1) messages.push(msg("user", `第${i}条` + "长".repeat(500)));
    const result = compressConversation(messages, {
      budgetChars: 4000,
      keepRecent: 2,
      maxSummaryChars: 5,
    });
    expect(result.compressed).toBe(true);
    const summary = result.messages.find(isCompressedSummaryMessage);
    expect(summary).toBeTruthy();
    expect(String(summary!.content).startsWith(CONVERSATION_SUMMARY_MARKER)).toBe(true);
    expect(String(summary!.content).length).toBeLessThanOrEqual(CONVERSATION_SUMMARY_MARKER.length + 1);
  });

  it("初始切点落在工具交换中间时收紧保留条数继续压缩，而不是直接放弃", () => {
    const messages: CompactableMessage[] = [
      {
        role: "assistant",
        content: "",
        tool_calls: [{ id: "call-1", name: "read_file", args: { path: "a.ts" } }],
      },
      { role: "tool", content: "工具结果", tool_call_id: "call-1" },
      ...Array.from({ length: 10 }, (_, i) =>
        msg(i % 2 === 0 ? "user" : "assistant", `近期${i}-` + "长".repeat(500)),
      ),
    ];
    const result = compressConversation(messages, { budgetChars: 4000 });
    expect(result.compressed).toBe(true);
    expect(result.droppedCount).toBeGreaterThan(0);
    expect(result.messages.some(isCompressedSummaryMessage)).toBe(true);
    // 工具调用与结果必须始终同侧保留，不能制造孤儿 tool 消息。
    const keptCall = result.messages.some((m) => m.role === "assistant" && m.tool_calls?.length);
    const keptResult = result.messages.some((m) => m.role === "tool");
    expect(keptCall).toBe(keptResult);
  });
});

describe("compressForLoop：触发口径与摘要硬上限", () => {
  function history(count: number, chars = 20): TokenizableMessage[] {
    return Array.from({ length: count }, (_, i) =>
      tmsg(i % 2 === 0 ? "user" : "assistant", `历史${i}-` + "短".repeat(chars)),
    );
  }

  it("估算未越线但上一轮实测越线时按 measured 触发", () => {
    const result = compressForLoop(history(10), {
      contextWindowTokens: 1024,
      triggerRatio: 0.75,
      targetRatio: 0.55,
      keepRecent: 4,
      minKeepRecent: 2,
      measuredInputTokens: 900,
    });
    expect(result.compressed).toBe(true);
    expect(result.triggerSource).toBe("measured");
    expect(result.measuredInputTokens).toBe(900);
    expect(result.estimatedTokens).toBeLessThan(900);
    expect(result.beforeTokens).toBe(900);
    expect(result.afterTokens).toBeLessThan(900);
    expect(result.stats.usedTokens).toBe(result.afterTokens);
    expect(result.stats.triggerSource).toBe("measured");
    // 诊断里的 messageTokens 是真实消息估算，不把 measured 差值算成消息占用
    expect(result.stats.messageTokens).toBeLessThan(900);
  });

  it("工具 schema 与已知开销计入估算触发与 afterTokens，不挤占 messageTokens", () => {
    const messages = history(8, 30);
    const toolsTokens = 650;
    const overheadTokens = 150;
    const result = compressForLoop(messages, {
      contextWindowTokens: 1024,
      triggerRatio: 0.75,
      targetRatio: 0.55,
      keepRecent: 4,
      minKeepRecent: 2,
      toolsTokens,
      overheadTokens,
    });
    const estimated = estimateMessagesTokens(messages) + toolsTokens + overheadTokens;
    expect(result.compressed).toBe(true);
    expect(result.triggerSource).toBe("estimated");
    expect(result.estimatedTokens).toBe(estimated);
    expect(result.beforeTokens).toBe(estimated);
    expect(result.toolsTokens).toBe(toolsTokens);
    expect(result.overheadTokens).toBe(overheadTokens);
    expect(result.afterTokens).toBe(estimateMessagesTokens(result.messages) + toolsTokens + overheadTokens);
    expect(result.stats.messageTokens).toBe(estimateMessagesTokens(result.messages));
    expect(result.stats.usedTokens).toBe(result.afterTokens);
  });

  it("上一版纪要合并且最多一条；maxSummaryLines / maxSummaryChars 为硬上限", () => {
    const previous: TokenizableMessage = {
      role: "system",
      content: `${LOOP_SUMMARY_MARKER}\n- 旧目标：必须保留的约束`,
    };
    const messages: TokenizableMessage[] = [previous];
    for (let i = 0; i < 20; i += 1) messages.push(tmsg("user", `第${i}条-` + "长".repeat(300)));
    const result = compressForLoop(messages, {
      contextWindowTokens: 1024,
      triggerRatio: 0.75,
      targetRatio: 0.55,
      keepRecent: 2,
      minKeepRecent: 2,
      summaryItemChars: 80,
      maxSummaryLines: 2,
      maxSummaryChars: 140,
    });
    expect(result.compressed).toBe(true);
    const summaries = result.messages.filter(isCompressedSummaryMessage);
    expect(summaries).toHaveLength(1);
    const content = String(summaries[0]!.content);
    expect(content.startsWith(LOOP_SUMMARY_MARKER)).toBe(true);
    expect(content.length).toBeLessThanOrEqual(140);
    expect(result.summaryLines).toBeLessThanOrEqual(2);
    expect(result.summaryChars).toBe(content.length);
    expect(content).toContain("必须保留的约束");
    expect(result.droppedCount).toBeGreaterThan(0);
  });

  it("消息太少但实测已越线：不假装压缩成功，仍如实报 stillOverBudget", () => {
    const messages = [tmsg("system", "S"), tmsg("user", "短")];
    const result = compressForLoop(messages, {
      contextWindowTokens: 1024,
      triggerRatio: 0.75,
      targetRatio: 0.55,
      measuredInputTokens: 2000,
    });
    expect(result.compressed).toBe(false);
    expect(result.droppedCount).toBe(0);
    expect(result.messages).toHaveLength(2);
    expect(result.stillOverBudget).toBe(true);
    expect(result.triggerSource).toBe("measured");
  });
});
