/**
 * ACP 执行器：把一个来自「外部 CLI 智能体」的回合交给 `opencode acp` 的 JSON-RPC 进程。
 *
 * 与外部 CLI 文本模式的差别（这是「思考历程 / 工具进程 / 逐字流」能不能出来的分水岭）：
 *   · 文本模式（run --format json）：一条 text 事件 = 整段回答，思考块还要另开开关；
 *   · ACP：agent_thought_chunk / agent_message_chunk / tool_call(_update) 都是独立通知，
 *     天然逐字、天然有工具生命周期 —— T3 Code 用的就是这一层。
 *
 * 进程复用：同一 CLI 的 ACP 子进程在会话期内保持存活（首次 ~1s 启动，之后每条消息都是即时）。
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  acpCommandFor,
  chooseAcpPermissionReply,
  encodeAcpRequest,
  encodeAcpResponse,
  filterOwnModels,
  mapAcpUpdate,
  parseAcpLine,
  readAcpPromptResult,
  isFreeModel,
  readAcpSessionId,
  splitModelLabel,
  type CliModelOption,
  type ExternalCliEvent,
} from "loopsoar-core/externalCli";
import { resolveAllExecutables, resolveExecutable } from "./externalCliRunner.js";

export interface AcpRunInput {
  /** 哪个 CLI（决定 acp 子命令与额外参数）。 */
  kind: string;
  /** 可执行文件（缺省用 PATH 里同名命令）。 */
  bin?: string;
  /** 工作目录。 */
  cwd: string;
  prompt: string;
  /** 复用的 ACP 会话 id（有就 session/load，没有就 session/new）。 */
  sessionId?: string;
  /** 模型（ACP 的 configOption：设为当前会话的模型）。 */
  model?: string;
  /** 推理档位（模型的属性：设置前要知道该模型支持哪些，失败静默）。 */
  reasoningEffort?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onEvent: (event: ExternalCliEvent) => void;
  /** 新会话 id（调用方落盘，下次 session/load 续接）。 */
  onSessionId?: (sessionId: string) => void;
}

export interface AcpRunResult {
  ok: boolean;
  aborted: boolean;
  text: string;
  reasoning: string;
  error?: string;
  sessionId?: string;
  /** prompt result 带的真实用量（含 thoughtTokens）。 */
  usage?: { inputTokens?: number; outputTokens?: number; thoughtTokens?: number; totalTokens?: number };
  /**
   * 模型/档位设置失败（配置类错误）。调用方不得回退到文本 CLI 用默认模型继续跑：
   * 用户选了 A 却实际跑了 B，比直接报错更糟。
   */
  configError?: boolean;
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

/** 一个活着的 ACP 子进程（按可执行路径缓存，避免每条消息重启）。 */
interface AcpProcess {
  child: ChildProcess;
  bin: string;
  buffer: string;
  /** 最近一段 stderr（用于把「启动即退出」的真实原因带进错误里）。 */
  stderrTail: string;
  pending: Map<number, (value: { result?: unknown; error?: { message?: string } }) => void>;
  nextId: number;
  listeners: Set<(update: Record<string, unknown>) => void>;
  ready: boolean;
  /** 并发首轮/预热共用一次握手；取消只影响等待者，不打断其他人的初始化。 */
  initializing: Promise<{ result?: unknown; error?: { message?: string } }> | null;
}

const processes = new Map<string, AcpProcess>();

/**
 * 常驻预热池。
 *
 * 用户要的是「添加过的 CLI 服务算启动加载项，启动后就常驻」——
 * 这里就是那件事：进程 + 握手 + 一个空会话都提前建好，之后：
 *   · 聊天发消息 → 直接 session/prompt；
 *   · 换模型读档位 → 直接在同一会话里 set_config_option，不再新建会话（这是之前那 3s 的来源）。
 *
 * 空闲回收：超过 IDLE_TTL_MS 没有任何请求的进程会被关掉（用户可能只是打开过一次设置页，
 * 不能让一堆 agent 进程整夜挂着）。被回收后下次用到会重新预热。
 */
const IDLE_TTL_MS = 30 * 60 * 1000;
const lastUsedAt = new Map<string, number>();
/** 每个常驻进程配一个「探测用会话」，避免每次读档位都新建。 */
const probeSessions = new Map<string, string>();
/**
 * 探测会话的 configOptions 缓存（模型清单 + 当前档位项都在里面）。
 * 常驻之后它就是「启动加载项」的产物：打开菜单不再触发任何进程创建。
 */
const probeConfigOptions = new Map<string, unknown[]>();
let idleTimer: NodeJS.Timeout | null = null;
/** 同一 CLI 的并发预热共享同一次握手/建会话，避免把打开菜单变成 N 次 session/new。 */
const warmups = new Map<string, Promise<AcpWarmResult>>();
/** 同一「执行者+模型」的档位探测并发去重；不同模型互不排队。 */
const effortInflight = new Map<string, Promise<AcpEffortsResult>>();

export interface AcpWarmResult {
  ok: boolean;
  ms: number;
  error?: string;
  /** 实际握手成功的可执行文件（可能与配置里写的不同，例如旧 shim 失效后自动切换）。 */
  bin?: string;
  /** 实际进程/探测会话的缓存键（`${kind}::${实际bin}`）。 */
  cacheKey?: string;
}

/** 启动失败的候选在这个窗口内跳过（不每条消息都去撞一次坏入口）；过期后重试以适配应用升级。 */
const FAILED_TTL_MS = 2 * 60 * 1000;
const STDERR_CAP = 2000;
/** 配置身份（kind + 档案里写的 bin）→ 实际握手成功的 bin。 */
const resolvedBins = new Map<string, string>();
/** 规范化路径 → 最近一次启动/握手失败信息。 */
const failedBins = new Map<string, { at: number; reason: string }>();

export type AcpBinHealedHandler = (info: { kind: string; previousBin: string; bin: string }) => void;
let onBinHealed: AcpBinHealedHandler | null = null;
/** 装配层注入：ACP 自动切换到可用入口后，把新路径写回智能体档案（修好配置，下一轮不再探测坏入口）。 */
export function setAcpBinHealedHandler(handler: AcpBinHealedHandler | null): void {
  onBinHealed = handler;
}

function configKeyOf(kind: string, explicit?: string): string {
  return `${kind}::${(explicit ?? "").trim()}`;
}

function procKeyOf(kind: string, bin: string): string {
  return `${kind}::${bin}`;
}

function canonicalPath(bin: string): string {
  const located = resolveExecutable(bin) ?? bin;
  try {
    const real = fs.realpathSync.native(located);
    return process.platform === "win32" ? real.toLowerCase() : real;
  } catch {
    const abs = path.resolve(located);
    return process.platform === "win32" ? abs.toLowerCase() : abs;
  }
}

/** 供装配层比较档案里的 cliBin 与实际可用入口（同一文件的不同写法视为相同）。 */
export function canonicalAcpBin(bin: string): string {
  return canonicalPath(bin);
}

/** 某份配置最近一次握手成功的入口（没有就是还没探明）；文本回退也应优先用它。 */
export function resolvedAcpBin(kind: string, explicit?: string): string | undefined {
  return resolvedBins.get(configKeyOf(kind, explicit));
}

function touch(key: string): void {
  lastUsedAt.set(key, Date.now());
  if (idleTimer) return;
  idleTimer = setInterval(() => {
    const now = Date.now();
    for (const [cacheKey, at] of [...lastUsedAt.entries()]) {
      if (now - at < IDLE_TTL_MS) continue;
      const proc = processes.get(cacheKey);
      if (proc) {
        try { proc.child.kill(); } catch { /* 已退出 */ }
        processes.delete(cacheKey);
      }
      probeSessions.delete(cacheKey);
      probeConfigOptions.delete(cacheKey);
      lastUsedAt.delete(cacheKey);
    }
    if (processes.size === 0 && idleTimer) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
  }, 60_000);
  idleTimer.unref?.();
}

function acpArgsFor(bin: string, kind: string): { command: string; args: string[]; verbatim?: boolean } {
  const acp = acpCommandFor(kind)?.args ?? ["acp"];
  const viaShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  // cmd /s /c 会剥掉首尾各一个引号：入口路径带空格时必须自己包成 ""bin" args" 再整体传入，
  // 否则 `Parent file\mock.cmd` 会被 cmd 在空格处截断（真实安装目录同样可能含空格）。
  return viaShell
    ? { command: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `""${bin}" ${acp.join(" ")}"`], verbatim: true }
    : { command: bin, args: acp };
}

