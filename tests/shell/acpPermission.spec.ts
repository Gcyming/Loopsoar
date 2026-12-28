/**
 * 外部 CLI 的权限询问必须 fail-closed。
 *
 * ACP agent 可以在一次工具调用中反向询问客户端是否允许执行。客户端未接入用户审批桥之前，
 * 唯一安全的结果是选择对方声明的拒绝项；没有拒绝项则取消请求，绝不能自动选 allow。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runAcpTurn, shutdownAcpProcesses } from "../../packages/shell/src/main/acpRunner.ts";

const FIXTURE = path.resolve(__dirname, "../fixtures/mockAcpAgent.mjs");

let root = "";
let logPath = "";
let bin = "";
let savedLog: string | undefined;
let savedScenario: string | undefined;

function createLauncher(dir: string): string {
  if (process.platform === "win32") {
    const launcher = path.join(dir, "mock-acp-permission.cmd");
    fs.writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${FIXTURE}" %*\r\n`, "utf8");
    return launcher;
  }
  const launcher = path.join(dir, "mock-acp-permission.mjs");
  fs.writeFileSync(launcher, `#!/usr/bin/env node\n${fs.readFileSync(FIXTURE, "utf8")}`, "utf8");
  fs.chmodSync(launcher, 0o755);
  return launcher;
}

function readLog(): Array<Record<string, unknown>> {
  if (!fs.existsSync(logPath)) return [];
  return fs
    .readFileSync(logPath, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as Record<string, unknown>];
      } catch {
        return [];
      }
    });
}

beforeEach(() => {
  shutdownAcpProcesses();
  savedLog = process.env.LOOP_ACP_LOG;
  savedScenario = process.env.LOOP_ACP_SCENARIO;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-acp-permission-"));
  logPath = path.join(root, "requests.jsonl");
  bin = createLauncher(root);
  process.env.LOOP_ACP_LOG = logPath;
  process.env.LOOP_ACP_SCENARIO = JSON.stringify({ initializeDelayMs: 5, sessionDelayMs: 5 });
});

afterEach(() => {
  shutdownAcpProcesses();
  for (const entry of readLog()) {
    if (entry.event !== "boot" || typeof entry.pid !== "number") continue;
    try {
      process.kill(entry.pid);
    } catch {
      // 已退出
    }
  }
  if (savedLog === undefined) delete process.env.LOOP_ACP_LOG;
  else process.env.LOOP_ACP_LOG = savedLog;
  if (savedScenario === undefined) delete process.env.LOOP_ACP_SCENARIO;
  else process.env.LOOP_ACP_SCENARIO = savedScenario;
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    // 测试进程退出后由系统回收临时目录。
  }
});

describe("ACP 权限桥", () => {
  it("agent 发起权限询问时选择拒绝项，并让本轮带着明确结果收束", async () => {
    const result = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: root,
      prompt: "permission probe",
      timeoutMs: 8_000,
      onEvent: () => {},
    });
    expect(result.ok).toBe(true);
    expect(result.text).toContain("permission:selected:reject-once");
    const response = readLog().find((entry) => entry.event === "permission-response");
    expect(response).toMatchObject({
      outcome: "selected",
      optionId: "reject-once",
    });
  });
});
