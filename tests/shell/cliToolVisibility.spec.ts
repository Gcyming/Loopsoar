/**
 * 文本模式的工具可见性守卫。
 *
 * 背景：ACP 之外（Hermes/Codex/Gemini 与 opencode 的回退模式）工具事件只有名字，
 * 没有 id 与结果；渲染层要求 toolCallId + toolName 才建节点，
 * 所以壳层必须自己补 id 并立刻落定（CLI 不会回报结果，挂着「运行中」会永远转圈）。
 * 这条守卫防的就是「工具在界面上完全不可见」再次回来。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("文本模式工具可见性守卫", () => {
  it("工具开始与结果都带 toolCallId（不是空 content）", () => {
    const text = read("packages/shell/src/main/domains/chatExternal.ts");
    expect(text).toContain("cliToolId")
    expect(text).toContain("toolCallId: cliToolId")
    expect(text).toContain("toolName: event.name")
  })

  it("工具节点立刻落定（CLI 不回报结果）", () => {
    const text = read("packages/shell/src/main/domains/chatExternal.ts");
    expect(text).toContain("result: { ok: true, content: \"\" }")
  })
})
