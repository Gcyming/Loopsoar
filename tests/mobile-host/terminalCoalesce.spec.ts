/**
 * 内置 shell 的输出合并与环形缓冲。
 *
 * 回归背景：命令输出是高频小块（一条构建命令几千块），每块都走一遍"归一化 + 追加 + emit"
 * 会把主线程切碎。现在按微任务合并。这条测试锁两件事：
 *   1. 同一 tick 内的多块输出合并成一次 emit；
 *   **2. 顺序不能乱**——回显/提示符这类片段必须先冲掉积压（否则提示符插到输出中间）。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ShellTerminalManager } from "../../packages/mobile-host/src/shellTerminal.ts";

let dir: string;
let emitted: string[];

beforeEach(() => {
  dir = process.cwd();
  emitted = [];
});

afterEach(() => {
  emitted = [];
});

function makeManager(onRun?: (line: string, out: (text: string) => void) => Promise<{ code: number }>) {
  const manager = new ShellTerminalManager({
    rootDir: dir,
    env: {},
    createEngine: ({ onOutput }) => ({
      run: async (line: string) => {
        if (onRun) return onRun(line, onOutput);
        return { code: 0 };
      },
      prompt: () => "$ ",
      cwd: () => dir,
      complete: () => [],
      dispose: () => {},
    }),
  });
  manager.onEvent((event) => {
    if (event.type === "data") emitted.push(event.data);
  });
  return manager;
}

describe("输出合并", () => {
  it("同一 tick 的多块输出合并成一次 emit", async () => {
    let out: ((text: string) => void) | null = null;
    const manager = makeManager(async (line, emit) => {
      out = emit;
      return { code: 0 };
    });
    const info = await manager.start({ sessionId: "s1" });
    emitted = [];

    manager.input(info.terminalId, "run\r");
    // 等 submit 进入 run（回车那一刻会同步回显一行，先把它清掉再测合并）
    await Promise.resolve();
    emitted = [];
    out!("a");
    out!("b");
    out!("c");
    // 微任务前还没发：三块都还在队列里
    const beforeMicrotask = emitted.length;
    await Promise.resolve();
    await Promise.resolve();

    // 合并后：一次 data 帧，内容是 abc
    expect(beforeMicrotask).toBe(0);
    expect(emitted.some((text) => text === "abc")).toBe(true);
  });

  it("回显先冲积压：提示符不会插到输出中间", async () => {
    let out: ((text: string) => void) | null = null;
    const manager = makeManager(async (line, emit) => {
      out = emit;
      return { code: 0 };
    });
    const info = await manager.start({ sessionId: "s1" });
    emitted = [];

    manager.input(info.terminalId, "run\r");
    await Promise.resolve();
    out!("tail-output");
    // 立刻再敲一个键（回显）——它必须先冲掉 tail-output
    manager.input(info.terminalId, "x");
    const joined = emitted.join("");
    expect(joined.indexOf("tail-output")).toBeGreaterThanOrEqual(0);
    expect(joined.indexOf("tail-output")).toBeLessThan(joined.lastIndexOf("x"));
  });

  it("history() 先 flush 积压，否则最近的输出会「没保存」", async () => {
    let out: ((text: string) => void) | null = null;
    const manager = makeManager(async (line, emit) => {
      out = emit;
      return { code: 0 };
    });
    const info = await manager.start({ sessionId: "s1" });
    manager.input(info.terminalId, "run\r");
    await Promise.resolve();
    out!("recent-line");
    // 不 await 微任务：history 内部必须先自己冲掉
    expect(manager.history(info.terminalId)).toContain("recent-line");
  });
});
