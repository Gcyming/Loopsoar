/**
 * 环形缓冲：溢出后必须**接近满载**，不能塌缩成一个提示符。
 *
 * 曾经的真实故障：逐块丢弃的策略下，一块占满预算的输出 + 一个提示符，
 * 会把大块整块丢掉、只留提示符——用户看到的回滚历史只剩 49 个字符。
 * 这条测试锁住"输出多少，缓冲就留多少（到上限为止）"。
 */
import { describe, expect, it } from "vitest";
import { ShellTerminalManager } from "../../packages/mobile-host/src/shellTerminal.ts";

const RING_BYTES = 96 * 1024;

function makeManager(): ShellTerminalManager {
  return new ShellTerminalManager({
    rootDir: process.cwd(),
    env: {},
    createEngine: ({ onOutput }) => ({
      run: async () => {
        // 一次命令吐出 4 倍预算的输出（分成 40 块，模拟真实 stdout 分块）
        const line = "x".repeat(80) + "\n";
        for (let i = 0; i < 40; i += 1) onOutput(line.repeat(120));
        return { code: 0 };
      },
      prompt: () => "$ ",
      cwd: () => process.cwd(),
      complete: () => [],
      dispose: () => {},
    }),
  });
}

describe("环形缓冲", () => {
  it("大量输出后缓冲接近满载（不塌缩）", async () => {
    const manager = makeManager();
    const info = await manager.start({ sessionId: "s1" });
    manager.input(info.terminalId, "spam\r");
    // 等微任务把输出冲进缓冲
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    const history = manager.history(info.terminalId);
    // 至少保留 80% 预算：塌缩 bug 时这里只剩几十字节
    expect(history.length).toBeGreaterThan(RING_BYTES * 0.8);
    // 也不能无限增长
    expect(history.length).toBeLessThanOrEqual(RING_BYTES + 64);
    manager.dispose();
  });

  it("小块提示符不会把已有输出挤掉", async () => {
    const manager = makeManager();
    const info = await manager.start({ sessionId: "s1" });
    manager.input(info.terminalId, "spam\r");
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    const before = manager.history(info.terminalId).length;
    // 再敲几个字符（回显 + 提示符都是小块）
    manager.input(info.terminalId, "abc");
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    const after = manager.history(info.terminalId).length;
    // 输出仍在：长度不会掉到只剩回显
    expect(after).toBeGreaterThanOrEqual(before - 8);
    expect(after).toBeGreaterThan(RING_BYTES * 0.8);
    manager.dispose();
  });
});
