/**
 * 外部 CLI 的模型枚举与交接上下文（纯逻辑）。
 *
 * 这两块是「换执行者后它还知道该做什么」的全部机制：
 *   · 模型枚举：让菜单能按智能体列出它自己可用的模型；
 *   · 交接上下文：首次把对话交给外部 CLI 时，把最近的往来压缩着带过去。
 */
import { describe, expect, it } from "vitest";
import {
  buildHandoffBlock,
  defaultModelOption,
  parseClaudeModels,
  parseCodexModels,
  parseOpencodeModels,
  modelProbeCommand,
} from "../../packages/core/src/externalCli/index.ts";

describe("外部 CLI 模型枚举", () => {
  it("opencode models 输出解析成 provider/model 条目", () => {
    const models = parseOpencodeModels(["opencode/deepseek-v4-pro", "opencode/claude-sonnet-5", "", "noise line"].join("\n"));
    expect(models).toHaveLength(2);
    expect(models[0]).toEqual({ id: "opencode/deepseek-v4-pro", label: "deepseek-v4-pro", source: "probe", group: "opencode" });
  })

  it("opencode 的重复行去重", () => {
    expect(parseOpencodeModels("a/b\na/b")).toHaveLength(1)
  })

  it("claude 的别名映射来自 settings.json 的 env", () => {
    const models = parseClaudeModels({ ANTHROPIC_DEFAULT_OPUS_MODEL: "big-pickle[1M]" })
    const opus = models.find((m) => m.id === "opus")
    expect(opus?.label).toContain("big-pickle")
    expect(opus?.source).toBe("config")
    // 没映射到的别名仍然可用（source=builtin）
    expect(models.find((m) => m.id === "sonnet")?.source).toBe("builtin")
  })

  it("opencode 与 codex 都有本地可读的列模型命令", () => {
    expect(modelProbeCommand("opencode")).not.toBeNull()
    expect(modelProbeCommand("codex")?.args).toEqual(["debug", "models"])
    expect(modelProbeCommand("gemini")).toBeNull()
    expect(defaultModelOption("codex")[0]?.id).toBe("")
  })

  it("codex debug models 的 JSON 目录只保留可见模型并保留 slug/展示名", () => {
    const models = parseCodexModels(JSON.stringify({
      models: [
        { slug: "gpt-6-luna", display_name: "GPT-6 Luna", visibility: "list" },
        { slug: "hidden-model", display_name: "Hidden", visibility: "hide" },
        { slug: "gpt-5.6", display_name: "GPT-5.6" },
        { display_name: "缺 slug" },
      ],
    }))
    expect(models).toEqual([
      { id: "gpt-6-luna", label: "GPT-6 Luna", source: "probe", group: "codex" },
      { id: "gpt-5.6", label: "GPT-5.6", source: "probe", group: "codex" },
    ])
  })

  it("codex 目录 JSON 损坏时返回空清单，不抛错也不编造模型", () => {
    expect(parseCodexModels("{not-json")).toEqual([])
    expect(parseCodexModels(JSON.stringify({ nope: true }))).toEqual([])
  })
})

describe("交接上下文", () => {
  it("没有历史时不生成交接块", () => {
    expect(buildHandoffBlock([], { executorName: "OpenCode" })).toBe("")
  })

  it("带最近若干条 + 接手者名字 + 本轮任务标记", () => {
    const block = buildHandoffBlock(
      [
        { role: "user", text: "把 app.ts 的错误处理补全" },
        { role: "assistant", text: "已经补了 3 处，还剩 1 处" },
      ],
      { executorName: "OpenCode" },
    )
    expect(block).toContain("OpenCode")
    expect(block).toContain("把 app.ts 的错误处理补全")
    expect(block).toContain("还剩 1 处")
    expect(block).toContain("【本轮任务】")
  })

  it("超长历史只保留最近的部分（从最新往前累加）", () => {
    const history = Array.from({ length: 30 }, (_, i) => ({ role: "user" as const, text: `第 ${i} 条 `.repeat(20) }))
    const block = buildHandoffBlock(history, { maxMessages: 6, maxChars: 800 })
    expect(block).toContain("第 29 条")
    expect(block).not.toContain("第 0 条")
  })
})
