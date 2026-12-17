/**
 * ACP 支持表：哪些 CLI 能走协议层。
 *
 * 实测依据（两台 CLI 都真跑过）：
 *   opencode acp            → agent_thought_chunk ×8 / agent_message_chunk ×2 / tool_call
 *   hermes acp --accept-hooks → agent_thought_chunk ×15 / agent_message_chunk ×8 / tool_call + update
 * 两者是同一套 session/update 通知 —— ACP 是协议，不是某家的私有格式。
 */
import { describe, expect, it } from "vitest";
import { acpCommandFor } from "../../packages/core/src/externalCli/acp.ts";

describe("ACP 支持表", () => {
  it("opencode → acp", () => {
    expect(acpCommandFor("opencode")?.args).toEqual(["acp"])
  })

  it("hermes → acp --accept-hooks（无 TTY 时不能等 hook 确认）", () => {
    expect(acpCommandFor("hermes")?.args).toEqual(["acp", "--accept-hooks"])
  })

  it("没有 ACP 的 CLI 返回 null（自动落回文本模式）", () => {
    expect(acpCommandFor("codex")).toBeNull()
    expect(acpCommandFor("gemini")).toBeNull()
    expect(acpCommandFor("claude")).toBeNull()
    expect(acpCommandFor("custom")).toBeNull()
  })
})