/** 找到 opencode 的可执行文件（设置页里已探测到的路径优先）。 */
export function resolveAcpBin(explicit?: string, kind = "opencode"): string {
  const trimmed = explicit?.trim();
  if (trimmed) return resolveExecutable(trimmed) ?? trimmed;
  return resolveExecutable(kind) || kind;
}

/**
 * 某家 CLI 的候选可执行文件：档案里写的入口优先，其次是 PATH 里能找到的**全部**同名入口。
 *
 * 现实依据：Hermes 更新后旧目录 `Local\hermes\bin\hermes.exe` 成了启动即退出的 shim，
 * 但真正的别名 `WindowsApps\hermes.exe` 仍在 PATH。只认第一个命中就会永久失败；
 * 逐个握手、谁先成功用谁，用户无需手动去设置页改路径。
 */
export function acpCandidateBins(kind: string, explicit?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string | null | undefined): void => {
    const value = raw?.trim();
    if (!value) return;
    const located = resolveExecutable(value);
    const abs = located ?? (fs.existsSync(value) ? path.resolve(value) : value);
    const canon = canonicalPath(abs);
    if (seen.has(canon)) return;
    seen.add(canon);
    out.push(abs);
  };
  if (explicit?.trim()) push(explicit);
  for (const hit of resolveAllExecutables(kind)) push(hit);
  if (out.length === 0) push(kind);
  return out;
}

function dispatch(proc: AcpProcess, line: string): void {
  const inbound = parseAcpLine(line);
  if (!inbound) return;
  if (inbound.kind === "response") {
    const resolve = proc.pending.get(inbound.id);
    if (resolve) {
      proc.pending.delete(inbound.id);
      resolve({ ...(inbound.result !== undefined ? { result: inbound.result } : {}), ...(inbound.error ? { error: inbound.error } : {}) });
    }
    return;
  }
  if (inbound.kind === "request") {
    // agent 反过来问我们（权限/询问）：尚未接入用户审批桥，默认选拒绝项，绝不自动放行。
    if (/permission/i.test(inbound.method)) {
      const reply = chooseAcpPermissionReply(inbound.params);
      proc.child.stdin?.write(encodeAcpResponse(inbound.id, reply ? { outcome: "selected", optionId: reply.optionId } : { outcome: "cancelled" }));
      return;
    }
    proc.child.stdin?.write(encodeAcpResponse(inbound.id, {}));
    return;
  }
  if (inbound.kind === "notification") {
    if (inbound.method !== "session/update") return;
    const update = {
      ...((inbound.params.update ?? {}) as Record<string, unknown>),
      ...(typeof inbound.params.sessionId === "string" ? { sessionId: inbound.params.sessionId } : {}),
    };
    for (const listener of proc.listeners) listener(update);
  }
}

