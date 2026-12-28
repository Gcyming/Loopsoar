/**
 * 双阈值/兜底切点与 applyCompaction 升级回归：
 * measured/tools/overhead 触发、回退后 keptTokens 真实值、旧摘要合并去重、
 * 摘要行数/字符硬上限、cut=0 如实标记仍超预算。
 */
import { describe, expect, it } from "vitest";
import {
  applyCompaction,
  planCompaction,
  type CompactionApplyResult,
  type CompactionPlan,
} from "../../packages/core/src/engine/compaction.ts";
import {
  LOOP_SUMMARY_MARKER,
  estimateMessagesTokens,
  isCompressedSummaryMessage,
  type TokenizableMessage,
} from "../../packages/core/src/contextCompress.ts";

function msg(role: TokenizableMessage["role"], content: string): TokenizableMessage {
  return { role, content };
}

function summaryOf(result: CompactionApplyResult): string {
  const found = result.messages.find(isCompressedSummaryMessage);
  expect(found).toBeTruthy();
  return String(found!.content);
}

describe("planCompaction：触发口径升级", () => {
  const base = {
    contextWindowTokens: 1024,
    reserveTokens: 256,
    keepRecentTokens: 100,
    minKeepRecent: 2,
  };
  const messages: TokenizableMessage[] = [
    msg("system", "SYS"),
    msg("user", "第一条"),
    msg("assistant", "第二条"),
    msg("user", "第三条"),
    msg("assistant", "第四条"),
  ];

  it("工具 schema 与已知开销计入触发；keptTokens 用回退后的真实保留段重算", () => {
    const estimated = estimateMessagesTokens(messages);
    const plan = planCompaction(messages, { ...base, toolsTokens: 750, overheadTokens: 100 });
    expect(plan.needed).toBe(true);
    expect(plan.estimatedTokens).toBe(estimated + 850);
    expect(plan.usedTokens).toBe(estimated + 850);
    expect(plan.triggerSource).toBe("estimated");
    expect(plan.toolsTokens).toBe(750);
    expect(plan.overheadTokens).toBe(100);
    expect(plan.cut).toBeGreaterThan(0);
    expect(plan.keptTokens).toBe(estimateMessagesTokens(messages.slice(plan.cut)));
  });

  it("上一轮实测高于估算时按 measured 触发，但保留估算诊断", () => {
    const estimated = estimateMessagesTokens(messages);
    const plan = planCompaction(messages, { ...base, measuredInputTokens: 2_000 });
    expect(plan.needed).toBe(true);
    expect(plan.estimatedTokens).toBe(estimated);
    expect(plan.usedTokens).toBe(2_000);
    expect(plan.measuredInputTokens).toBe(2_000);
    expect(plan.triggerSource).toBe("measured");
    expect(plan.keptTokens).toBe(estimateMessagesTokens(messages.slice(plan.cut)));
  });

  it("实测低于估算时不被实测压低触发口径", () => {
    const estimated = estimateMessagesTokens(messages);
    const plan = planCompaction(messages, { ...base, measuredInputTokens: 1 });
    expect(plan.estimatedTokens).toBe(estimated);
    expect(plan.usedTokens).toBe(estimated);
    expect(plan.triggerSource).toBe("estimated");
    expect(plan.needed).toBe(estimated > plan.triggerTokens);
  });

  it("keepRecentTokens 过大导致 cut=0 时，仍按 minKeepRecent 兜底切出早期消息", () => {
    const long: TokenizableMessage[] = [msg("system", "SYS")];
    for (let i = 0; i < 6; i += 1) long.push(msg(i % 2 === 0 ? "user" : "assistant", `第${i}条-` + "会".repeat(500)));
    const plan = planCompaction(long, {
      contextWindowTokens: 1024,
      reserveTokens: 100,
      keepRecentTokens: 5_000,
      minKeepRecent: 2,
    });
    expect(plan.needed).toBe(true);
    expect(plan.cut).toBeGreaterThan(0);
    expect(long.length - plan.cut).toBeGreaterThanOrEqual(2);
    expect(plan.keptTokens).toBe(estimateMessagesTokens(long.slice(plan.cut)));
    expect(long[plan.cut - 1]?.role).not.toBe("system");
  });
});

describe("applyCompaction：旧摘要合并与硬上限", () => {
  it("旧摘要即使落在保留段也会被取回合并，结果只留一条纪要", () => {
    const stable = msg("system", "STABLE");
    const oldSummary = msg("system", `${LOOP_SUMMARY_MARKER}\n- 旧目标：旧摘要里的话`);
    const messages: TokenizableMessage[] = [stable, oldSummary];
    for (let i = 0; i < 8; i += 1) messages.push(msg(i % 2 === 0 ? "user" : "assistant", `后续消息${i}`));
    const plan: CompactionPlan = {
      needed: true,
      cut: 1,
      triggerTokens: 100,
      usedTokens: 500,
      keptTokens: 400,
      toolsTokens: 20,
      overheadTokens: 10,
    };
    const result = applyCompaction(messages, plan, {});
    expect(result.mergedPreviousSummary).toBe(true);
    expect(result.messages[0]).toEqual(stable);
    expect(result.messages.filter(isCompressedSummaryMessage)).toHaveLength(1);
    const content = summaryOf(result);
    expect(content).toContain("旧目标：旧摘要里的话");
    expect(result.messages.filter((m) => m.role === "system")).toHaveLength(2);
    expect(result.afterTokens).toBe(estimateMessagesTokens(result.messages));
    expect(result.afterInputTokens).toBe(result.afterTokens + 30);
    expect(result.stillOverBudget).toBe(result.afterInputTokens > plan.triggerTokens);
  });

  it("maxLines / maxSummaryChars 是硬上限，摘要仍带完整标记", () => {
    const messages: TokenizableMessage[] = [msg("system", "SYS")];
    for (let i = 0; i < 40; i += 1) messages.push(msg("user", `第${i}条-` + "长".repeat(200)));
    const plan = planCompaction(messages, {
      contextWindowTokens: 1024,
      reserveTokens: 100,
      keepRecentTokens: 300,
      minKeepRecent: 2,
    });
    const result = applyCompaction(messages, plan, {
      maxLines: 2,
      maxSummaryChars: 160,
      summaryItemChars: 80,
    });
    const content = summaryOf(result);
    expect(content.startsWith(LOOP_SUMMARY_MARKER)).toBe(true);
    expect(content.length).toBeLessThanOrEqual(160);
    expect(result.summaryChars).toBe(content.length);
    expect(result.summaryLines).toBeLessThanOrEqual(2);
    const body = content.slice(LOOP_SUMMARY_MARKER.length + 1);
    expect(result.summaryLines).toBe(body.split("\n").filter((line) => line.trim()).length);
    expect(content).toContain("第0条");
    expect(result.dropped).toBeGreaterThan(0);
    expect(result.afterTokens).toBe(estimateMessagesTokens(result.messages));
  });

  it("cut=0 时原样返回，但仍标记 stillOverBudget", () => {
    const messages = [msg("user", "会".repeat(5_000))];
    const plan = planCompaction(messages, {
      contextWindowTokens: 1_000,
      reserveTokens: 100,
      keepRecentTokens: 100,
    });
    expect(plan.needed).toBe(true);
    expect(plan.cut).toBe(0);
    const result = applyCompaction(messages, plan, {});
    expect(result.dropped).toBe(0);
    expect(result.messages).toEqual(messages);
    expect(result.stillOverBudget).toBe(true);
    expect(result.afterTokens).toBe(estimateMessagesTokens(messages));
  });
});
