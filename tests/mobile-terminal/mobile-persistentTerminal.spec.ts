/**
 * TerminalManager 本机真实集成测试（真 bash -i 管道模式）。
 * v1 无 PTY：验证持久会话、输入行尾、危险命令闸、退出码、history、并发上限、空闲回收。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { TerminalError, TerminalManager, type TerminalEvent } from "loopsoar-mobile-terminal";

let root: string;
let sub: string;
let manager: TerminalManager;

function waitFor(predicate: () => boolean, timeoutMs = 5_000, label = "condition"): Promise<void> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const tick = (): void => {
      if (predicate()) return resolve();
      if (Date.now() - startedAt > timeoutMs) return reject(new Error("waitFor 超时：" + label));
      setTimeout(tick, 20);
    };
    tick();
  });
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-term-")));
  sub = path.join(root, "sub");
  fs.mkdirSync(sub);
  manager = new TerminalManager({ rootDir: root, flushIntervalMs: 5, checkIntervalMs: 20 });
});

afterEach(() => {
  manager.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("持久终端（真 bash -i）", () => {
  it("start → ready，输入 echo 能收到输出", async () => {
    const chunks: string[] = [];
    manager.onEvent((e) => {
      if (e.type === "data") chunks.push(e.data);
    });
    const info = await manager.start({ sessionId: "s1" });
    expect(info.state).toBe("ready");
    expect(info.terminalId).toMatch(/^term-/);
    expect(info.cwd).toBe(root);
    expect(manager.activeCount()).toBe(1);

    const result = manager.input(info.terminalId, "echo hello-mobile\n");
    expect(result.accepted).toBe(true);
    await waitFor(() => chunks.join("").includes("hello-mobile"), 5_000, "echo 输出");
    expect(manager.history(info.terminalId)).toContain("hello-mobile");
  });

  it("输入 exit 3：收到 exit 事件与真实退出码，状态变 exited", async () => {
    const exits: TerminalEvent[] = [];
    manager.onEvent((e) => {
      if (e.type === "exit") exits.push(e);
    });
    const info = await manager.start({ sessionId: "s1" });
    manager.input(info.terminalId, "exit 3\n");
    await waitFor(() => exits.length === 1, 5_000, "exit 事件");
    expect(exits[0]).toMatchObject({ type: "exit", terminalId: info.terminalId, code: 3 });
    expect(manager.list()[0].state).toBe("exited");
    expect(() => manager.input(info.terminalId, "echo x\n")).toThrowError(/未就绪|终端/);
  });

  it("危险命令拒写 stdin，随后终端仍可用", async () => {
    const chunks: string[] = [];
    manager.onEvent((e) => {
      if (e.type === "data") chunks.push(e.data);
    });
    const info = await manager.start({ sessionId: "s1" });
    const blocked = manager.input(info.terminalId, "rm -rf /\n");
    expect(blocked.accepted).toBe(false);
    expect(blocked.blocked).toBe(true);
    await waitFor(() => chunks.join("").includes("危险命令已拦截"), 5_000, "拦截提示");

    manager.input(info.terminalId, "echo alive\n");
    await waitFor(() => chunks.join("").includes("alive"), 5_000, "终端仍可用");
  });

  it("cwd 生效；resize 在 v1 管道模式显式不支持", async () => {
    const chunks: string[] = [];
    manager.onEvent((e) => {
      if (e.type === "data") chunks.push(e.data);
    });
    const info = await manager.start({ sessionId: "s1", cwd: "sub" });
    expect(info.cwd).toBe(fs.realpathSync(sub));
    manager.input(info.terminalId, "pwd\n");
    await waitFor(() => chunks.join("").includes(fs.realpathSync(sub)), 5_000, "pwd 输出");

    const ack = manager.resize(info.terminalId, 120, 40);
    expect(ack).toMatchObject({ applied: false, cols: 120, rows: 40 });
    expect(ack.reason).toContain("PTY");
  });

  it("closeSession 关闭该会话全部终端并标记原因", async () => {
    const info = await manager.start({ sessionId: "s1" });
    await manager.start({ sessionId: "s1" });
    expect(manager.listBySession("s1")).toHaveLength(2);
    const closed = manager.closeSession("s1");
    expect(closed).toBe(2);
    expect(manager.listBySession("s1").every((t) => t.state === "exited")).toBe(true);
    expect(manager.listBySession("s1")[0].reason).toBe("session_closed");
    expect(info.terminalId).toBeTruthy();
  });
});

describe("边界与回收", () => {
  it("并发上限：超过 maxSessions 报 limit", async () => {
    const limited = new TerminalManager({ rootDir: root, maxSessions: 1 });
    try {
      await limited.start({ sessionId: "s1" });
      await expect(limited.start({ sessionId: "s2" })).rejects.toMatchObject({ code: "limit" });
    } finally {
      limited.dispose();
    }
  });

  it("单次输入超 16KB 报 input_too_large", async () => {
    const info = await manager.start({ sessionId: "s1" });
    expect(() => manager.input(info.terminalId, "a".repeat(17_000))).toThrowError(TerminalError);
    try {
      manager.input(info.terminalId, "a".repeat(17_000));
    } catch (err) {
      expect((err as TerminalError).code).toBe("input_too_large");
    }
  });

  it("未知终端 / 已释放管理器的错误码明确", async () => {
    expect(() => manager.input("term-999", "x")).toThrowError(TerminalError);
    manager.dispose();
    await expect(manager.start({ sessionId: "s1" })).rejects.toMatchObject({ code: "disposed" });
  });

  it("空闲超时自动回收（idle）", async () => {
    const idle = new TerminalManager({ rootDir: root, idleMs: 120, checkIntervalMs: 20 });
    try {
      const info = await idle.start({ sessionId: "s1" });
      await waitFor(
        () => idle.list().find((t) => t.terminalId === info.terminalId)?.state === "exited",
        5_000,
        "idle 回收",
      );
      expect(idle.list()[0].reason).toBe("idle");
    } finally {
      idle.dispose();
    }
  });

  it("profile 不可用时报 profile_unavailable 并带建议", async () => {
    await expect(manager.start({ sessionId: "s1", profile: "zsh" })).rejects.toMatchObject({
      code: "profile_unavailable",
    });
    const error = await manager.start({ sessionId: "s1", profile: "zsh" }).catch((err: unknown) => err);
    expect((error as TerminalError).suggestion).toBeTruthy();
  });
});
