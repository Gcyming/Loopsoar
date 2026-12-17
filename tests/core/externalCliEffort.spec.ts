/**
 * 外部 CLI 的两个「看不见」的开关：思考块与推理档位。
 *
 * 现场：切到 OpenCode 后没有思考历程。根因不是解析错 —— opencode run 默认**不输出**
 * 思考块，必须显式给 --thinking。而档位不能走 `-m provider/model#high`：
 * 实测该模型回 "Variant unavailable"，整轮直接失败，所以宁可忽略也不硬塞。
 */
import { describe, expect, it } from "vitest";
import { buildExternalCliCommand } from "../../packages/core/src/externalCli/args.ts";

const base = { cwd: "/repo", prompt: "hi" } as const

describe("外部 CLI 参数：思考与档位", () => {
  it("opencode 一律带 --thinking（否则完全没有 reasoning 事件）", () => {
    const cmd = buildExternalCliCommand({ ...base, kind: "opencode", model: "opencode/big-pickle" })
    expect(cmd.args).toContain("--thinking")
    expect(cmd.args).toContain("--format")
  })

  it("opencode 不把档位拼进 -m（会 Variant unavailable 直接失败）", () => {
    const cmd = buildExternalCliCommand({ ...base, kind: "opencode", model: "opencode/big-pickle", reasoningEffort: "high" })
    const modelArg = cmd.args[cmd.args.indexOf("-m") + 1]
    expect(modelArg).toBe("opencode/big-pickle")
  })

  it("claude 把档位翻成 --effort（它自己就认 low/medium/high/xhigh/max）", () => {
    const cmd = buildExternalCliCommand({ ...base, kind: "claude", reasoningEffort: "max" })
    expect(cmd.args).toContain("--effort")
    expect(cmd.args[cmd.args.indexOf("--effort") + 1]).toBe("max")
  })

  it("不认识的档位值不传给 claude（传错会让整轮失败）", () => {
    const cmd = buildExternalCliCommand({ ...base, kind: "claude", reasoningEffort: "ultra" })
    expect(cmd.args).not.toContain("--effort")
  })

  it("不支持档位的 CLI 直接忽略，不报错", () => {
    const cmd = buildExternalCliCommand({ ...base, kind: "gemini", reasoningEffort: "high" })
    expect(cmd.args).not.toContain("--effort")
    expect(cmd.args.join(" ")).not.toContain("high")
  })
})
