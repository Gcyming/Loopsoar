/**
 * 压缩计划（Pi 语义）：双阈值、只在消息边界切、思考不进纪要。
 *
 * 这三条各自对应一个真实故障：
 *   · 单比例触发 → 长输出模型在 400 之前才压缩；
 *   · 切在工具结果上 → 保留段以孤儿 tool 开头，上游直接 400；
 *   · 思考块进摘要 → 摘要请求本身被撑爆（且重放的 thinking 常被上游丢弃）。
 */
import { describe, expect, it } from "vitest";
import { applyCompaction, planCompaction, summarizeForCompaction } from "../../packages/core/src/engine/compaction.ts";
import { LOOP_SUMMARY_MARKER, estimateMessagesTokens, type TokenizableMessage } from "../../packages/core/src/contextCompress.ts";

function text(role: TokenizableMessage["role"], content: string, extra: Partial<TokenizableMessage> = {}): TokenizableMessage {
  return { role, content, ...extra };
}

describe("planCompaction：双阈值", () => {
  it("未超过 窗口-reserve 时不压缩", () => {
    const messages = [text("user", "短")];
    const plan = planCompaction(messages, { contextWindowTokens: 10_000, reserveTokens: 4_000 });
    expect(plan.needed).toBe(false);
    expect(plan.cut).toBe(messages.length);
  });

  it("超过阈值后，切点满足 keepRecentTokens（按尾部累计）", () => {
    const messages: TokenizableMessage[] = [];
    for (let i = 0; i < 40; i++) messages.push(text(i % 2 === 0 ? "user" : "assistant", "会".repeat(500)));
    const plan = planCompaction(messages, { contextWindowTokens: 8_000, reserveTokens: 2_000, keepRecentTokens: 3_000, minKeepRecent: 2 });
    expect(plan.needed).toBe(true);
    const kept = messages.slice(plan.cut);
    expect(estimateMessagesTokens(kept)).toBeGreaterThanOrEqual(3_000);
    expect(plan.cut).toBeGreaterThan(0);
  });

  it("reserve 越大触发越早（同窗口同内容）", () => {
    const messages: TokenizableMessage[] = [];
    for (let i = 0; i < 20; i++) messages.push(text("user", "会".repeat(400)));
    const loose = planCompaction(messages, { contextWindowTokens: 10_000, reserveTokens: 500 });
    const tight = planCompaction(messages, { contextWindowTokens: 10_000, reserveTokens: 5_000 });
    expect(tight.triggerTokens).toBeLessThan(loose.triggerTokens);
    expect(tight.needed).toBe(true);
  });

  it("近期消息本身就超预留量：needed=true 但 cut=0（不假装压缩成功）", () => {
    const messages: TokenizableMessage[] = [text("user", "会".repeat(20_000))];
    const plan = planCompaction(messages, { contextWindowTokens: 8_000, reserveTokens: 1_000, keepRecentTokens: 1_000 });
    expect(plan.needed).toBe(true);
    expect(plan.cut).toBe(0);
  });
});

describe("planCompaction：边界", () => {
  it("绝不在工具结果中间切（切点回退到 assistant(tool_calls) 之前）", () => {
    const messages: TokenizableMessage[] = [];
    for (let i = 0; i < 6; i++) {
      messages.push(text("user", "任务" + i + "：" + "会".repeat(600)));
      messages.push(text("assistant", "", { tool_calls: [{ name: "file_read", args: {} }] }));
      messages.push(text("tool", "结果" + i + "：" + "会".repeat(600)));
    }
    const plan = planCompaction(messages, { contextWindowTokens: 2_000, reserveTokens: 200, keepRecentTokens: 300, minKeepRecent: 1 });
    expect(plan.needed).toBe(true);
    // 保留段的第一条不能是孤儿 tool
    expect(messages[plan.cut]?.role).not.toBe("tool");
  });

  it("system 消息永远不进纪要（稳定前缀必须字节不变）", () => {
    const messages: TokenizableMessage[] = [
      text("system", "稳定提示".repeat(100)),
      text("user", "会".repeat(3_000)),
      text("assistant", "会".repeat(3_000)),
    ];
    const plan = planCompaction(messages, { contextWindowTokens: 1_000, reserveTokens: 100, keepRecentTokens: 100, minKeepRecent: 1 });
    expect(messages[plan.cut - 1]?.role).not.toBe("system");
  });
});

