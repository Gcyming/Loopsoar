/**
 * 工具输出治理：首尾保留、代理对安全、溢出可追溯。
 *
 * 关键不变式：**截断必须可见且可追溯**。
 * 模型看到的每一段被省掉的内容，都要能从标注里知道「省了多少、去哪里读」。
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_TOOL_OUTPUT_MAX_CHARS, clipToolOutput, planRoundToolResultBudget } from "../../packages/core/src/engine/toolOutput.ts";

describe("clipToolOutput", () => {
  it("未超限时原样返回（不改写结构化输出）", () => {
    const json = '{"ok":true,"items":[1,2,3]}';
    const result = clipToolOutput(json, { maxChars: 100 });
    expect(result).toEqual({ text: json, clipped: false, omittedChars: 0 });
  });

  it("超限时保留头尾，并标注省略字符数与总数", () => {
    const text = "HEAD" + "中".repeat(1000) + "TAIL";
    const result = clipToolOutput(text, { maxChars: 300 });
    expect(result.clipped).toBe(true);
    expect(result.text.startsWith("HEAD")).toBe(true);
    expect(result.text.endsWith("TAIL")).toBe(true);
    expect(result.text).toContain("此处省略");
    expect(result.text).toContain(String(result.omittedChars));
    expect(result.text).toContain(String(text.length));
    expect(result.omittedChars).toBeGreaterThan(0);
  });

  it("尾部就是结论：失败原因不会因为截断而消失", () => {
    const body = "行".repeat(5000) + "\nError: 构建失败（exit 1）";
    const result = clipToolOutput(body, { maxChars: 400 });
    expect(result.text).toContain("构建失败");
  });

  it("提供 spillPath 时标注指向落盘文件", () => {
    const result = clipToolOutput("x".repeat(5000), { maxChars: 200, spillPath: "/tmp/spill/out.txt" });
    expect(result.text).toContain("/tmp/spill/out.txt");
    expect(result.text).toContain("已落盘");
  });

  it("未落盘时明确说明「见工具卡片（未落盘）」，不假装完整", () => {
    const result = clipToolOutput("x".repeat(5000), { maxChars: 200 });
    expect(result.text).toContain("未落盘");
  });

  it("不劈开代理对（emoji 不会变成半个字符）", () => {
    const text = "😀".repeat(500) + "END";
    const result = clipToolOutput(text, { maxChars: 200 });
    // 输出里不应出现孤立的高位代理
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(result.text)).toBe(false);
    expect(result.text.endsWith("END")).toBe(true);
  });

  it("maxChars<=0 表示不截断", () => {
    const text = "y".repeat(10_000);
    expect(clipToolOutput(text, { maxChars: 0 })).toEqual({ text, clipped: false, omittedChars: 0 });
  });

  it("默认上限与历史值保持一致（20k 字符）", () => {
    expect(DEFAULT_TOOL_OUTPUT_MAX_CHARS).toBe(20_000);
  });
});

describe("planRoundToolResultBudget：上下文压力感知的本轮工具结果预算", () => {
  it("未提供 windowTokens → 保持默认上限（向后兼容）", () => {
    const plan = planRoundToolResultBudget({ rawTexts: ["a".repeat(30_000), "b".repeat(50)] });
    expect(plan.maxChars).toEqual([DEFAULT_TOOL_OUTPUT_MAX_CHARS, DEFAULT_TOOL_OUTPUT_MAX_CHARS]);
    expect(plan.tightened).toBe(false);
    expect(plan.availableTokens).toBeNull();
  });

  it("原始结果总量未超目标余量 → 不下调上限", () => {
    const plan = planRoundToolResultBudget({
      rawTexts: ["hello", "world"],
      windowTokens: 10_000,
      usedTokens: 1_000,
      targetRatio: 0.55,
    });
    expect(plan.tightened).toBe(false);
    expect(plan.maxChars).toEqual([DEFAULT_TOOL_OUTPUT_MAX_CHARS, DEFAULT_TOOL_OUTPUT_MAX_CHARS]);
    expect(plan.availableTokens).toBe(4_500);
  });

  it("压力大时按 token 余量水位分配：小结果完整保留，大结果被收紧", () => {
    const small = "结论：ok";
    const big = "中".repeat(5_000);
    const plan = planRoundToolResultBudget({
      rawTexts: [small, big],
      windowTokens: 2_000,
      usedTokens: 100,
      targetRatio: 0.55,
    });
    expect(plan.tightened).toBe(true);
    // 目标 1100 - 已用 100 = 1000 tokens；小结果只需约 3 tokens，剩余都给大结果
    expect(plan.maxChars[0]).toBe(DEFAULT_TOOL_OUTPUT_MAX_CHARS);
    expect(plan.maxChars[1]).toBeGreaterThanOrEqual(600);
    expect(plan.maxChars[1]).toBeLessThan(1_200);
    expect(big.length).toBeGreaterThan(plan.maxChars[1]!);
  });

  it("极度紧张时每条仍保留最小上限，不会归零", () => {
    const plan = planRoundToolResultBudget({
      rawTexts: ["x".repeat(10_000), "y".repeat(10_000)],
      windowTokens: 1_000,
      usedTokens: 5_000,
      targetRatio: 0.55,
    });
    expect(plan.availableTokens).toBe(0);
    expect(plan.tightened).toBe(true);
    expect(plan.maxChars).toEqual([600, 600]);
  });
});
