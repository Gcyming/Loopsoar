/**
 * 外部 CLI 的运行控制：中止必须立刻结算、长静默要有心跳。
 *
 * 这两个性质来自真实故障：切到外部 CLI 后
 *   · 停止键「半天没反应」（kill 之后仍 await 子进程 close，孙进程占着管道就永远不返回）；
 *   · 界面「一直没响应」（几十秒无输出，用户无法判断是否在跑）。
 */
import { describe, expect, it } from "vitest";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { runExternalCli } from "../../packages/shell/src/main/externalCliRunner.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ls-extcli-"));
const hang = path.join(tmp, "hang.mjs")
fs.writeFileSync(hang, "setInterval(() => {}, 1000);\n", "utf8")

describe("外部 CLI 运行控制", () => {
  it("abort 后立即结算，不等子进程退出", async () => {
    const controller = new AbortController()
    const started = Date.now()
    setTimeout(() => controller.abort(), 120)
    const result = await runExternalCli({
      kind: "custom",
      prompt: "x",
      cwd: tmp,
      bin: process.execPath,
      customArgs: [hang, "{prompt}"],
      signal: controller.signal,
      timeoutMs: 60_000,
      onEvent: () => {},
    })
    expect(result.aborted).toBe(true)
    expect(result.ok).toBe(false)
    // 关键断言：远小于 timeoutMs —— 说明是 abort 触发结算，而不是等到超时。
    expect(Date.now() - started).toBeLessThan(10_000)
  }, 30_000)
})

process.on("exit", () => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch {} })
