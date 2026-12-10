/**
 * 会话级模型覆盖 + 本地限流。
 *
 * 两个真机反馈：
 *   · 在一个会话里换模型，另一个会话的模型也跟着变（全局只有一份 llm.model）；
 *   · 免费层模型 RPM 很小，连发几轮就被 429 打断。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionMetaStore } from "../../packages/mobile-host/src/sessionMeta.ts";
import { createRateLimiter } from "../../packages/mobile-host/src/rateLimit.ts";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-model-"));
}

describe("会话级模型覆盖", () => {
  it("默认没有覆盖（跟随全局）", () => {
    const store = new SessionMetaStore(tempDir());
    expect(store.get("s1").modelOverride).toBeUndefined();
  });

  it("只改一个会话，不影响另一个", () => {
    const store = new SessionMetaStore(tempDir());
    store.patchModelOverride("s1", { providerId: "p1", model: "cheap" });
    store.patchModelOverride("s2", { providerId: "p2", model: "smart" });
    expect(store.get("s1").modelOverride).toEqual({ providerId: "p1", model: "cheap" });
    expect(store.get("s2").modelOverride).toEqual({ providerId: "p2", model: "smart" });
  });

  it("null 清除单个字段，其它字段保留", () => {
    const store = new SessionMetaStore(tempDir());
    store.patchModelOverride("s1", { providerId: "p1", model: "cheap", effort: "high" });
    store.patchModelOverride("s1", { effort: null });
    expect(store.get("s1").modelOverride).toEqual({ providerId: "p1", model: "cheap" });
  });

  it("清空全部字段后覆盖消失（回到跟随全局）", () => {
    const store = new SessionMetaStore(tempDir());
    store.patchModelOverride("s1", { model: "cheap" });
    store.patchModelOverride("s1", { model: null });
    expect(store.get("s1").modelOverride).toBeUndefined();
  });

  it("落盘后重开仍在（不是只活一次）", () => {
    const dir = tempDir();
    new SessionMetaStore(dir).patchModelOverride("s1", { model: "cheap" });
    expect(new SessionMetaStore(dir).get("s1").modelOverride).toEqual({ model: "cheap" });
  });
});

describe("本地限流", () => {
  it("rpm 为空时不排队", async () => {
    const limiter = createRateLimiter(null);
    expect(limiter.limit()).toBe(0);
    const start = Date.now();
    for (let i = 0; i < 10; i += 1) await limiter.acquire();
    expect(Date.now() - start).toBeLessThan(50);
  });

  it("窗口内超出上限会等待，但最终都放行", async () => {
    // 窗口 120ms、上限 2：第 3 次必须等第 1 次滑出窗口
    const limiter = createRateLimiter(2, 120);
    const stamps: number[] = [];
    const start = Date.now();
    for (let i = 0; i < 3; i += 1) {
      await limiter.acquire();
      stamps.push(Date.now() - start);
    }
    expect(stamps).toHaveLength(3);
    // 第三次被推到 ~120ms 之后
    expect(stamps[2] as number).toBeGreaterThanOrEqual(100);
  });

  it("中止时立刻抛出，不把停止按钮拖住", async () => {
    const limiter = createRateLimiter(1, 5000);
    await limiter.acquire();
    const controller = new AbortController();
    const pending = limiter.acquire(controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow();
  });
});
