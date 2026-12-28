/**
 * ACP 可执行入口自动回退：
 *   · 档案里配置的旧入口启动即退出时，自动切换到 PATH 中能完成握手的同名入口；
 *   · 切换成功后触发自愈回调，让装配层把新路径写回智能体档案；
 *   · 所有候选都失效时，错误信息必须带上退出码与 stderr，不能再是一句无头绪的“进程已退出”。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  acpCandidateBins,
  listAcpModels,
  prewarmAcp,
  runAcpTurn,
  setAcpBinHealedHandler,
  shutdownAcpProcesses,
  type AcpBinHealedHandler,
} from "../../packages/shell/src/main/acpRunner.ts";

const FIXTURE = path.resolve(__dirname, "../fixtures/mockAcpAgent.mjs");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let root = "";
let savedPath: string | undefined;
let savedLog: string | undefined;
let savedScenario: string | undefined;
let logPath = "";

function writeLauncher(file: string, script: string): string {
  if (process.platform === "win32") {
    fs.writeFileSync(file, script, "utf8");
    return file;
  }
  const sh = file.replace(/\.cmd$/i, "");
  fs.writeFileSync(sh, script.replace(/\r\n/g, "\n"), "utf8");
  fs.chmodSync(sh, 0o755);
  return sh;
}

/** 启动即退出的旧 shim（Windows 批处理 / POSIX shell），可带一段 stderr。 */
function createDeadBin(dir: string, name: string, stderrText: string): string {
  if (process.platform === "win32") {
    return writeLauncher(path.join(dir, `${name}.cmd`), `@echo off\r\necho ${stderrText} 1>&2\r\nexit /b 1\r\n`);
  }
  return writeLauncher(path.join(dir, `${name}.cmd`), `#!/bin/sh\necho ${stderrText} >&2\nexit 1\n`);
}

/** 可完成 ACP 握手的 mock 启动器，文件名必须与 kind 同名，才能被 PATH 候选取到。 */
function createGoodBin(dir: string, name: string): string {
  return writeLauncher(
    path.join(dir, `${name}.cmd`),
    `@echo off\r\n"${process.execPath}" "${FIXTURE}" %*\r\n`,
  );
}

function readLog(): { event: string; pid?: number; method?: string }[] {
  if (!fs.existsSync(logPath)) return [];
  const out: { event: string; pid?: number; method?: string }[] = [];
  for (const line of fs.readFileSync(logPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // 子进程正在追加的半行
    }
  }
  return out;
}

beforeEach(() => {
  shutdownAcpProcesses();
  savedPath = process.env.PATH;
  savedLog = process.env.LOOP_ACP_LOG;
  savedScenario = process.env.LOOP_ACP_SCENARIO;
  root = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-acp-fallback-"));
  logPath = path.join(root, "requests.jsonl");
  process.env.LOOP_ACP_LOG = logPath;
  process.env.LOOP_ACP_SCENARIO = JSON.stringify({ initializeDelayMs: 10, sessionDelayMs: 10 });
});

afterEach(async () => {
  shutdownAcpProcesses();
  setAcpBinHealedHandler(null);
  await sleep(20);
  for (const entry of readLog()) {
    if (entry.event !== "boot" || typeof entry.pid !== "number") continue;
    try {
      process.kill(entry.pid);
    } catch {
      // 已退出
    }
  }
  if (savedPath === undefined) delete process.env.PATH;
  else process.env.PATH = savedPath;
  if (savedLog === undefined) delete process.env.LOOP_ACP_LOG;
  else process.env.LOOP_ACP_LOG = savedLog;
  if (savedScenario === undefined) delete process.env.LOOP_ACP_SCENARIO;
  else process.env.LOOP_ACP_SCENARIO = savedScenario;
  if (root && fs.existsSync(root)) fs.rmSync(root, { recursive: true, force: true });
});

describe("ACP 入口自动回退", () => {
  it("旧入口启动即退出时自动切到 PATH 里的可用入口，并触发一次配置自愈", async () => {
    const kind = "opencode";
    const dead = createDeadBin(root, "dead-hermes", "old-location");
    const goodDir = path.join(root, "path-bin");
    fs.mkdirSync(goodDir, { recursive: true });
    const good = createGoodBin(goodDir, kind);
    process.env.PATH = `${goodDir}${path.delimiter}${savedPath ?? ""}`;

    // 候选顺序：显式配置的死入口在前，PATH 中找到的可用入口在后。
    const candidates = acpCandidateBins(kind, dead);
    expect(candidates[0]).toBe(path.resolve(dead));
    expect(candidates.some((bin) => bin.toLowerCase() === path.resolve(good).toLowerCase())).toBe(true);

    const healed: { kind: string; previousBin: string; bin: string }[] = [];
    const handler: AcpBinHealedHandler = (info) => healed.push(info);
    setAcpBinHealedHandler(handler);

    const result = await runAcpTurn({
      kind,
      bin: dead,
      cwd: root,
      prompt: "hello",
      timeoutMs: 8_000,
      onEvent: () => {},
    });
    expect(result.ok).toBe(true);
    expect(result.text).toBe("echo:hello");
    expect(healed).toHaveLength(1);
    expect(healed[0]!.bin.toLowerCase()).toBe(path.resolve(good).toLowerCase());
    expect(healed[0]!.previousBin.toLowerCase()).toBe(path.resolve(dead).toLowerCase());

    // 模型/档位探测也必须用切换后的实际 cacheKey，否则读不到 configOptions。
    const models = await listAcpModels({ kind, bin: dead });
    // ACP 自己声明的跨 provider 取值也可直接传给 set_config_option，不能按 CLI 名猜前缀过滤掉。
    expect(models.ok).toBe(true);
    expect(models.models).toEqual(["opencode/fast", "opencode/steady", "anthropic/foreign"]);

    // 同一个坏入口再来第二、第三轮：直接复用已探明的可用入口，不再重复自愈，也不额外起进程。
    const again = await runAcpTurn({ kind, bin: dead, cwd: root, prompt: "again", timeoutMs: 8_000, onEvent: () => {} });
    const warm = await prewarmAcp({ kind, bin: dead });
    expect(again.ok).toBe(true);
    expect(again.text).toBe("echo:again");
    expect(warm.ok).toBe(true);
    expect(healed).toHaveLength(1);

    const entries = readLog();
    expect(entries.filter((entry) => entry.event === "boot")).toHaveLength(1);
    expect(entries.filter((entry) => entry.event === "request" && entry.method === "initialize")).toHaveLength(1);
  });

  it("所有候选都失效时错误包含退出码与 stderr，便于判断是旧入口还是协议问题", async () => {
    const kind = `loopsoar-missing-kind-${process.pid}`;
    const dead = createDeadBin(root, "only-dead", "boom-old-shim");
    const result = await runAcpTurn({
      kind,
      bin: dead,
      cwd: root,
      prompt: "hello",
      timeoutMs: 8_000,
      onEvent: () => {},
    });
    expect(result.ok).toBe(false);
    expect(result.aborted).toBe(false);
    expect(result.error).toContain("ACP 初始化失败");
    expect(result.error).toContain("退出码 1");
    expect(result.error).toContain("boom-old-shim");
  });
});
