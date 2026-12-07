/**
 * 会话级操作：回滚、分叉、清空、置顶。
 *
 * 这一组用**真的内核 + 真的 journal 文件**：这些操作的整个难点就在"三处状态
 * （内核日志 / 磁盘 journal / 元数据）必须同时改对"，用 mock 测不出漏改。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EngineKernel, EventLog } from "../../packages/core/src/engine/index.ts";
import { RunLogStore } from "../../packages/mobile-host/src/runLog.ts";
import { SessionMetaStore } from "../../packages/mobile-host/src/sessionMeta.ts";
import { handleSessionOpsRoutes } from "../../packages/mobile-host/src/sessionOps.ts";

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-ops-"));
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function setup() {
  const kernel = new EngineKernel({ log: new EventLog({ capacity: 10_000 }) });
  const runLog = new RunLogStore(dataDir);
  const sessionMeta = new SessionMetaStore(dataDir);
  runLog.attach(kernel);
  const frames: unknown[] = [];

  const call = async (pathname: string, body: Record<string, unknown> = {}): Promise<{ status: number; body: Record<string, unknown> }> => {
    let status = 0;
    let payload: Record<string, unknown> = {};
    await handleSessionOpsRoutes({
      pathname,
      method: "POST",
      url: new URL("http://127.0.0.1/x"),
      req: {} as never,
      res: {} as never,
      readBody: async () => body,
      sendJson: (_res, code, data) => {
        status = code;
        payload = data as Record<string, unknown>;
      },
      kernel,
      runLog,
      sessionMeta,
      now: () => Date.now(),
      validSessionId: (raw) => (typeof raw === "string" && raw.length > 0 ? raw : undefined),
      isActive: () => false,
      broadcast: (frame) => frames.push(frame),
    });
    return { status, body: payload };
  };

  /** 造三轮对话（每轮：turn/start + delta + turn/end）。 */
  const seed = (sessionId: string, turns: number): void => {
    const session = kernel.session(sessionId);
    for (let i = 1; i <= turns; i += 1) {
      session.startTurn("用户第 " + i + " 句");
      session.delta("回答 " + i);
      session.endTurn("done", "ok", "回答 " + i, { inputTokens: 1, outputTokens: 1 });
    }
  };

  return { kernel, runLog, sessionMeta, call, seed, frames };
}

describe("回滚", () => {
  it("保留前 N 轮，磁盘与内存一致，并回传被删那一轮的用户原文", async () => {
    const { kernel, runLog, call, seed } = setup();
    seed("s1", 3);

    const result = await call("/api/session/rollback", { sessionId: "s1", keepTurns: 1 });
    expect(result.status).toBe(200);
    expect(result.body.ok).toBe(true);
    expect(result.body.userText).toBe("用户第 2 句");

    // 内存：只剩第 1 轮
    const inMemory = kernel.log.since(0, "s1");
    expect(Math.max(...inMemory.map((e) => e.turn ?? 0))).toBe(1);

    // 磁盘：与内存同构（否则重启后"删掉的轮次又回来了"）
    const onDisk = runLog.read("s1").events;
    expect(Math.max(...onDisk.map((e) => e.turn ?? 0))).toBe(1);

    // 轮次计数器回退：下一轮应该是第 2 轮，不是第 4 轮
    const session = kernel.session("s1");
    session.startTurn("重说第 2 句");
    expect(session.currentTurn()).toBe(2);
  });

  it("生成中拒绝回滚（避免与流并发写同一份历史）", async () => {
    const { kernel, call, seed } = setup();
    seed("s1", 2);
    let status = 0;
    await handleSessionOpsRoutes({
      pathname: "/api/session/rollback",
      method: "POST",
      url: new URL("http://127.0.0.1/x"),
      req: {} as never,
      res: {} as never,
      readBody: async () => ({ sessionId: "s1", keepTurns: 0 }),
      sendJson: (_res, code) => {
        status = code;
      },
      kernel,
      runLog: new RunLogStore(dataDir),
      sessionMeta: new SessionMetaStore(dataDir),
      now: () => Date.now(),
      validSessionId: (raw) => (typeof raw === "string" ? raw : undefined),
      isActive: () => true,
      broadcast: () => {},
    });
    expect(status).toBe(409);
  });
});

describe("分叉", () => {
  it("复制前 N 轮成新会话，原会话不动", async () => {
    const { kernel, runLog, call, seed, sessionMeta } = setup();
    seed("s1", 3);

    const result = await call("/api/session/fork", { sessionId: "s1", keepTurns: 2 });
    expect(result.status).toBe(200);
    const newId = result.body.sessionId as string;
    expect(newId).not.toBe("s1");

    // 原会话仍是 3 轮
    expect(kernel.log.since(0, "s1").filter((e) => e.type === "turn/start").length).toBe(3);
    // 新会话是 2 轮，且磁盘上真的有文件
    expect(kernel.log.since(0, newId).filter((e) => e.type === "turn/start").length).toBe(2);
    expect(runLog.read(newId).events.length).toBeGreaterThan(0);
    // 标题带「分支」后缀（PC 的 fork 同样命名）
    expect(sessionMeta.get(newId).title).toContain("分支");
  });

  it("没有历史时拒绝分叉", async () => {
    const { call } = setup();
    const result = await call("/api/session/fork", { sessionId: "empty", keepTurns: 0 });
    expect(result.status).toBe(400);
  });
});

describe("清空与置顶", () => {
  it("清空后磁盘与内存都为空，标题保留", async () => {
    const { kernel, runLog, call, seed, sessionMeta } = setup();
    seed("s1", 2);
    sessionMeta.patch("s1", { title: "我的会话" });

    const result = await call("/api/session/clear", { sessionId: "s1" });
    expect(result.body.ok).toBe(true);
    // 内存里会留下一条 session/created（重建会话的副产物），但不能再有任何轮次
    expect(kernel.log.since(0, "s1").filter((e) => e.type === "turn/start").length).toBe(0);
    // 磁盘同理：重建会话会补一条 session/created，但历史轮次必须一条不剩
    expect(runLog.read("s1").events.filter((e) => e.type === "turn/start").length).toBe(0);
    expect(sessionMeta.get("s1").title).toBe("我的会话");
  });

  it("置顶写元数据并可取消", async () => {
    const { call, sessionMeta } = setup();
    await call("/api/session/pin", { sessionId: "s1", pinned: true });
    expect(typeof sessionMeta.get("s1").pinnedAt).toBe("number");
    await call("/api/session/pin", { sessionId: "s1", pinned: false });
    expect(sessionMeta.get("s1").pinnedAt).toBeUndefined();
  });
});

describe("导出", () => {
  it("导出 Markdown 含每轮的用户与助手正文", async () => {
    const { call, seed } = setup();
    seed("s1", 2);
    const result = await call("/api/session/export", { sessionId: "s1" });
    const markdown = result.body.markdown as string;
    expect(markdown).toContain("用户第 1 句");
    expect(markdown).toContain("回答 2");
  });
});