function ensureProcess(bin: string, kind: string): AcpProcess {
  const cacheKey = procKeyOf(kind, bin);
  const existing = processes.get(cacheKey);
  // 握手尚未完成也是同一个活进程：并发的预热/首轮必须等它，而不是把前者杀掉再起一个。
  if (existing && existing.child.exitCode === null) return existing;
  if (existing) {
    try { existing.child.kill(); } catch { /* 已退出 */ }
    processes.delete(cacheKey);
    probeSessions.delete(cacheKey);
    probeConfigOptions.delete(cacheKey);
  }
  const { command, args, verbatim } = acpArgsFor(bin, kind);
  const child = spawn(command, args, { cwd: process.cwd(), env: process.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], windowsVerbatimArguments: verbatim });
  const proc: AcpProcess = { child, bin: cacheKey, buffer: "", stderrTail: "", pending: new Map(), nextId: 1, listeners: new Set(), ready: false, initializing: null };
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    proc.buffer += chunk;
    let index = proc.buffer.indexOf("\n");
    while (index >= 0) {
      const line = proc.buffer.slice(0, index);
      proc.buffer = proc.buffer.slice(index + 1);
      dispatch(proc, line);
      index = proc.buffer.indexOf("\n");
    }
  });
  // stderr 以前完全丢弃：坏入口静默 exit 1 时只剩一句「进程已退出」，根本看不出为什么。
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    proc.stderrTail = (proc.stderrTail + chunk).slice(-STDERR_CAP);
  });
  let retired = false;
  const withStderr = (message: string): string => {
    const tail = proc.stderrTail.trim();
    if (!tail) return message;
    return `${message}（stderr: ${tail.replace(/\s+/g, " ").slice(-600)}）`;
  };
  const retire = (message: string): void => {
    if (retired) return;
    retired = true;
    // 旧进程迟到退出时不能删掉它已经被替换后的新进程/新探测会话。
    if (processes.get(cacheKey) === proc) {
      processes.delete(cacheKey);
      probeSessions.delete(cacheKey);
      probeConfigOptions.delete(cacheKey);
      lastUsedAt.delete(cacheKey);
    }
    const enriched = withStderr(message);
    for (const resolve of [...proc.pending.values()]) resolve({ error: { message: enriched } });
    proc.pending.clear();
  };
  child.on("exit", (code, sig) =>
    retire(code !== null ? `ACP 进程已退出（退出码 ${code}）` : `ACP 进程已退出（信号 ${sig ?? "未知"}）`),
  );
  child.on("error", (err) => retire(err.message));
  child.stdin?.on("error", (err) => retire(err.message));
  processes.set(cacheKey, proc);
  touch(cacheKey);
  return proc;
}

/**
 * 预热一个 CLI：起进程 + 握手 + 建一个探测会话，之后所有「读模型/读档位」都复用它。
 *
 * 为什么要建探测会话：读 configOptions 必须先有会话，而**会话本身**才是那 3s 里的大头
 * （进程启动 ~1s、握手 ~0.2s、session/new ~1s）。把它留在池里，第二次查询就只剩 RPC 往返。
 */
type ReadyProcess =
  | { ok: true; proc: AcpProcess; bin: string; cacheKey: string }
  | { ok: false; aborted?: boolean; error: string };

/**
 * 拿到一个「握手已经成功」的 ACP 进程：按候选顺序探测，坏入口（秒退/握手报错）会被记下并跳过。
 *
 * 为什么握手也要纳入探测：Hermes 更新后留下的旧 shim 会静默 exit 1，而 WindowsApps
 * 下的真别名能正常完成 initialize。只有真的发一轮 JSON-RPC 才能知道哪个入口可用。
 */
async function ensureReadyProcess(kind: string, explicit?: string, signal?: AbortSignal): Promise<ReadyProcess> {
  const cfgKey = configKeyOf(kind, explicit);
  const candidates = acpCandidateBins(kind, explicit);
  const cached = resolvedBins.get(cfgKey);
  const ordered = cached
    ? [cached, ...candidates.filter((bin) => canonicalPath(bin) !== canonicalPath(cached))]
    : candidates;
  const now = Date.now();
  let fresh = ordered.filter((bin) => {
    const failed = failedBins.get(canonicalPath(bin));
    return !failed || now - failed.at > FAILED_TTL_MS;
  });
  // 全部都在冷却名单里时不空等：清掉冷却，再给每个候选一次机会（应用升级后能自动恢复）。
  if (fresh.length === 0) {
    for (const bin of ordered) failedBins.delete(canonicalPath(bin));
    fresh = ordered;
  }
  const failures: string[] = [];
  for (const bin of fresh) {
    if (signal?.aborted) return { ok: false, aborted: true, error: "用户已停止" };
    let proc: AcpProcess;
    try {
      proc = ensureProcess(bin, kind);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      failedBins.set(canonicalPath(bin), { at: Date.now(), reason });
      failures.push(`${bin}：${reason}`);
      continue;
    }
    const init = proc.ready ? {} : await waitUnlessAborted(ensureInitialized(proc), signal);
    if (signal?.aborted) return { ok: false, aborted: true, error: "用户已停止" };
    if (!init) return { ok: false, aborted: true, error: "用户已停止" };
    if (!init.error) {
      const previous = resolvedBins.get(cfgKey);
      resolvedBins.set(cfgKey, bin);
      failedBins.delete(canonicalPath(bin));
      touch(procKeyOf(kind, bin));
      const configured = explicit?.trim();
      if (configured && previous !== bin) {
        const configuredResolved = resolveAcpBin(configured, kind);
        if (canonicalPath(configuredResolved) !== canonicalPath(bin)) {
          try {
            onBinHealed?.({ kind, previousBin: configuredResolved, bin });
          } catch {
            // 自愈回调失败不影响本轮执行
          }
        }
      }
      return { ok: true, proc, bin, cacheKey: procKeyOf(kind, bin) };
    }
    const reason = init.error.message ?? "握手失败";
    const cacheKey = procKeyOf(kind, bin);
    if (resolvedBins.get(cfgKey) === bin) resolvedBins.delete(cfgKey);
    failedBins.set(canonicalPath(bin), { at: Date.now(), reason });
    try { proc.child.kill(); } catch { /* 已退出 */ }
    processes.delete(cacheKey);
    probeSessions.delete(cacheKey);
    probeConfigOptions.delete(cacheKey);
    lastUsedAt.delete(cacheKey);
    failures.push(`${bin}：${reason}`);
  }
  return { ok: false, error: failures.join("；") || "找不到可用的 ACP 可执行文件" };
}

