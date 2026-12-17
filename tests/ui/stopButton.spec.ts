/**
 * 停止键可用的前提：busy 不能被「补推快照」降级。
 *
 * 真实故障（用户截图）：界面写着「正在输出…69s」，右下角却是纸飞机（发送）而不是方块（停止）。
 * 于是点下去只是发空消息 —— 看起来就是「中断按键没用」。
 * 根因：chat:running 是渲染器重载后的**补推**通道，快照可能比真实状态旧半拍，
 * 它一 setBusy(false)，主按钮就退回发送态。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("停止键可用性守卫", () => {
  it("chat:running 补推只提升 busy，绝不降级", () => {
    const text = read("packages/ui/src/useChatStreamEvents.ts")
    const at = text.indexOf('api.on("chat:running"');
    expect(at).toBeGreaterThan(-1)
    const block = text.slice(at, at + 900)
    expect(block).not.toContain("setBusy(Boolean(")
    expect(block).toContain("setBusy(true)")
  })

  it("还有消息在 streaming 时，App 会把 busy 提回 true（不变量兜底）", () => {
    const app = read("packages/ui/src/App.tsx")
    expect(app).toContain("hasStreamingMessage")
    expect(app).toContain("if (hasStreamingMessage && !busy) setBusy(true)")
  })

  it("外部 CLI 轮次的气泡写它自己的名字与模型（不是供应商那条配置）", () => {
    const actions = read("packages/ui/src/useChatActions.ts")
    expect(actions).toContain("executor?.()?.provider")
    expect(actions).toContain("executor?.()?.model")
    const app = read("packages/ui/src/App.tsx")
    expect(app).toContain("executor: () =>")
  })
})
