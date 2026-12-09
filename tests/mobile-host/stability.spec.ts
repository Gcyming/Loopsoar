/**
 * 失败重连次数设置 + 死连接清扫。
 *
 * 背景：移动端曾把 maxRetries 硬写成 0（"不让用户干等"），但手机网络的瞬时故障是常态，
 * 0 次重试等于把每次抖动都变成"这一轮失败"——用户看到的就是"做着做着就报错"。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_RETRY_LIMIT, resolveRetryLimit } from "../../packages/mobile-host/src/settings.ts";
import { startSocketHeartbeat } from "../../packages/mobile-host/src/socketHeartbeat.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

describe("重连次数", () => {
  it("默认 3 次（与 core 缺省一致）", () => {
    expect(DEFAULT_RETRY_LIMIT).toBe(3);
    expect(resolveRetryLimit(null)).toBe(3);
    expect(resolveRetryLimit(undefined)).toBe(3);
  });

  it("设置值夹在 0–8", () => {
    expect(resolveRetryLimit(5)).toBe(5);
    expect(resolveRetryLimit(0)).toBe(0);
    expect(resolveRetryLimit(99)).toBe(8);
    expect(resolveRetryLimit(-3)).toBe(0);
  });

  it("客户端构造不再硬写 0（否则等于关掉重试）", () => {
    const settings = fs.readFileSync("packages/mobile-host/src/settings.ts", "utf8");
    expect(settings).toContain("maxRetries: resolveRetryLimit(current.retryLimit)");
    expect(settings).not.toContain("maxRetries: 0,");
  });
});

describe("死连接清扫", () => {
  it("两个心跳周期没有任何客户端帧 → terminate", () => {
    vi.useFakeTimers();
    const terminated: string[] = [];
    const sockets = new Set<any>();
    const dead = { terminate: () => terminated.push("dead") };
    sockets.add(dead);
    const heartbeat = startSocketHeartbeat(sockets, { intervalMs: 1000, idleLimit: 2 });
    vi.advanceTimersByTime(2500);
    expect(terminated).toEqual(["dead"]);
    expect(sockets.has(dead)).toBe(false);
    heartbeat.stop();
  });

  it("持续有心跳的活连接不会被清掉", () => {
    vi.useFakeTimers();
    const terminated: string[] = [];
    const sockets = new Set<any>();
    const alive = { terminate: () => terminated.push("alive") };
    sockets.add(alive);
    const heartbeat = startSocketHeartbeat(sockets, { intervalMs: 1000, idleLimit: 2 });
    for (let i = 0; i < 6; i += 1) {
      vi.advanceTimersByTime(900);
      heartbeat.touch(alive);
    }
    expect(terminated).toEqual([]);
    heartbeat.stop();
  });
});