export async function prewarmAcp(input: { kind: string; bin?: string }): Promise<AcpWarmResult> {
  const cfgKey = configKeyOf(input.kind, input.bin);
  const running = warmups.get(cfgKey);
  if (running) {
    const active = resolvedBins.get(cfgKey);
    if (active) touch(procKeyOf(input.kind, active));
    return running;
  }
  let job: Promise<AcpWarmResult>;
  job = warmOnce(input.kind, input.bin).finally(() => {
    if (warmups.get(cfgKey) === job) warmups.delete(cfgKey);
  });
  warmups.set(cfgKey, job);
  return job;
}

async function warmOnce(kind: string, explicit?: string): Promise<AcpWarmResult> {
  const startedAt = Date.now();
  try {
    const ready = await ensureReadyProcess(kind, explicit);
    if (!ready.ok) return { ok: false, ms: Date.now() - startedAt, error: ready.error };
    const { proc, bin, cacheKey } = ready;
    if (!probeSessions.has(cacheKey) || !probeConfigOptions.has(cacheKey)) {
      // 冷启动会话可能很慢（Hermes 首会话会先等远端模型目录超时 ~19s）；30s 余量太小，偶发超时。
      const created = await call(proc, "session/new", { cwd: process.cwd(), mcpServers: [] }, 90_000);
      if (created.error) {
        return { ok: false, ms: Date.now() - startedAt, error: `创建探测会话失败：${created.error.message ?? "未知错误"}`, bin, cacheKey };
      }
      const sessionId = readAcpSessionId(created.result);
      if (!sessionId) return { ok: false, ms: Date.now() - startedAt, error: "ACP 未返回探测会话 id", bin, cacheKey };
      probeSessions.set(cacheKey, sessionId);
      const fresh = ((created.result ?? {}) as Record<string, unknown>).configOptions;
      // 空数组也是有效结果：标记「已读」，避免每次查询都再新建一次 session/new。
      probeConfigOptions.set(cacheKey, Array.isArray(fresh) ? fresh : []);
    }
    touch(cacheKey);
    return { ok: true, ms: Date.now() - startedAt, bin, cacheKey };
  } catch (err) {
    return { ok: false, ms: Date.now() - startedAt, error: err instanceof Error ? err.message : String(err) };
  }
}

function call(proc: AcpProcess, method: string, params: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<{ result?: unknown; error?: { message?: string } }> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ error: { message: "用户已停止" } });
      return;
    }
    const id = proc.nextId++;
    const finish = (value: { result?: unknown; error?: { message?: string } }): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = (): void => {
      if (!proc.pending.has(id)) return;
      proc.pending.delete(id);
      finish({ error: { message: "用户已停止" } });
    };
    const timer = setTimeout(() => {
      if (!proc.pending.has(id)) return;
      proc.pending.delete(id);
      finish({ error: { message: `ACP 调用超时：${method}` } });
    }, timeoutMs);
    proc.pending.set(id, (value) => {
      finish(value);
    });
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      proc.child.stdin?.write(encodeAcpRequest({ jsonrpc: "2.0", id, method, params }));
    } catch {
      if (proc.pending.delete(id)) finish({ error: { message: "ACP 进程已退出" } });
    }
  });
}

type AcpCallResult = { result?: unknown; error?: { message?: string } };

/** 单进程只发一次 initialize。晚到者（包括已被停止的回合之外的正常调用）直接复用同一个握手。 */
function ensureInitialized(proc: AcpProcess): Promise<AcpCallResult> {
  if (proc.ready) return Promise.resolve({});
  if (proc.initializing) return proc.initializing;
  let pending: Promise<AcpCallResult>;
  pending = call(proc, "initialize", { protocolVersion: 1, clientCapabilities: {} }, 60_000)
    .then((init) => {
      if (!init.error) proc.ready = true;
      return init;
    })
    .finally(() => {
      if (proc.initializing === pending) proc.initializing = null;
    });
  proc.initializing = pending;
  return pending;
}

/** 等共享初始化，但用户停止时立刻结束等待（后台初始化仍可给下一轮复用）。 */
function waitUnlessAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const onAbort = (): void => {
      finish(undefined);
    };
    const finish = (value: T | undefined): void => {
      signal.removeEventListener("abort", onAbort);
      resolve(value);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(finish, () => finish(undefined));
  });
}

type AcpConfigRecord = Record<string, unknown>;

function isConfigRecord(value: unknown): value is AcpConfigRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** 读取 result.configOptions：缺失返回 null，与「空清单」区分开。 */
function readAcpConfigOptions(result: unknown): unknown[] | null {
  if (!isConfigRecord(result)) return null;
  return Array.isArray(result.configOptions) ? result.configOptions : null;
}

/** 展开一个 select 配置项的候选项（兼容分组写法），按上游顺序去重。 */
function configOptionEntries(option: unknown): AcpConfigRecord[] {
  if (!isConfigRecord(option)) return [];
  const entries: AcpConfigRecord[] = [];
  const seen = new Set<string>();
  const push = (item: AcpConfigRecord, rawValue: string): void => {
    const value = rawValue.trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    entries.push({ ...item, value });
  };
  const visit = (items: unknown): void => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (typeof item === "string") {
        push({}, item);
        continue;
      }
      if (!isConfigRecord(item)) continue;
      if (typeof item.value === "string") {
        push(item, item.value);
        continue;
      }
      if (Array.isArray(item.options)) visit(item.options);
    }
  };
  visit(option.options);
  return entries;
}