describe("summarizeForCompaction", () => {
  it("工具结果保留更多字符（默认 2000），普通消息只留 200", () => {
    const long = "会".repeat(3_000);
    const tool = summarizeForCompaction(text("tool", long));
    const user = summarizeForCompaction(text("user", long));
    expect(tool.length).toBeGreaterThan(user.length);
    expect(tool.length).toBeLessThanOrEqual(2_000 + 20);
    expect(user.length).toBeLessThanOrEqual(200 + 20);
  });

  it("工具调用名写进纪要（知道调过什么）", () => {
    const line = summarizeForCompaction(text("assistant", "读文件", { tool_calls: [{ name: "file_read", args: {} }, { name: "grep", args: {} }] }));
    expect(line).toContain("file_read");
    expect(line).toContain("grep");
  });

  it("思考块不进纪要（reasoning 字段被忽略）", () => {
    const line = summarizeForCompaction(text("assistant", "结论", { reasoning: "这是很长很长的思考".repeat(100) }));
    expect(line).not.toContain("这是很长很长的思考");
    expect(line).toContain("结论");
  });
});

describe("applyCompaction", () => {
  it("结果 = system 段 + 一条纪要 + 保留段，并带标记", () => {
    const messages: TokenizableMessage[] = [text("system", "SYS")];
    for (let i = 0; i < 10; i++) messages.push(text(i % 2 ? "assistant" : "user", "会".repeat(400)));
    const plan = planCompaction(messages, { contextWindowTokens: 2_000, reserveTokens: 200, keepRecentTokens: 400, minKeepRecent: 2 });
    const result = applyCompaction(messages, plan, {});
    expect(result.dropped).toBeGreaterThan(0);
    const summary = result.messages.find((m) => typeof m.content === "string" && m.content.startsWith(LOOP_SUMMARY_MARKER));
    expect(summary).toBeTruthy();
    expect(result.messages[0]).toEqual(text("system", "SYS"));
    // 保留段原样在尾部
    const tail = result.messages.slice(result.messages.indexOf(summary!) + 1);
    expect(tail).toEqual(messages.slice(plan.cut));
  });

  it("上一版纪要合并而非重新摘要（信息不逐轮打折）", () => {
    const previous = { role: "system" as const, content: `${LOOP_SUMMARY_MARKER}\n- 用户：最初的目标` };
    const messages: TokenizableMessage[] = [previous];
    for (let i = 0; i < 8; i++) messages.push(text("user", "会".repeat(400)));
    const plan = planCompaction(messages, { contextWindowTokens: 2_000, reserveTokens: 200, keepRecentTokens: 400, minKeepRecent: 2 });
    const result = applyCompaction(messages, plan, {});
    const body = result.messages.find((m) => typeof m.content === "string" && m.content.startsWith(LOOP_SUMMARY_MARKER))!.content as string;
    expect(body).toContain("最初的目标");
    // 只有一条纪要（不会堆叠）
    expect(result.messages.filter((m) => typeof m.content === "string" && m.content.startsWith(LOOP_SUMMARY_MARKER))).toHaveLength(1);
  });

  it("cut=0 时原样返回（不制造空纪要）", () => {
    const messages = [text("user", "会".repeat(5_000))];
    const plan = planCompaction(messages, { contextWindowTokens: 1_000, reserveTokens: 100, keepRecentTokens: 100 });
    const result = applyCompaction(messages, plan, {});
    expect(result.dropped).toBe(0);
    expect(result.messages).toEqual(messages);
  });

  it("maxLines 截断时保留最早几行 + 最近几行（目标不丢）", () => {
    const messages: TokenizableMessage[] = [];
    for (let i = 0; i < 100; i++) messages.push(text("user", "第" + i + "条早期消息"));
    for (let i = 0; i < 4; i++) messages.push(text("assistant", "会".repeat(800)));
    const plan = planCompaction(messages, { contextWindowTokens: 2_000, reserveTokens: 200, keepRecentTokens: 300, minKeepRecent: 2 });
    const result = applyCompaction(messages, plan, { maxLines: 12 });
    const body = result.messages.find((m) => typeof m.content === "string" && m.content.startsWith(LOOP_SUMMARY_MARKER))!.content as string;
    expect(body.split("\n").length).toBeLessThanOrEqual(12 + 2);
    expect(body).toContain("第0条早期消息");
    expect(body).toContain("已折叠");
  });
});
