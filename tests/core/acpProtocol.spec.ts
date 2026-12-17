/**
 * ACP（Agent Client Protocol）客户端逻辑：帧编解码与更新映射。
 *
 * 这层是「思考历程 + 工具进程 + 逐字流」的来源：opencode 的 CLI 文本模式只在结尾吐一个整段，
 * 而 ACP 用 agent_thought_chunk / agent_message_chunk / tool_call(_update) 逐条推。
 */
import { describe, expect, it } from "vitest";
import {
  chooseAcpPermissionReply,
  encodeAcpRequest,
  mapAcpUpdate,
  parseAcpLine,
  readAcpPromptResult,
  readAcpSessionId,
} from "../../packages/core/src/externalCli/acp.ts";

describe("ACP 帧", () => {
  it("请求编码为单行 JSON + 换行", () => {
    const line = encodeAcpRequest({ jsonrpc: "2.0", id: 3, method: "session/new", params: { cwd: "/x" } })
    expect(line.endsWith("\n")).toBe(true)
    expect(JSON.parse(line.trim()).method).toBe("session/new")
  })

  it("响应 / 通知 / agent 请求 三类入站能分开", () => {
    expect(parseAcpLine(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { sessionId: "s1" } }))?.kind).toBe("response")
    expect(parseAcpLine(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {} }))?.kind).toBe("notification")
    expect(parseAcpLine(JSON.stringify({ jsonrpc: "2.0", id: 9, method: "session/request_permission", params: {} }))?.kind).toBe("request")
  })

  it("脏行不抛错，返回 invalid 或 null", () => {
    expect(parseAcpLine("not json")).toEqual({ kind: "invalid", raw: "not json" })
    expect(parseAcpLine("   ")).toBeNull()
  })
})

describe("ACP 更新映射", () => {
  it("思考增量 → reasoning（这就是思考历程的来源）", () => {
    const events = mapAcpUpdate({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "想一想" } })
    expect(events).toEqual([{ type: "reasoning", text: "想一想" }])
  })

  it("正文增量 → text（逐字流，不是一个整段）", () => {
    const events = mapAcpUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "闭包" } })
    expect(events).toEqual([{ type: "text", text: "闭包" }])
  })

  it("tool_call 带 id / 名称 / 状态 / 入参", () => {
    const [event] = mapAcpUpdate({ sessionUpdate: "tool_call", toolCallId: "c1", title: "glob", status: "pending", rawInput: { pattern: "*.json" } })
    expect(event.type).toBe("tool_call")
    expect(event.id).toBe("c1")
    expect(event.status).toBe("pending")
  })

  it("tool_call_update 收集正文块", () => {
    const [event] = mapAcpUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "c1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "找到了 3 个" } }],
    })
    expect(event).toMatchObject({ type: "tool_update", id: "c1", status: "completed" })
    expect(event.content).toBe("找到了 3 个")
  })

  it("usage_update → 上下文占用", () => {
    const [event] = mapAcpUpdate({ sessionUpdate: "usage_update", used: 5083, size: 200000 })
    expect(event).toMatchObject({ type: "progress", context: { used: 5083, cap: 200000 } })
  })

  it("未知更新被忽略（协议会扩展）", () => {
    expect(mapAcpUpdate({ sessionUpdate: "config_option_update" })).toEqual([])
  })
})

describe("ACP 结果解析", () => {
  it("读会话 id", () => {
    expect(readAcpSessionId({ sessionId: "ses_x" })).toBe("ses_x")
    expect(readAcpSessionId({})).toBe("")
  })

  it("读结束原因与用量（含 thoughtTokens）", () => {
    const meta = readAcpPromptResult({ stopReason: "end_turn", usage: { inputTokens: 152, outputTokens: 3, thoughtTokens: 32, totalTokens: 5915 } })
    expect(meta.stopText).toBe("完成")
    expect(meta.usage.totalTokens).toBe(5915)
    expect(meta.usage.thoughtTokens).toBe(32)
  })

  it("权限询问默认挑 allow 选项（用户在菜单里已接受它的权限模型）", () => {
    const reply = chooseAcpPermissionReply({
      options: [
        { optionId: "reject", kind: "reject_once" },
        { optionId: "allow-always", kind: "allow_always" },
      ],
    })
    expect(reply?.optionId).toBe("allow-always")
  })
})