function findConfigOption(options: readonly unknown[], id: string): AcpConfigRecord | undefined {
  for (const raw of options) {
    if (isConfigRecord(raw) && raw.id === id) return raw;
  }
  return undefined;
}

/**
 * 找到当前会话声明的推理档位配置。
 *
 * ACP 各家对同一概念的命名并不统一：OpenCode 用 `effort`，Hermes 用
 * `reasoning_effort`（category 为 `thought_level`）。不能只认旧名字，否则
 * 会话明明提供了档位，菜单却当作“没有档位”。优先认准确的 id，再按 ACP 的
 * 标准类别兜底；返回的整条 option 用于取得实际 configId 和合法取值。
 */
function findEffortConfigOption(options: readonly unknown[]): AcpConfigRecord | undefined {
  for (const id of ["effort", "reasoning_effort", "reasoningEffort", "thought_level"]) {
    const exact = findConfigOption(options, id);
    if (exact) return exact;
  }
  for (const raw of options) {
    if (isConfigRecord(raw) && typeof raw.id === "string" && raw.id && (raw.category === "thought_level" || raw.category === "effort")) {
      return raw;
    }
  }
  return undefined;
}

/** 某个 select 配置项的合法取值（只来自上游 configOptions，不查静态表）。 */
export function configOptionValues(option: unknown): string[] {
  return configOptionEntries(option).map((entry) => String(entry.value));
}

/**
 * 把请求里的模型值映射到当前会话 configOptions 实际声明的合法取值。
 * 精确匹配优先；仅大小写不同且唯一命中时归一；找不到返回 null（不猜、不静默降级）。
 */
export function resolveAcpModelValue(options: readonly unknown[], requested: string): string | null {
  const want = requested.trim();
  if (!want) return null;
  const model = findConfigOption(options, "model");
  if (!model) return null;
  const values = configOptionValues(model);
  if (values.includes(want)) return want;
  const lower = want.toLowerCase();
  const folded = values.filter((value) => value.toLowerCase() === lower);
  return folded.length === 1 ? folded[0]! : null;
}

/** 上游声明的当前取值；缺失或类型不对都视为「未确认」，不能猜它已经切过去了。 */
function configOptionCurrentValue(option: unknown): string | undefined {
  if (!isConfigRecord(option) || typeof option.currentValue !== "string") return undefined;
  return option.currentValue.trim() || undefined;
}

