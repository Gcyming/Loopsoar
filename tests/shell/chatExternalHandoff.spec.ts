/**
 * 交接 prompt 的拼装规则：
 *   · 首次接管 → 前面挂交接上下文；
 *   · 已有外部 session（它在自己那边有上下文）→ 只发原始消息，不重复塞历史。
 * 这是「换了智能体之后它还知道要做什么」的关键一步。
 */
import { describe, expect, it } from "vitest";
import { buildPromptWithHandoff } from "../../packages/shell/src/main/domains/chatExternal.ts";

const agent = { id: "opencode-cli", name: "OpenCode", role: "执行任务", cliKind: "opencode" as const };
const history = [
  { role: "user" as const, text: "把 app.ts 的错误处理补全" },
  { role: "assistant" as const, text: "已补 3 处，还剩 1 处" },
];

describe("交接 prompt", () => {
  it("首次接管：历史被压成交接块放在最前", () => {
    const prompt = buildPromptWithHandoff({ agent, prompt: "继续", cwd: "/repo", history, sink: () => {} })
    expect(prompt).toContain("【交接上下文】")
    expect(prompt).toContain("OpenCode")
    expect(prompt).toContain("还剩 1 处")
    expect(prompt.trimEnd().endsWith("继续")).toBe(true)
  })

  it("没有历史时原样发送（不产生空洞的交接块）", () => {
    expect(buildPromptWithHandoff({ agent, prompt: "你好", cwd: "/repo", sink: () => {} })).toBe("你好")
  })

  it("已有外部 session：不重复塞历史（它自己的上下文是连续的）", () => {
    const prompt = buildPromptWithHandoff({
      agent,
      prompt: "继续",
      cwd: "/repo",
      history,
      resumeSessionId: "ses_123",
      sink: () => {},
    })
    expect(prompt).toBe("继续")
    expect(prompt).not.toContain("【交接上下文】")
  })
})
