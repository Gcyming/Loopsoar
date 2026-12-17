/**
 * 未知 CLI 的模型发现（这是「刚下载的 CLI 显示不出模型」的正面回答）。
 *
 * 只认形状不认语义：每行一个标识符，跳过表头与说明文字。
 * 宁可多列可疑项，也不要空白 —— 空白对用户等于「用不了」。
 */
import { describe, expect, it } from "vitest";
import { genericModelCommands, parseGenericModels } from "../../packages/core/src/externalCli/models.ts";

describe("通用模型清单解析", () => {
  it("每行一个标识符（含 provider/ 前缀）", () => {
    const models = parseGenericModels(["openai/gpt-5", "anthropic/claude-x"].join("\n"))
    expect(models.map((m) => m.id)).toEqual(["openai/gpt-5", "anthropic/claude-x"])
  })

  it("跳过表头与说明文字（带空格的行）", () => {
    const models = parseGenericModels(["Available models:", "gpt-5", "请选择一个模型", "o3"].join("\n"))
    expect(models.map((m) => m.id)).toEqual(["gpt-5", "o3"])
  })

  it("去重，并拆出 group", () => {
    const models = parseGenericModels(["a/x", "a/x", "b/y"].join("\n"))
    expect(models).toHaveLength(2)
    expect(models[0]?.group).toBe("a")
  })

  it("空输出返回空数组（调用方据此回退默认模型）", () => {
    expect(parseGenericModels("")).toEqual([])
    expect(parseGenericModels("   \n\n  ")).toEqual([])
  })

  it("候选命令覆盖常见写法", () => {
    const cmds = genericModelCommands().map((args) => args.join(" "))
    expect(cmds).toContain("models")
    expect(cmds).toContain("model list")
    expect(cmds).toContain("--list-models")
  })
})