export async function runAcpTurn(input: AcpRunInput): Promise<AcpRunResult> {
  let text = "";
  let reasoning = "";
  let sessionId = input.sessionId ?? "";
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const signal = input.signal;
  const stopped = (): AcpRunResult => ({ ok: false, aborted: true, text, reasoning, ...(sessionId ? { sessionId } : {}) });
  const configError = (error: string): AcpRunResult => ({
    ok: false,
    aborted: false,
    text,
    reasoning,
    ...(sessionId ? { sessionId } : {}),
    error,
    configError: true,
  });
  // 停止必须在每一个握手/新建会话的等待点生效，不能先等几十秒再进入prompt。
  if (signal?.aborted) return stopped();

  // 握手 + 坏入口自动切换：先在候选里找到真正能完成 initialize 的那个进程。
  const ready = await ensureReadyProcess(input.kind, input.bin, signal);
  if (signal?.aborted || (!ready.ok && ready.aborted)) return stopped();
  if (!ready.ok) {
    return { ok: false, aborted: false, text: "", reasoning: "", error: `ACP 初始化失败：${ready.error}` };
  }
  const proc = ready.proc;
  if (signal?.aborted) return stopped();

  /** 当前会话最近一次上游返回的 configOptions；null = 上游没给，不能拿探测缓存冒充。 */
  let configOptions: unknown[] | null = null;
  if (sessionId) {
    const loaded = await call(proc, "session/load", { sessionId, cwd: input.cwd, mcpServers: [] }, 60_000, signal);
    if (signal?.aborted) return stopped();
    if (loaded.error) sessionId = "";
    else configOptions = readAcpConfigOptions(loaded.result);
  }
  let isNewSession = false;
  if (!sessionId) {
    isNewSession = true;
    // Hermes 首次 session/new 可能要等远端模型目录超时（实测 ~19s），留足余量避免“时好时坏”。
    const created = await call(proc, "session/new", { cwd: input.cwd, mcpServers: [] }, 90_000, signal);
    if (signal?.aborted) return stopped();
    if (created.error) {
      return { ok: false, aborted: false, text: "", reasoning: "", error: `创建 ACP 会话失败：${created.error.message ?? "未知错误"}` };
    }
    sessionId = readAcpSessionId(created.result);
    if (!sessionId) return { ok: false, aborted: false, text: "", reasoning: "", error: "ACP 未返回会话 id" };
    configOptions = readAcpConfigOptions(created.result);
    input.onSessionId?.(sessionId);
  }

  /**
   * **应用模型**：ACP 的 session/new 只是「新建会话」，它用的是该 CLI 自己的默认模型；
   * 用户在菜单里挑的模型必须显式写进去，否则「拉得到模型却用不了」——
   * 这正是用户反馈的现象：列表里有 395 个，点了却还是默认模型在跑。
   *
   * 方法名是 `session/set_config_option`（实测可用；`session/set_model` 返回 Method not found）。
   *
   * 模型是用户明确选的执行配置：先在本会话的 configOptions 里校验/归一取值，
   * 上游拒绝时**直接以配置错误结束本轮**，不再「旁注一句然后用默认模型继续」——
   * 那会让用户以为选中的模型跑了，实际跑的是另一个。调用方看到 configError 也不得回退文本模式。
   */
  let appliedModel: string | undefined;
  if (input.model) {
    const requested = input.model.trim();
    if (!requested) return configError("模型选择为空，本轮未执行");
    // 没有 configOptions 就无法确认合法取值或切换结果；原样透传可能被上游拒绝，或用默认模型冒充选中项。
    if (configOptions === null) {
      return configError(`模型不可用：无法读取 ${input.kind} 当前会话的配置，不能确认「${requested}」，本轮未执行；请在模型菜单重新选择`);
    }
    const modelValue = resolveAcpModelValue(configOptions, requested);
    if (!modelValue) {
      return configError(`模型不可用：${input.kind} 当前会话没有提供「${requested}」，本轮未执行；请在模型菜单重新选择`);
    }
    const currentModel = configOptionCurrentValue(findConfigOption(configOptions, "model"));
    if (currentModel !== modelValue) {
      const applied = await call(proc, "session/set_config_option", { sessionId, configId: "model", value: modelValue }, 30_000, signal);
      if (signal?.aborted) return stopped();
      if (applied.error) {
        return configError(`模型切换失败（${applied.error.message ?? "未知原因"}）：${input.kind} 未接受「${requested}」，本轮未执行；会话仍保留原模型`);
      }
      const afterModel = readAcpConfigOptions(applied.result);
      if (!afterModel) {
        return configError(`模型切换未确认（${input.kind} 未返回会话配置）：不能确认已应用「${requested}」，本轮未执行；会话仍保留原模型`);
      }
      const confirmed = configOptionCurrentValue(findConfigOption(afterModel, "model"));
      if (confirmed !== modelValue) {
        return configError(`模型切换未生效（${input.kind} 当前模型为「${confirmed ?? "未声明"}」）：不能确认已应用「${requested}」，本轮未执行；会话仍保留原模型`);
      }
      configOptions = afterModel;
    }
    appliedModel = modelValue;
  }

  /**
   * 档位必须**在设完模型之后**再设：`effort` 这一项是否存在取决于模型
   * （deepseek 有 low/high/max，big-pickle 没有）。只发当前模型 configOptions 里声明的值；
   * 没有这一项或值不在清单里就视为配置错误，不硬塞、不假装切档成功。
   */
  if (input.reasoningEffort) {
    const requestedEffort = input.reasoningEffort.trim();
    if (requestedEffort) {
      if (configOptions === null) {
        return configError(`推理档位不可用：无法读取模型 ${appliedModel ?? "当前模型"} 的会话配置，不能确认「${requestedEffort}」，本轮未执行；请重新选择档位`);
      }
      const effortOption = findEffortConfigOption(configOptions);
      const values = effortOption ? configOptionValues(effortOption) : [];
      const allowed = values.includes(requestedEffort)
        ? requestedEffort
        : values.find((value) => value.toLowerCase() === requestedEffort.toLowerCase());
      if (!allowed) {
        return configError(`推理档位不可用：模型 ${appliedModel ?? "当前模型"} 不支持「${requestedEffort}」，本轮未执行；请重新选择档位`);
      }
      const effortValue = allowed;
      const effortConfigId = String(effortOption!.id);
      if (configOptionCurrentValue(effortOption) !== effortValue) {
        const appliedEffort = await call(proc, "session/set_config_option", { sessionId, configId: effortConfigId, value: effortValue }, 15_000, signal);
        if (signal?.aborted) return stopped();
        if (appliedEffort.error) {
          return configError(`推理档位切换失败（${appliedEffort.error.message ?? "未知原因"}）：模型 ${appliedModel ?? "当前模型"} 未接受「${effortValue}」，本轮未执行`);
        }
        const afterEffort = readAcpConfigOptions(appliedEffort.result);
        if (!afterEffort) {
          return configError(`推理档位切换未确认（${input.kind} 未返回会话配置）：不能确认模型 ${appliedModel ?? "当前模型"} 已应用「${effortValue}」，本轮未执行`);
        }
        const confirmed = configOptionCurrentValue(findEffortConfigOption(afterEffort));
        if (confirmed !== effortValue) {
          return configError(`推理档位切换未生效（当前档位为「${confirmed ?? "未声明"}」）：不能确认模型 ${appliedModel ?? "当前模型"} 已应用「${effortValue}」，本轮未执行`);
        }
        configOptions = afterEffort;
      }
    }
  }

  const listener = (update: Record<string, unknown>): void => {
    if (signal?.aborted) return;
    // 同一 CLI 进程可同时跑不同会话；别的会话的更新不能漏进本轮气泡。
    const owner = typeof update.sessionId === "string" ? update.sessionId : "";
    if (owner && owner !== sessionId) return;
    for (const event of mapAcpUpdate(update)) {
      if (event.type === "text") text += event.text;
      if (event.type === "reasoning") reasoning += event.text;
      input.onEvent(event);
    }
  };
  proc.listeners.add(listener);

  const onAbort = (): void => {
    // ACP 的中断是通知（session/cancel），不是杀进程：保留会话可续。
    try { proc.child.stdin?.write(encodeAcpRequest({ jsonrpc: "2.0", id: proc.nextId++, method: "session/cancel", params: { sessionId } })); } catch { /* 进程已退 */ }
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const result = await call(proc, "session/prompt", { sessionId, prompt: [{ type: "text", text: input.prompt }] }, timeoutMs, signal);
  proc.listeners.delete(listener);
  signal?.removeEventListener("abort", onAbort);
  // prompt 的中断立即以 aborted 结算；迟到的响应/通知不能再写进这一轮。
  if (signal?.aborted) return stopped();

  if (result.error) {
    return { ok: false, aborted: false, text, reasoning, sessionId, error: result.error.message ?? "ACP 回合失败" };
  }
  const meta = readAcpPromptResult(result.result);
  // prompt 的 result 只带 stopReason；正文与思考已经在通知里累积好了。
  return {
    ok: meta.stopReason !== "cancelled",
    aborted: meta.stopReason === "cancelled",
    text,
    reasoning,
    sessionId,
    usage: meta.usage,
  };
}

/**
 * 用 ACP 读「这家 CLI 自己有哪些模型」。
 *
 * 为什么这是最通用的一条：`session/new` 的 result 里带 `configOptions`，
 * 其中 `id === "model"` 的那一项就是完整模型清单（opencode 395 条、hermes 209 条）。
 * 它来自 CLI 自己，不依赖各家有没有 `models` 子命令 —— 这对「刚下载的新 CLI」尤其重要。
 *
 * 常驻：探测会话建好后一直留在池里（`probeSessions`），清单也一并缓存（`probeConfigOptions`），
 * 第二次起就是纯读内存 —— 用户要的「CLI 服务算启动加载项」就是这件事。
 */
/**
 * 这一家 CLI「自己的」provider 名。
 *
 * 为什么需要：ACP 的 model 列表是「所有已认证 provider」的合集（opencode 实测 395 条里
 * 只有 13 条是它自己的）。用户明确要求**只填对应提供方的上游数据**，
 * 所以这里记住本家名字，列表按它过滤。
 *
 * 命名规律（按预设 kind）：claude→anthropic 之外的都用自己的 kind 名；
 * hermes 用自己的 provider（hermes 的 ACP 只暴露它自己的）。认不出就返回空数组，
 * 由调用方保持原样而不误删。
 */
export async function listAcpModels(input: { kind: string; bin?: string }): Promise<{
  ok: boolean;
  models: string[];
  /**
   * 带展示信息与来源的条目：
   *   · `label` 是上游给人看的名字（"OpenCode API / Muse Ember 1.1 Free"）；
   *   · `name` / `provider` 已经拆好（菜单里只显示 name，provider 当分组标签）；
   *   · `free` 由 core 的 isFreeModel 判定 —— 名字写法各家不同，这是唯一稳定依据。
   */
  entries: { id: string; label: string; name: string; provider: string; free: boolean }[];
  note: string;
  error?: string;
}> {
  const failed = (error: string): {
    ok: false;
    models: [];
    entries: [];
    note: string;
    error: string;
  } => ({ ok: false, models: [], entries: [], note: `ACP 模型清单不可用：${error}`, error });
  const probe = await ensureProbe(input);
  if (!probe.ok) return failed(probe.error);
  const options = probeConfigOptions.get(probe.cacheKey) ?? [];
  const candidates = configOptionEntries(findConfigOption(options, "model"));
  if (candidates.length === 0) return failed("该 CLI 的 ACP 会话未声明可选模型");
  const models: string[] = [];
  const entries: { id: string; label: string; name: string; provider: string; free: boolean }[] = [];
  for (const value of candidates) {
    // ACP 的 configOptions 就是本会话可接收的取值全集；不再按 provider 猜过滤或另拼一套格式。
    const id = String(value.value);
    models.push(id);
    // 上游展示名优先（"Muse Ember 1.1 (FREE)"、"Grok 4.6 (locked)"）——那是用户在自己 CLI 里看到的名字。
    const label = typeof value.name === "string" && value.name.trim() ? value.name.trim() : "";
    const split = splitModelLabel(label || id);
    entries.push({
      id,
      label: label || id,
      name: split.name,
      provider: split.provider || (id.includes("/") ? id.slice(0, id.indexOf("/")) : ""),
      free: isFreeModel(id, label),
    });
  }
  return { ok: true, models, entries, note: `来自 ${input.kind} 的 ACP configOptions（常驻）` };
}

/**
 * 给模型菜单用的 ACP 合法模型清单：只来自当前会话的 configOptions。
 *
 * id 与 session/set_config_option(model) 接受的 value 完全一致；
 * 菜单不会再从 `opencode models` / provider 缓存里混入 ACP 不认的条目。
 */
export async function listAcpModelOptions(input: { kind: string; bin?: string }): Promise<{
  ok: boolean;
  models: CliModelOption[];
  note: string;
  error?: string;
}> {
  const result = await listAcpModels(input);
  if (!result.ok) return { ok: false, models: [], note: result.note, ...(result.error ? { error: result.error } : {}) };
  // OpenCode 的 ACP configOptions 会返回当前所有已认证 provider 的合集；它这个智能体的
  // 模型池只应装 opencode 自家条目。其它 CLI（如 Hermes）的 ACP 清单本身就是自己的池子。
  const ownProviders = input.kind === "opencode" ? (["opencode"] as const) : null;
  const entries = ownProviders ? filterOwnModels(result.entries, ownProviders) : result.entries;
  if (entries.length === 0) {
    return {
      ok: false,
      models: [],
      note: ownProviders ? `ACP 未声明属于 ${ownProviders.join("/")} 的模型` : result.note,
      error: ownProviders ? `ACP 未声明属于 ${ownProviders.join("/")} 的模型` : "ACP 未声明可用模型",
    };
  }
  const models: CliModelOption[] = entries.map((entry) => ({
    id: entry.id,
    label: entry.name || entry.label,
    source: "probe",
    free: entry.free,
    ...(entry.provider ? { group: entry.provider } : {}),
  }));
  const filteredCount = result.entries.length - entries.length;
  return {
    ok: true,
    models,
    note: filteredCount > 0 ? `${result.note}；已隐藏 ${filteredCount} 个非本家 provider 模型` : result.note,
  };
}

export interface AcpEffortsResult {
  ok: boolean;
  options: string[];
  current: string;
  error?: string;
}

/**
 * 读「这个模型自己支持哪些推理档位」。
 *
 * **档位不是全局固定的，而是模型的属性**。实测 opencode：同一会话里把 model 切成
 * `deepseek-v4.1-flash-free` 后 configOptions 会多出一项 `effort`（low/high/max/default）；
 * 换成 `big-pickle` 则**没有**这一项。所以必须按当前模型问一次。
 *
 * 每个查询在常驻进程上开一个独立临时会话（session/new 很快），切模型只改自己的会话：
 * 共享的探测会话及其 `probeConfigOptions` 是模型清单的基线，绝不能被一次档位查询污染。
 * 不同模型并发查询；同一「执行者+模型」的并发请求合并成一次。
 */
export async function listAcpEfforts(input: { kind: string; bin?: string; model?: string }): Promise<AcpEffortsResult> {
  const key = `${configKeyOf(input.kind, input.bin)}::${input.model?.trim() ?? ""}`;
  const running = effortInflight.get(key);
  if (running) return running;
  const job = listAcpEffortsIsolated(input).finally(() => {
    if (effortInflight.get(key) === job) effortInflight.delete(key);
  });
  effortInflight.set(key, job);
  return job;
}

async function listAcpEffortsIsolated(input: { kind: string; bin?: string; model?: string }): Promise<AcpEffortsResult> {
  const failed = (error: string): AcpEffortsResult => ({ ok: false, options: [], current: "", error });
  const probe = await ensureProbe(input);
  if (!probe.ok) return failed(probe.error);
  const cacheKey = probe.cacheKey;
  const proc = processes.get(cacheKey);
  if (!proc) return failed("ACP 探测进程不可用，无法读取推理档位");
  try {
    const created = await call(proc, "session/new", { cwd: process.cwd(), mcpServers: [] }, 90_000);
    if (created.error) return failed(`读取推理档位失败：${created.error.message ?? "创建临时会话失败"}`);
    const sessionId = readAcpSessionId(created.result);
    if (!sessionId) return failed("读取推理档位失败：ACP 未返回临时会话 id");
    let options = readAcpConfigOptions(created.result);
    if (options === null) return failed("读取推理档位失败：ACP 未返回会话 configOptions");
    const wanted = input.model?.trim() ?? "";
    if (wanted) {
      const value = resolveAcpModelValue(options, wanted);
      // 模型不在当前会话的合法取值里：不发 set_config_option（不发就不会误改会话）。
      if (!value) return failed(`模型不可用：${input.kind} 当前会话没有提供「${wanted}」，无法读取其推理档位`);
      if (configOptionCurrentValue(findConfigOption(options, "model")) !== value) {
        const applied = await call(proc, "session/set_config_option", { sessionId, configId: "model", value }, 30_000);
        if (applied.error) {
          return failed(`模型切换失败（${applied.error.message ?? "未知原因"}）：${input.kind} 未接受「${wanted}」，无法读取其推理档位`);
        }
        const next = readAcpConfigOptions(applied.result);
        // 上游没回新配置：无法确认现在是哪个模型的档位，不能拿切模型前的基线冒充。
        if (next === null) return failed(`模型切换未确认（${input.kind} 未返回会话配置）：不能确认已应用「${wanted}」，无法读取其推理档位`);
        const confirmed = configOptionCurrentValue(findConfigOption(next, "model"));
        if (confirmed !== value) {
          return failed(`模型切换未生效（${input.kind} 当前模型为「${confirmed ?? "未声明"}」）：不能确认已应用「${wanted}」，无法读取其推理档位`);
        }
        options = next;
      }
    }
    const effort = findEffortConfigOption(options);
    const values = effort ? configOptionValues(effort) : [];
    const rawCurrent = configOptionCurrentValue(effort);
    // 上游 currentValue 不在声明的合法值里时按「无当前档位」呈现，不能把陈旧值当成已选档位。
    const current = rawCurrent && values.includes(rawCurrent) ? rawCurrent : "";
    return { ok: true, options: values, current };
  } finally {
    touch(cacheKey);
  }
}

/**
 * 确保某家的探测会话就绪，返回它的 cacheKey。
 *
 * 这就是「常驻」的入口：进程、握手、会话三者都只做一次，之后所有查询直接复用。
 * 若进程在空闲回收里被关掉，这里会重新拉起（并从 configOptions 缓存失效开始重建）。
 */
async function ensureProbe(input: { kind: string; bin?: string }): Promise<{ ok: true; cacheKey: string } | { ok: false; error: string }> {
  const warm = await prewarmAcp({ kind: input.kind, ...(input.bin ? { bin: input.bin } : {}) });
  if (!warm.ok || !warm.cacheKey) return { ok: false, error: warm.error ?? "ACP 不可用（无法启动或握手失败）" };
  // 实际可用的入口可能是自动切换后的候选，缓存键必须取预热返回的那个。
  const cacheKey = warm.cacheKey;
  const proc = processes.get(cacheKey);
  const sessionId = probeSessions.get(cacheKey);
  if (!proc || !sessionId || !probeConfigOptions.has(cacheKey)) return { ok: false, error: "ACP 探测会话不可用，请重试" };
  return { ok: true, cacheKey };
}
/** 关闭所有 ACP 子进程（应用退出时调用；测试也用它清理）。 */
export function shutdownAcpProcesses(): void {
  for (const proc of processes.values()) {
    try { proc.child.kill(); } catch { /* 已退出 */ }
  }
  processes.clear();
  probeSessions.clear();
  probeConfigOptions.clear();
  lastUsedAt.clear();
  warmups.clear();
  effortInflight.clear();
  resolvedBins.clear();
  failedBins.clear();
}
