/**
 * ACP 的模型与档位以会话 configOptions 为准：
 * 菜单取值不能混入文本探针的旧目录；档位查询不污染探测会话；切换失败不能发 prompt 或回落默认模型。
 * 全部用真实 JSON-RPC 子进程和可观察的请求日志验证，不依赖真实模型服务。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  listAcpEfforts,
  listAcpModels,
  runAcpTurn,
  shutdownAcpProcesses,
} from "../../packages/shell/src/main/acpRunner.ts";
import {
  __clearCliModelCache,
  listCliModels,
} from "../../packages/shell/src/main/externalCliModels.ts";

const FIXTURE = path.resolve(__dirname, "../fixtures/mockAcpAgent.mjs");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type LogEntry = {
  event: string;
  pid?: number;
  id?: number;
  method?: string;
  sessionId?: string;
  configId?: string;
  value?: string;
  text?: string;
  model?: string;
  effort?: string;
};

let dir = "";
let logPath = "";
let bin = "";
let savedLog: string | undefined;
let savedScenario: string | undefined;

function createLauncher(root: string): string {
  if (process.platform === "win32") {
    const launcher = path.join(root, "mock-acp.cmd");
    fs.writeFileSync(launcher, `@echo off\r\n"${process.execPath}" "${FIXTURE}" %*\r\n`, "utf8");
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
      // 子进程还在追加下一行；忽略半行。
    }
  }
  return out;
}

async function waitFor(predicate: (entries: LogEntry[]) => boolean, timeoutMs = 4_000): Promise<LogEntry[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const entries = readLog();
    if (predicate(entries)) return entries;
    await sleep(10);
  }
  throw new Error(`等待 mock ACP 事件超时：${JSON.stringify(readLog().slice(-12))}`);
}

const requests = (entries: LogEntry[], method: string): LogEntry[] =>
  entries.filter((entry) => entry.event === "request" && entry.method === method);
const prompts = (entries: LogEntry[]): LogEntry[] => entries.filter((entry) => entry.event === "prompt");
const created = (entries: LogEntry[]): LogEntry[] => entries.filter((entry) => entry.event === "session-created");

beforeEach(() => {
  shutdownAcpProcesses();
  __clearCliModelCache();
  savedLog = process.env.LOOP_ACP_LOG;
  savedScenario = process.env.LOOP_ACP_SCENARIO;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-acp-selection-"));
  logPath = path.join(dir, "requests.jsonl");
  bin = createLauncher(dir);
  process.env.LOOP_ACP_LOG = logPath;
  process.env.LOOP_ACP_SCENARIO = "{}";
});

afterEach(() => {
  shutdownAcpProcesses();
  __clearCliModelCache();
  // Windows 的 .cmd 还会起一个 node 孙进程；按夹具记录的 pid 清理。
  for (const entry of readLog()) {
    if (entry.event !== "boot" || typeof entry.pid !== "number") continue;
    try {
      process.kill(entry.pid);
    } catch {
      // 已自行退出。
    }
  }
  if (savedLog === undefined) delete process.env.LOOP_ACP_LOG;
  else process.env.LOOP_ACP_LOG = savedLog;
  if (savedScenario === undefined) delete process.env.LOOP_ACP_SCENARIO;
  else process.env.LOOP_ACP_SCENARIO = savedScenario;
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // 子进程退出时日志句柄可能尚未释放；临时目录由操作系统后续回收。
  }
});

describe("外部 CLI 模型清单", () => {
  it("opencode 菜单只显示它自己的 provider，不把其它已认证 provider 混入模型池", async () => {
    const result = await listCliModels({ kind: "opencode", bin });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("opencode");
    expect(result.models.map((model) => model.id)).toEqual(["opencode/fast", "opencode/steady"]);
    expect(result.models.map((model) => model.label)).toEqual(["Fast", "Steady"]);
    expect(result.models.map((model) => model.group)).toEqual(["opencode", "opencode"]);
    expect(result.error).toBeUndefined();
    expect(readLog().some((entry) => entry.event === "text-models-probe")).toBe(false);
  });

  it("hermes 的 ACP 清单本来就是它自己的模型池，保持完整顺序与分组", async () => {
    const result = await listCliModels({ kind: "hermes", bin });
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("hermes");
    expect(result.models.map((model) => model.id)).toEqual([
      "opencode/fast",
      "opencode/steady",
      "anthropic/foreign",
    ]);
    expect(result.models.map((model) => model.group)).toEqual(["opencode", "opencode", "anthropic"]);
  });

  it("展开分组候选项，菜单 id 保留 ACP 原始 value", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ groupedModelOptions: true });
    const result = await listCliModels({ kind: "opencode", bin });
    expect(result.ok).toBe(true);
    expect(result.models.map((model) => model.id)).toEqual([
      "opencode/fast",
      "opencode/steady",
    ]);
  });

  it("ACP 未提供模型清单时明确失败，不回调文本 models 命令、不缓存旧目录", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ initialConfigOptionsAbsent: true });
    const first = await listCliModels({ kind: "opencode", bin });
    expect(first.ok).toBe(false);
    expect(first.models).toEqual([]);
    expect(first.error).toMatch(/未声明可选模型|模型清单不可用/);
    const entries = readLog();
    expect(entries.some((entry) => entry.event === "text-models-probe")).toBe(false);
    expect(requests(entries, "session/new")).toHaveLength(1);
    // 再次查询也不能把空清单当成成功。
    const second = await listCliModels({ kind: "opencode", bin });
    expect(second.ok).toBe(false);
    expect(second.models).toEqual([]);
    expect(readLog().some((entry) => entry.event === "text-models-probe")).toBe(false);
  });

  it("ACP 清单查询与档位查询并发时互不串值", async () => {
    const [models, efforts] = await Promise.all([
      listCliModels({ kind: "opencode", bin }),
      listAcpEfforts({ kind: "opencode", bin, model: "opencode/steady" }),
    ]);
    expect(models.ok).toBe(true);
    expect(models.models.map((model) => model.id)).toEqual([
      "opencode/fast",
      "opencode/steady",
    ]);
    expect(efforts).toEqual({ ok: true, options: ["low", "high", "max"], current: "high" });
    const entries = readLog();
    const baseline = created(entries)[0]!;
    const sets = requests(entries, "session/set_config_option");
    expect(sets).toHaveLength(1);
    expect(sets[0]!.sessionId).not.toBe(baseline.sessionId);
    expect(sets[0]!.configId).toBe("model");
    expect(sets[0]!.value).toBe("opencode/steady");
  });
});

describe("模型专属推理档位探测", () => {
  it("并发查询按各自模型的真实选项返回，不修改共享探测会话", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ groupedModelOptions: true, sessionDelayMs: 35 });
    const baseline = await listAcpModels({ kind: "opencode", bin });
    expect(baseline.ok).toBe(true);
    expect(baseline.models).toEqual(["opencode/fast", "opencode/steady", "anthropic/foreign"]);
    const probeSessionId = created(readLog())[0]!.sessionId;
    expect(probeSessionId).toBeTruthy();

    const [steady, foreign, fast] = await Promise.all([
      listAcpEfforts({ kind: "opencode", bin, model: "opencode/steady" }),
      listAcpEfforts({ kind: "opencode", bin, model: "anthropic/foreign" }),
      listAcpEfforts({ kind: "opencode", bin, model: "opencode/fast" }),
    ]);
    expect(steady).toEqual({ ok: true, options: ["low", "high", "max"], current: "high" });
    expect(foreign).toEqual({ ok: true, options: ["off", "low", "high", "max"], current: "high" });
    expect(fast).toEqual({ ok: true, options: ["low", "high"], current: "high" });

    const entries = readLog();
    expect(created(entries)).toHaveLength(4);
    const transientIds = created(entries).slice(1).map((entry) => entry.sessionId);
    expect(new Set([probeSessionId, ...transientIds]).size).toBe(4);
    // fast 已是临时会话的默认模型；只切换 steady 与 foreign，且都只改自己的临时会话。
    const sets = requests(entries, "session/set_config_option");
    expect(sets.map((entry) => [entry.configId, entry.value])).toEqual([
      ["model", "opencode/steady"],
      ["model", "anthropic/foreign"],
    ]);
    expect(sets.every((entry) => entry.sessionId !== probeSessionId)).toBe(true);
    expect(new Set(sets.map((entry) => entry.sessionId)).size).toBe(2);
    expect(sets.every((entry) => transientIds.includes(entry.sessionId))).toBe(true);

    // 查询档位之后模型清单仍是原来的三项，没有混入 off/none 或别的模型的引用。
    const again = await listAcpModels({ kind: "opencode", bin });
    expect(again.ok).toBe(true);
    expect(again.models).toEqual(baseline.models);
    expect(created(readLog()).filter((entry) => entry.sessionId === probeSessionId)).toHaveLength(1);
  });

  it("同一执行者和模型的并发查询合并为一次临时会话", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ sessionDelayMs: 70, setDelayMs: 50 });
    const first = listAcpEfforts({ kind: "opencode", bin, model: "opencode/steady" });
    const second = listAcpEfforts({ kind: "opencode", bin, model: " opencode/steady " });
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual({ ok: true, options: ["low", "high", "max"], current: "high" });
    expect(b).toEqual(a);
    expect(created(readLog())).toHaveLength(2);
    expect(requests(readLog(), "session/set_config_option")).toHaveLength(1);
  });

  it("非法模型明确失败且不发送 set_config_option", async () => {
    const result = await listAcpEfforts({ kind: "opencode", bin, model: "opencode/flint-40b-free" });
    expect(result.ok).toBe(false);
    expect(result.options).toEqual([]);
    expect(result.current).toBe("");
    expect(result.error).toContain("opencode/flint-40b-free");
    expect(requests(readLog(), "session/set_config_option")).toEqual([]);
  });

  it("模型不提供 effort 项是正常的空档位，不伪造 off/none", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({
      efforts: {
        "opencode/fast": [],
        "opencode/steady": ["low", "high", "max"],
        "anthropic/foreign": ["off", "low", "high", "max"],
      },
    });
    const result = await listAcpEfforts({ kind: "opencode", bin, model: "opencode/fast" });
    expect(result).toEqual({ ok: true, options: [], current: "" });
  });

  it("上游 currentValue 不在声明集合内时按无当前档位处理", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ invalidEffortCurrent: "stale" });
    const result = await listAcpEfforts({ kind: "opencode", bin, model: "opencode/fast" });
    expect(result).toEqual({ ok: true, options: ["low", "high"], current: "" });
  });

  it.each([
    ["Hermes 的 reasoning_effort", { effortOptionId: "reasoning_effort", effortCategory: "thought_level" }, "reasoning_effort"],
    ["标准 thought_level 分类", { effortOptionId: "thinking_level", effortCategory: "thought_level" }, "thinking_level"],
  ])("识别 %s 并按真实 configId 切换档位", async (_name, scenario, configId) => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify(scenario);
    const efforts = await listAcpEfforts({ kind: "hermes", bin, model: "opencode/steady" });
    expect(efforts).toEqual({ ok: true, options: ["low", "high", "max"], current: "high" });

    const result = await runAcpTurn({
      kind: "hermes",
      bin,
      cwd: dir,
      prompt: "hello",
      model: "opencode/steady",
      reasoningEffort: "low",
      onEvent: () => {},
    });
    expect(result.ok).toBe(true);
    const sets = requests(readLog(), "session/set_config_option");
    expect(sets.slice(-2).map((entry) => [entry.configId, entry.value])).toEqual([
      ["model", "opencode/steady"],
      [configId, "low"],
    ]);
    expect(prompts(readLog())[0]).toMatchObject({ model: "opencode/steady", effort: "low" });
  });
});

describe("ACP 回合的配置校验", () => {
  it("正确映射后按模型、档位顺序应用，再用真实选择执行 prompt", async () => {
    const result = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "hello",
      model: " OPENCODE/STEADY ",
      reasoningEffort: "LOW",
      onEvent: () => {},
    });
    expect(result.ok).toBe(true);
    expect(result.aborted).toBe(false);
    expect(result.configError).toBeUndefined();
    expect(result.sessionId).toBeTruthy();
    const entries = readLog();
    const sets = requests(entries, "session/set_config_option");
    expect(sets.map((entry) => entry.configId)).toEqual(["model", "effort"]);
    expect(sets.map((entry) => entry.value)).toEqual(["opencode/steady", "low"]);
    expect(prompts(entries)).toEqual([
      expect.objectContaining({ text: "hello", model: "opencode/steady", effort: "low" }),
    ]);
  });

  it("已选中的模型与档位不重复发送 set_config_option", async () => {
    const result = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "hello",
      model: "opencode/fast",
      reasoningEffort: "high",
      onEvent: () => {},
    });
    expect(result.ok).toBe(true);
    const entries = readLog();
    expect(requests(entries, "session/set_config_option")).toEqual([]);
    expect(prompts(entries)[0]).toMatchObject({ model: "opencode/fast", effort: "high" });
  });

  it("目录里有但会话不认的模型立即报配置错误；不发 prompt，保留会话可续", async () => {
    const events: string[] = [];
    let savedSessionId = "";
    const failed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "must-not-run",
      model: "opencode/flint-40b-free",
      onEvent: (event) => events.push(event.type),
      onSessionId: (id) => { savedSessionId = id; },
    });
    expect(failed).toMatchObject({ ok: false, aborted: false, configError: true, text: "", reasoning: "" });
    expect(failed.error).toMatch(/本轮未执行/);
    expect(failed.error).toContain("opencode/flint-40b-free");
    expect(failed.sessionId).toBe(savedSessionId);
    expect(savedSessionId).not.toBe("");
    expect(events).toEqual([]);
    let entries = readLog();
    expect(prompts(entries)).toEqual([]);
    expect(requests(entries, "session/set_config_option")).toEqual([]);
    expect(requests(entries, "session/cancel")).toEqual([]);

    const resumed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "next-turn",
      sessionId: savedSessionId,
      model: "opencode/fast",
      onEvent: () => {},
    });
    expect(resumed.ok).toBe(true);
    expect(resumed.sessionId).toBe(savedSessionId);
    entries = readLog();
    expect(prompts(entries)).toEqual([
      expect.objectContaining({ text: "next-turn", model: "opencode/fast", sessionId: savedSessionId }),
    ]);
  });

  it("模型不支持所选档位时拒绝执行；不把旧通用档位传给 CLI", async () => {
    const failed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "must-not-run",
      model: "opencode/steady",
      reasoningEffort: "medium",
      onEvent: () => {},
    });
    expect(failed).toMatchObject({ ok: false, aborted: false, configError: true });
    expect(failed.error).toMatch(/推理档位不可用|不支持/);
    expect(failed.error).toContain("medium");
    expect(failed.sessionId).toBeTruthy();
    const entries = readLog();
    expect(prompts(entries)).toEqual([]);
    expect(requests(entries, "session/set_config_option").map((entry) => [entry.configId, entry.value])).toEqual([
      ["model", "opencode/steady"],
    ]);

    const resumed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "next-turn",
      sessionId: failed.sessionId,
      model: "opencode/steady",
      reasoningEffort: "max",
      onEvent: () => {},
    });
    expect(resumed.ok).toBe(true);
    expect(prompts(readLog())).toEqual([
      expect.objectContaining({ text: "next-turn", model: "opencode/steady", effort: "max" }),
    ]);
  });

  it("当前模型没有 effort 配置项时，所选档位报配置错误且不发送 set", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({
      efforts: { "opencode/fast": [], "opencode/steady": ["low", "high"], "anthropic/foreign": ["low"] },
    });
    const failed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "must-not-run",
      model: "opencode/fast",
      reasoningEffort: "low",
      onEvent: () => {},
    });
    expect(failed).toMatchObject({ ok: false, aborted: false, configError: true });
    expect(failed.error).toContain("low");
    expect(prompts(readLog())).toEqual([]);
    expect(requests(readLog(), "session/set_config_option")).toEqual([]);
  });

  it("上游拒绝模型切换时保留原会话与原模型，下一轮仍可继续", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ rejectModel: true });
    const failed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "must-not-run",
      model: "opencode/steady",
      onEvent: () => {},
    });
    expect(failed).toMatchObject({ ok: false, aborted: false, configError: true });
    expect(failed.error).toMatch(/模型切换失败.*本轮未执行/);
    expect(failed.error).toContain("opencode/steady");
    expect(prompts(readLog())).toEqual([]);

    const resumed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "next-turn",
      sessionId: failed.sessionId,
      model: "opencode/fast",
      onEvent: () => {},
    });
    expect(resumed.ok).toBe(true);
    const entries = readLog();
    expect(prompts(entries)).toEqual([
      expect.objectContaining({ text: "next-turn", model: "opencode/fast", effort: "high" }),
    ]);
    // 失败的切换没有改动会话，下一轮选回原模型不需要再 set。
    expect(requests(entries, "session/set_config_option")).toHaveLength(1);
  });

  it("上游接受请求但未真正切到目标模型时不能继续或假装成功", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ ignoreModel: true });
    const failed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "must-not-run",
      model: "opencode/steady",
      onEvent: () => {},
    });
    expect(failed).toMatchObject({ ok: false, aborted: false, configError: true });
    expect(failed.error).toMatch(/未生效.*本轮未执行/);
    expect(failed.error).toContain("opencode/steady");
    expect(failed.sessionId).toBeTruthy();
    expect(prompts(readLog())).toEqual([]);
  });

  it.each([
    ["omits configOptions", { omitConfigOptions: true }, /未确认/],
    ["rejects effort", { rejectEffort: true }, /推理档位切换失败/],
    ["ignores effort", { ignoreEffort: true }, /推理档位切换未生效/],
    ["rejects reasoning_effort", { rejectEffort: true, effortOptionId: "reasoning_effort", effortCategory: "thought_level" }, /推理档位切换失败/],
  ])("档位切换 %s 时失败关闭且不发 prompt", async (_name, scenario, pattern) => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify(scenario);
    const failed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "must-not-run",
      model: "opencode/fast",
      reasoningEffort: "low",
      onEvent: () => {},
    });
    expect(failed).toMatchObject({ ok: false, aborted: false, configError: true });
    expect(failed.error).toMatch(pattern);
    expect(failed.error).toMatch(/本轮未执行/);
    expect(prompts(readLog())).toEqual([]);
  });

  it("新会话完全没返回 configOptions 时，带模型选择的本轮明确失败而不碰默认模型", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ initialConfigOptionsAbsent: true });
    const failed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "must-not-run",
      model: "opencode/fast",
      onEvent: () => {},
    });
    expect(failed).toMatchObject({ ok: false, aborted: false, configError: true, text: "", reasoning: "" });
    expect(failed.error).toMatch(/无法读取.*配置/);
    expect(failed.error).toMatch(/本轮未执行/);
    expect(prompts(readLog())).toEqual([]);
    expect(requests(readLog(), "session/set_config_option")).toEqual([]);
  });

  it("停止后迟到的 prompt 通知不进入正文，会话仍可供下一轮加载并执行", async () => {
    process.env.LOOP_ACP_SCENARIO = JSON.stringify({ cancelTailMs: 80 });
    const controller = new AbortController();
    const events: string[] = [];
    const pending = runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "hang-now",
      signal: controller.signal,
      onEvent: (event) => events.push(event.text),
    });
    const entries = await waitFor((items) => items.some((entry) => entry.event === "prompt"));
    const sessionId = entries.find((entry) => entry.event === "prompt")!.sessionId!;
    // 等取消前的正文确实到达，再中断，验证之后迟到内容被隔离。
    const deadline = Date.now() + 1_500;
    while (events.length === 0 && Date.now() < deadline) await sleep(10);
    expect(events).toEqual(["before-cancel"]);
    controller.abort();
    const stopped = await pending;
    expect(stopped).toMatchObject({ ok: false, aborted: true, text: "before-cancel", sessionId });
    await sleep(140);
    expect(events).toEqual(["before-cancel"]);

    const resumed = await runAcpTurn({
      kind: "opencode",
      bin,
      cwd: dir,
      prompt: "next-turn",
      sessionId,
      model: "opencode/fast",
      onEvent: () => {},
    });
    expect(resumed.ok).toBe(true);
    expect(resumed.sessionId).toBe(sessionId);
    const after = readLog();
    expect(after.some((entry) => entry.event === "late-cancel-response")).toBe(true);
    expect(prompts(after).map((entry) => [entry.text, entry.sessionId])).toEqual([
      ["hang-now", sessionId],
      ["next-turn", sessionId],
    ]);
  });
});
