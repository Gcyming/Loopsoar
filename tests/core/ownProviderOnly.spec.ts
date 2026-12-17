/**
 * 硬约束：一个 CLI 的模型池只能装它自己的 provider。
 *
 * 用户明确要求：「严格按照对应提供方的上游数据对对应模型池进行数据填充，
 * 严厉禁止再次出现这种到处乱串的情况」。
 * 实测背景：opencode 的 ACP 返回 395 条（它自己只有 13 条，其余来自 openrouter/agnes/sensenova），
 * openrouter 那 340 条不是 opencode 的模型池。
 */
import { describe, expect, it } from "vitest";
import { filterOwnModels } from "../../packages/core/src/externalCli/models.ts";

describe("模型池只装自己的 provider", () => {
  it("opencode 只收 opencode/ 前缀", () => {
    const all = [
      { id: "opencode/big-pickle" },
      { id: "openrouter/nvidia/nemotron" },
      { id: "agnes/agnes-3.0-flash" },
      { id: "opencode-go/hy4-flash" },
    ];
    const own = filterOwnModels(all, ["opencode"]);
    expect(own.map((m) => m.id)).toEqual(["opencode/big-pickle"]);
  });

  it("允许清单为空时返回空（宁可少列，也不乱串）", () => {
    expect(filterOwnModels([{ id: "a/b" }], [])).toEqual([]);
  });

  it("大小写不敏感", () => {
    expect(filterOwnModels([{ id: "OpenCode/X" }], ["opencode"])).toHaveLength(1);
  });
});
