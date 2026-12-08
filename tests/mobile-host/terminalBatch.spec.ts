/**
 * 终端性能：WS 数据合批 + 宿主输出合并。
 *
 * 这两层都是"把高频小块合成低频大块"，属于纯时序行为，用假 socket 与假时钟就能测。
 * 不测的话最典型的回归是"合批把顺序搞乱了"——输出在提示符之后到达，或退出帧抢在尾行前面。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebSocket } from "ws";
import { attachTerminalSocket } from "../../packages/mobile-host/src/terminalBridge.ts";
import type { TerminalBackend, TerminalBackendEvent } from "../../packages/mobile-host/src/terminalBackend.ts";

/** 假 socket：记录发出的帧文本。 */
function fakeSocket(): { socket: WebSocket; frames: string[]; readyState: number } {
  const frames: string[] = [];
  const holder = {
    readyState: 1,
    send: (text: string) => frames.push(text),
    on: () => holder,
    off: () => holder,
  };
  return { socket: holder as unknown as WebSocket, frames, readyState: 1 };
}

/** 假后端：可以手动 emit 事件。 */
function fakeBackend(): {
  backend: TerminalBackend;
  emit: (event: TerminalBackendEvent) => void;
} {
  let listener: ((event: TerminalBackendEvent) => void) | null = null;
  const backend = {
    start: async () => ({}) as never,
    input: () => ({ accepted: true }),
    resize: () => ({ applied: true, cols: 80, rows: 24 }),
    close: () => {},
    closeSession: () => 0,
    history: () => "",
    list: () => [],
    listBySession: () => [],
    onEvent: (fn: (event: TerminalBackendEvent) => void) => {
      listener = fn;
      return () => {
        listener = null;
      };
    },
    dispose: () => {},
  } as unknown as TerminalBackend;
  return { backend, emit: (event) => listener?.(event) };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("WS 数据合批", () => {
  it("同一窗口内的多块输出合并成一帧", () => {
    const { socket, frames } = fakeSocket();
    const { backend, emit } = fakeBackend();
    attachTerminalSocket(socket, backend);

    emit({ type: "data", terminalId: "t1", data: "a" });
    emit({ type: "data", terminalId: "t1", data: "b" });
    emit({ type: "data", terminalId: "t1", data: "c" });
    // 窗口没过：一帧都没发
    expect(frames.length).toBe(0);

    vi.advanceTimersByTime(20);
    expect(frames.length).toBe(1);
    expect(frames[0]).toContain('"data":"abc"');
  });

  it("不同终端各自成帧（前端要按 terminalId 分发）", () => {
    const { socket, frames } = fakeSocket();
    const { backend, emit } = fakeBackend();
    attachTerminalSocket(socket, backend);

    emit({ type: "data", terminalId: "t1", data: "x" });
    emit({ type: "data", terminalId: "t2", data: "y" });
    vi.advanceTimersByTime(20);

    expect(frames.length).toBe(2);
    expect(frames.join("\n")).toContain('"terminalId":"t1"');
    expect(frames.join("\n")).toContain('"terminalId":"t2"');
  });

  it("控制帧先 flush 再发（exit 不能抢在尾行前面）", () => {
    const { socket, frames } = fakeSocket();
    const { backend, emit } = fakeBackend();
    attachTerminalSocket(socket, backend);

    emit({ type: "data", terminalId: "t1", data: "tail" });
    emit({ type: "exit", terminalId: "t1", code: 0, signal: null });

    // 数据先出（且已落地），退出帧在后
    expect(frames.length).toBe(2);
    expect(frames[0]).toContain('"data":"tail"');
    expect(frames[1]).toContain('"type":"terminal.exit"');
  });

  it("积压超过阈值立即发出，不等窗口", () => {
    const { socket, frames } = fakeSocket();
    const { backend, emit } = fakeBackend();
    attachTerminalSocket(socket, backend);

    const big = "x".repeat(40 * 1024);
    emit({ type: "data", terminalId: "t1", data: big });
    expect(frames.length).toBe(1);
  });
});
