/**
 * 命令接入：把用户粘的一条命令解析成「可执行文件 + 参数 + 预设」。
 *
 * 这条路补的正是自动探测的短板：探测只认预设表里的六家，而用户手上还有
 * aider / goose / 自己写的脚本 / npx 跑的 / 装在非 PATH 位置的。
 * 关键约定：命令行**只做 argv 切分，绝不交给 shell 执行**。
 */
import { describe, expect, it } from "vitest";
import { parseConnectCommand } from "../../packages/core/src/externalCli/connect.ts";

describe("命令接入解析", () => {
  it("认得出预设就套预设（hermes → ACP 传输）", () => {
    const r = parseConnectCommand("hermes acp --accept-hooks")
    expect(r.result?.kind).toBe("hermes")
    expect(r.result?.transport).toBe("acp")
    expect(r.result?.name).toBe("Hermes Agent")
    expect(r.result?.id).toBe("hermes-cli")
  })

  it("opencode 同样走 ACP", () => {
    expect(parseConnectCommand("opencode acp").result?.transport).toBe("acp")
  })

  it("认不出就当自定义命令，且保留 {prompt} 的位置", () => {
    const r = parseConnectCommand("npx -y some-agent {prompt}")
    expect(r.result?.kind).toBe("custom")
    expect(r.result?.args).toEqual(["-y", "some-agent", "{prompt}"])
  })

  it("自定义命令没写占位符时自动补在最末", () => {
    expect(parseConnectCommand("mycli --flag").result?.args).toEqual(["--flag", "{prompt}"])
  })

  it("绝对路径（带空格引号）能正确切分", () => {
    const r = parseConnectCommand('"C:/Program Files/tool/my cli.cmd" --run')
    expect(r.result?.bin).toBe("C:/Program Files/tool/my cli.cmd")
    expect(r.result?.args).toEqual(["--run", "{prompt}"])
  })

  it("id 不会出现 -cli-cli", () => {
    expect(parseConnectCommand("my-cli").result?.id).toBe("my-cli")
  })

  it("空命令报错而不是建个空档案", () => {
    expect(parseConnectCommand("   ").ok).toBe(false)
  })
})
