/**
 * 用真实的 JSON-RPC 子进程验证常驻 ACP 的并发与取消边界：
 * 只发一次握手 / 共享预热，不把别的会话或取消后的迟到通知混进正文，进程退出后可重建。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  listAcpModels,
  prewarmAcp,
  runAcpTurn,
  shutdownAcpProcesses,
} from "../../packages/shell/src/main/acpRunner.ts";

const FIXTURE = path.resolve(__dirname, "../fixtures/mockAcpAgent.mjs");
const KIND = "opencode";
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type LogEntry = {
  event: string;
  pid?: number;
  id?: number;
  method?: string;
  sessionId?: string;
  text?: string;
};

let dir = "";
let logPath = "";
let bin = "";
let savedLog: string | undefined;
let savedScenario: string | undefined;

function createLauncher(root: string): string {
  if (process.platform === "win32") {
    const launcher = path.join(root, "mock-acp.cmd");
    fs.writeFileSync(
      launcher,
      `@echo off\r\n"${process.execPath}" "${FIXTURE}" %*\r\n`,
      "utf8",
    );
    return launcher;
  }
  const launcher = path.join(root, "mock-acp.mjs");
  fs.writeFileSync(launcher, `#!/usr/bin/env node\n${fs.readFileSync(FIXTURE, "utf8")}`, "utf8");
  fs.chmodSync(launcher, 0o755);
  return launcher;
}

function readLog(): LogEntry[] {
  if (!logPath || !fs.existsSync(logPath)) return [];
  const out: LogEntry[] = [];
  for (const line of fs.readFileSync(logPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as LogEntry);
    } catch {
      // 子进程还在追加下一行；轮询时忽略半行，不把它当成协议错误。
    }
  }
  return out;
}

async function waitForLog(predicate: (entries: LogEntry[]) => boolean, timeoutMs = 4_000): Promise<LogEntry[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const entries = readLog();
    if (predicate(entries)) return entries;
    await sleep(8);
  }
  throw new Error(`等待 mock ACP 事件超时：${JSON.stringify(readLog().slice(-12))}`);
}

const count = (entries: LogEntry[], event: string, method?: string): number =>
  entries.filter((entry) => entry.event === event && (method === undefined || entry.method === method)).length;

beforeEach(() => {
  shutdownAcpProcesses();
  savedLog = process.env.LOOP_ACP_LOG;
  savedScenario = process.env.LOOP_ACP_SCENARIO;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-acp-lifecycle-"));
  logPath = path.join(dir, "requests.jsonl");
  bin = createLauncher(dir);
  process.env.LOOP_ACP_LOG = logPath;
  process.env.LOOP_ACP_SCENARIO = JSON.stringify({
    initializeDelayMs: 600,
    sessionDelayMs: 20,
    cancelTailMs: 100,
  });
});

afterEach(() => {
  shutdownAcpProcesses();
  // Windows 的 .cmd 还会再起一个 node 孙进程；按夹具记录的 pid 清理，避免测试后留常驻进程。
  for (const entry of readLog()) {
    if (entry.event !== "boot" || typeof entry.pid !== "number") continue;
    try {
      process.kill(entry.pid);
    } catch {
      // 已自行退出（例如崩溃恢复用例中的旧进程）。
    }
  }
  if (savedLog === undefined) delete process.env.LOOP_ACP_LOG;
  else process.env.LOOP_ACP_LOG = savedLog;
  if (savedScenario === undefined) delete process.env.LOOP_ACP_SCENARIO;
  else process.env.LOOP_ACP_SCENARIO = savedScenario;
  if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("ACP 常驻生命周期：真实子进程", () => {
  it("初始化中停止立即返回；预热、模型读取、聊天与并行回合共享一个进程和一次握手", async () => {
    const controller = new AbortController();
    const abortedEvents: unknown[] = [];
    const pendingAbort = runAcpTurn({
      kind: KIND,
      bin,
      cwd: dir,
      prompt: "stop before handshake finishes",
      timeoutMs: 8_000,
      signal: controller.signal,
      onEvent: (event) => abortedEvents.push(event),
    });
    await waitForLog((entries) => entries.some((entry) => entry.event === "request" && entry.method === "initialize"));

    const abortAt = Date.now();
    controller.abort();
    const aborted = await pendingAbort;
    const abortMs = Date.now() - abortAt;
    expect(aborted.aborted).toBe(true);
    expect(aborted.ok).toBe(false);
    expect(aborted.text).toBe("");
    expect(abortedEvents).toEqual([]);
    // 握手还要等约 600ms；停止不能等它结束，也不能取消其他等待者共享的那次握手。
    expect(abortMs).toBeLessThan(400);

    const alphaEvents: string[] = [];
    const betaEvents: string[] = [];
    const [warm, models, alpha, beta] = await Promise.all([
      prewarmAcp({ kind: KIND, bin }),
      listAcpModels({ kind: KIND, bin }),
      runAcpTurn({
        kind: KIND,
        bin,
        cwd: dir,
        prompt: "alpha",
        timeoutMs: 8_000,
        onEvent: (event) => {
          if (event.type === "text") alphaEvents.push(event.text);
        },
      }),
      runAcpTurn({
        kind: KIND,
        bin,
        cwd: dir,
        prompt: "beta",
        timeoutMs: 8_000,
        onEvent: (event) => {
          if (event.type === "text") betaEvents.push(event.text);
        },
      }),
    ]);

    expect(warm.ok).toBe(true);
    // 读模型是同步读已预热的 configOptions，不会再造会话。
    // 合法值以 ACP configOptions 为准，包含会话真实可选的 anthropic/foreign。
    expect(models.ok).toBe(true);
    expect(models.models).toEqual(["opencode/fast", "opencode/steady", "anthropic/foreign"]);
    expect(alpha.ok).toBe(true);
    expect(beta.ok).toBe(true);
    expect(alpha.aborted).toBe(false);
    expect(beta.aborted).toBe(false);
    expect(alpha.text).toBe("alpha-1alpha-2");
    expect(beta.text).toBe("beta-1beta-2");
    expect(alphaEvents).toEqual(["alpha-1", "alpha-2"]);
    expect(betaEvents).toEqual(["beta-1", "beta-2"]);
    for (const events of [alphaEvents, betaEvents]) {
      expect(events.join("")).not.toContain("foreign");
    }

    const beforeSecondRead = count(readLog(), "request", "session/new");
    const again = await listAcpModels({ kind: KIND, bin });
    expect(again.models).toEqual(models.models);
    expect(count(readLog(), "request", "session/new")).toBe(beforeSecondRead);

    const entries = readLog();
    expect(count(entries, "boot")).toBe(1);
    expect(count(entries, "request", "initialize")).toBe(1);
    // 一个探测会话（预热/读模型共用）+ 两条各自独立的聊天会话；被停止的首轮没有建会话。
    expect(count(entries, "request", "session/new")).toBe(3);
    expect(entries.filter((entry) => entry.event === "prompt").map((entry) => entry.text)).toEqual(["alpha", "beta"]);
  });

  it("回合内停止保留已收到的正文；取消后的迟到通知不写入，同一进程仍可继续跑下一轮", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ initializeDelayMs: 10, sessionDelayMs: 10, cancelTailMs: 100 });
    expect((await prewarmAcp({ kind: KIND, bin })).ok).toBe(true);

    const controller = new AbortController();
    const events: string[] = [];
    const result = await runAcpTurn({
      kind: KIND,
      bin,
      cwd: dir,
      prompt: "hang",
      timeoutMs: 8_000,
      signal: controller.signal,
      onEvent: (event) => {
        if (event.type !== "text") return;
        events.push(event.text);
        if (event.text === "before-cancel") controller.abort();
      },
    });

    expect(result.aborted).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.text).toBe("before-cancel");
    expect(events).toEqual(["before-cancel"]);

    const canceledLog = await waitForLog((entries) => entries.some((entry) => entry.event === "late-cancel-response"));
    expect(canceledLog.some((entry) => entry.event === "cancel")).toBe(true);
    await sleep(30);
    // 子进程确实在取消后发了正文和 cancelled 响应，但客户端这一轮已经结算。
    expect(canceledLog.some((entry) => entry.event === "late-cancel-response")).toBe(true);
    expect(events).toEqual(["before-cancel"]);
    expect(result.text).toBe("before-cancel");

    const next = await runAcpTurn({
      kind: KIND,
      bin,
      cwd: dir,
      prompt: "hello",
      timeoutMs: 8_000,
      onEvent: () => {},
    });
    expect(next.ok).toBe(true);
    expect(next.aborted).toBe(false);
    expect(next.text).toBe("echo:hello");
    const entries = readLog();
    expect(count(entries, "boot")).toBe(1);
    expect(count(entries, "request", "initialize")).toBe(1);
  });

  it("ACP 进程中途退出时结清当前回合；下一条消息重建进程继续工作", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ initializeDelayMs: 10, sessionDelayMs: 10 });
    expect((await prewarmAcp({ kind: KIND, bin })).ok).toBe(true);

    const crashed = await runAcpTurn({
      kind: KIND,
      bin,
      cwd: dir,
      prompt: "crash",
      timeoutMs: 8_000,
      onEvent: () => {},
    });
    expect(crashed.ok).toBe(false);
    expect(crashed.aborted).toBe(false);
    expect(crashed.error).toContain("ACP 进程已退出");

    const revived = await runAcpTurn({
      kind: KIND,
      bin,
      cwd: dir,
      prompt: "revived",
      timeoutMs: 8_000,
      onEvent: () => {},
    });
    expect(revived.ok).toBe(true);
    expect(revived.text).toBe("echo:revived");
    const entries = readLog();
    expect(count(entries, "boot")).toBe(2);
    expect(count(entries, "request", "initialize")).toBe(2);
  });
});
