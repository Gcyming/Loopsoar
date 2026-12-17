/**
 * 推理档位：跨家白名单与「切换供应方自动跟进」。
 *
 * 实测依据：
 *   claude --help → --effort (low, medium, high, xhigh, max)
 *   hermes --help → --reasoning (none, minimal, low, medium, high, xhigh, max, ultra)
 *   opencode      → -m x/y#high 回 "Variant unavailable"，所以不传档位
 * 传一个 CLI 不认识的值会让整轮失败（hermes 实测 invalid_params），所以必须白名单。
 */
import { describe, expect, it } from "vitest";
import { cliEffortOptions, normalizeCliEffort } from "../../packages/contracts/src/cliEffort.ts";
import { buildExternalCliCommand } from "../../packages/core/src/externalCli/args.ts";

describe("档位白名单", () => {
  it("各家取值与 --help 一致", () => {
    expect(cliEffortOptions("claude")).toEqual(["low", "medium", "high", "xhigh", "max"])
    expect(cliEffortOptions("hermes")).toContain("ultra")
    expect(cliEffortOptions("opencode")).toEqual([])
  })

  it("不认识的值被丢弃（不透传）", () => {
    expect(normalizeCliEffort("hermes", "bogus")).toBeNull()
    expect(normalizeCliEffort("claude", "ultra")).toBeNull()
    expect(normalizeCliEffort("hermes", " ultra ".trim())).toBe("ultra")
  })

  it("不支持档位的 CLI 恒为 null", () => {
    expect(normalizeCliEffort("opencode", "high")).toBeNull()
  })
})

describe("档位参数拼装", () => {
  it("hermes 用 --reasoning", () => {
    const cmd = buildExternalCliCommand({ kind: "hermes", cwd: "/x", prompt: "hi", reasoningEffort: "high" })
    expect(cmd.args).toContain("--reasoning")
    expect(cmd.args[cmd.args.indexOf("--reasoning") + 1]).toBe("high")
  })

  it("claude 用 --effort", () => {
    const cmd = buildExternalCliCommand({ kind: "claude", cwd: "/x", prompt: "hi", reasoningEffort: "max" })
    expect(cmd.args).toContain("--effort")
  })

  it("opencode 不拼档位（会 Variant unavailable）", () => {
    const cmd = buildExternalCliCommand({ kind: "opencode", cwd: "/x", prompt: "hi", reasoningEffort: "high", model: "opencode/big-pickle" })
    expect(cmd.args.join(" ")).not.toContain("#high")
    expect(cmd.args[cmd.args.indexOf("-m") + 1]).toBe("opencode/big-pickle")
  })
})
