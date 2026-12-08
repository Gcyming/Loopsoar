/**
 * 窗口与输出上限的判定规则。
 *
 * 这两条规则直接决定对话质量：
 *   · 窗口判错 → 压缩时机错（判小了白压缩、判大了上游 400）
 *   · max_tokens 判错 → 显式值超过上游上限 400，低于真实值**制造**截断
 */
import { describe, expect, it } from "vitest";
import { resolveContextWindow, resolveMaxOutput } from "../../packages/mobile-host/src/modelLimits.ts";

const base = { llm: { model: "unknown-model" } } as const;

describe("上下文窗口", () => {
  it("设置里显式给了就用它", () => {
    expect(resolveContextWindow({ ...base, contextWindow: 65_536 })).toBe(65_536);
  });

  it("供应商模型声明的窗口优先于名字推断", () => {
    expect(
      resolveContextWindow({
        ...base,
        llm: {
          model: "custom-x",
          activeProviderId: "p1",
          providers: [{ id: "p1", name: "p", baseUrl: "https://x", apiFormat: "openai", apiKey: "", models: [{ id: "custom-x", contextWindow: 4_000_000 }] }],
        },
      }),
    ).toBe(4_000_000);
  });

  it("都没有时按名字推断，未知保守 32k", () => {
    expect(resolveContextWindow({ ...base })).toBe(32_000);
  });
});

describe("max_tokens", () => {
  it("只认显式设置", () => {
    expect(resolveMaxOutput({ ...base, maxOutputTokens: 8192 })).toBe(8192);
  });

  it("供应商模型显式声明的输出上限直接用", () => {
    expect(
      resolveMaxOutput({
        ...base,
        llm: {
          model: "m1",
          activeProviderId: "p1",
          providers: [{ id: "p1", name: "p", baseUrl: "https://x", apiFormat: "openai", apiKey: "", models: [{ id: "m1", maxOutputTokens: 64_000 }] }],
        },
      }),
    ).toBe(64_000);
  });

  it("未知返回 undefined（不传字段，避免低于上游默认值制造截断）", () => {
    expect(resolveMaxOutput({ ...base })).toBeUndefined();
  });

  it("能力表里推断出的输出上限**不**当作 max_tokens（否则可能低于上游真实值）", () => {
    // gpt-5 在内置表里有 maxOut，但用户没显式声明、供应商也没声明
    expect(resolveMaxOutput({ llm: { model: "gpt-5" } })).toBeUndefined();
  });
});
