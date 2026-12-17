/**
 * 免费模型识别（单一产地：contracts）。
 *
 * 各家写法不统一，这是实测到的真实样本：
 *   opencode/hy4-flash-free · OpenCode API / Muse Ember 1.1 Free · SubQ Savant 1.4 (FREE)
 * 菜单要标「免费」并把它们排到前面，否则用户得一个一个自己看。
 */
import { describe, expect, it } from "vitest";
import { isFreeModel } from "../../packages/contracts/src/cliEffort.ts";

describe("免费模型判定", () => {
  it("id 里的 -free 后缀", () => {
    expect(isFreeModel("opencode/hy4-flash-free")).toBe(true);
    expect(isFreeModel("deepseek-v4.1-flash-free")).toBe(true);
  });

  it("展示名里的 Free / (FREE) / 免费", () => {
    expect(isFreeModel("x", "OpenCode API / Muse Ember 1.1 Free")).toBe(true);
    expect(isFreeModel("x", "SubQ Savant 1.4 (FREE)")).toBe(true);
    expect(isFreeModel("x", "免费版")).toBe(true);
  });

  it("普通模型不算免费", () => {
    expect(isFreeModel("opencode/big-pickle")).toBe(false);
    expect(isFreeModel("x", "DeepSeek V4 Pro")).toBe(false);
    expect(isFreeModel("x", "freemium plan")).toBe(false);
  });
});
