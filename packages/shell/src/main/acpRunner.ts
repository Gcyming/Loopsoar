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
import {
  acpCommandFor,
  chooseAcpPermissionReply,
  encodeAcpRequest,
  encodeAcpResponse,
  mapAcpUpdate,
  parseAcpLine,
  readAcpPromptResult,
  isFreeModel,
  readAcpSessionId,
  splitModelLabel,
  type ExternalCliEvent,
} from "loopsoar-core/externalCli";
import { resolveExecutable } from "./externalCliRunner.js";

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
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

/** 一个活着的 ACP 子进程（按可执行路径缓存，避免每条消息重启）。 */
interface AcpProcess {
  child: ChildProcess;
  bin: string;
  buffer: string;
  pending: Map<number, (value: { result?: unknown; error?: { message?: string } }) => void>;
  nextId: number;
  listeners: Set<(update: Record<string, unknown>) => void>;
  ready: boolean;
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
      lastUsedAt.delete(cacheKey);
    }
    if (processes.size === 0 && idleTimer) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
  }, 60_000);
  idleTimer.unref?.();
}

function acpArgsFor(bin: string, kind: string): { command: string; args: string[] } {
  const acp = acpCommandFor(kind)?.args ?? ["acp"];
  const viaShell = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  return viaShell
    ? { command: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", bin, ...acp] }
    : { command: bin, args: acp };
}

/** 找到 opencode 的可执行文件（设置页里已探测到的路径优先）。 */
export function resolveAcpBin(explicit?: string, kind = "opencode"): string {
  const trimmed = explicit?.trim();
  if (trimmed) return trimmed;
  return resolveExecutable(kind) || kind;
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
    // agent 反过来问我们（权限/询问）：默认挑 allow 选项，避免每个工具都卡一次。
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
    const update = (inbound.params.update ?? {}) as Record<string, unknown>;
    for (const listener of proc.listeners) listener(update);
  }
}

async function ensureProcess(bin: string, kind: string): Promise<AcpProcess> {
  const cacheKey = `${kind}::${bin}`;
  const existing = processes.get(cacheKey);
  if (existing && existing.ready && existing.child.exitCode === null) return existing;
  if (existing) {
    try { existing.child.kill(); } catch { /* 已退出 */ }
    processes.delete(cacheKey);
  }
  const { command, args } = acpArgsFor(bin, kind);
  const child = spawn(command, args, { cwd: process.cwd(), env: process.env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const proc: AcpProcess = { child, bin: cacheKey, buffer: "", pending: new Map(), nextId: 1, listeners: new Set(), ready: false };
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
  child.on("exit", () => {
    processes.delete(cacheKey);
    for (const resolve of proc.pending.values()) resolve({ error: { message: "ACP 进程已退出" } });
    proc.pending.clear();
  });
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
export async function prewarmAcp(input: { kind: string; bin?: string }): Promise<{ ok: boolean; ms: number; error?: string }> {
  const startedAt = Date.now();
  const bin = resolveAcpBin(input.bin, input.kind);
  try {
    const proc = await ensureProcess(bin, input.kind);
    if (!proc.ready) {
      const init = await call(proc, "initialize", { protocolVersion: 1, clientCapabilities: {} }, 20_000);
      if (init.error) return { ok: false, ms: Date.now() - startedAt, error: init.error.message ?? "握手失败" };
      proc.ready = true;
    }
    const cacheKey = `${input.kind}::${bin}`;
    if (!probeSessions.has(cacheKey)) {
      const created = await call(proc, "session/new", { cwd: process.cwd(), mcpServers: [] }, 20_000);
      const sessionId = readAcpSessionId(created.result);
      if (sessionId) probeSessions.set(cacheKey, sessionId);
    }
    touch(cacheKey);
    return { ok: true, ms: Date.now() - startedAt };
  } catch (err) {
    return { ok: false, ms: Date.now() - startedAt, error: err instanceof Error ? err.message : String(err) };
  }
}

function call(proc: AcpProcess, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<{ result?: unknown; error?: { message?: string } }> {
  return new Promise((resolve) => {
    const id = proc.nextId++;
    const timer = setTimeout(() => {
      if (!proc.pending.has(id)) return;
      proc.pending.delete(id);
      resolve({ error: { message: `ACP 调用超时：${method}` } });
    }, timeoutMs);
    proc.pending.set(id, (value) => {
      clearTimeout(timer);
      resolve(value);
    });
    proc.child.stdin?.write(encodeAcpRequest({ jsonrpc: "2.0", id, method, params }));
  });
}

export async function runAcpTurn(input: AcpRunInput): Promise<AcpRunResult> {
  const bin = resolveAcpBin(input.bin, input.kind);
  let aborted = false;
  let text = "";
  let reasoning = "";
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let proc: AcpProcess;
  try {
    proc = await ensureProcess(bin, input.kind);
  } catch (err) {
    return { ok: false, aborted: false, text: "", reasoning: "", error: `无法启动 ACP：${err instanceof Error ? err.message : String(err)}` };
  }

  // 握手（幂等：同一进程只需一次）。
  if (!proc.ready) {
    const init = await call(proc, "initialize", { protocolVersion: 1, clientCapabilities: {} }, 30_000);
    if (init.error) {
      return { ok: false, aborted: false, text: "", reasoning: "", error: `ACP 初始化失败：${init.error.message ?? "未知错误"}` };
    }
    proc.ready = true;
  }

  let sessionId = input.sessionId ?? "";
  if (sessionId) {
    const loaded = await call(proc, "session/load", { sessionId, cwd: input.cwd, mcpServers: [] }, 30_000);
    if (loaded.error) sessionId = "";
  }
  let isNewSession = false;
  if (!sessionId) {
    isNewSession = true;
    const created = await call(proc, "session/new", { cwd: input.cwd, mcpServers: [] }, 30_000);
    if (created.error) {
      return { ok: false, aborted: false, text: "", reasoning: "", error: `创建 ACP 会话失败：${created.error.message ?? "未知错误"}` };
    }
    sessionId = readAcpSessionId(created.result);
    if (!sessionId) return { ok: false, aborted: false, text: "", reasoning: "", error: "ACP 未返回会话 id" };
    input.onSessionId?.(sessionId);
  }

  /**
   * **应用模型**：ACP 的 session/new 只是「新建会话」，它用的是该 CLI 自己的默认模型；
   * 用户在菜单里挑的模型必须显式写进去，否则「拉得到模型却用不了」——
   * 这正是用户反馈的现象：列表里有 395 个，点了却还是默认模型在跑。
   *
   * 方法名是 `session/set_config_option`（实测可用；`session/set_model` 返回 Method not found）。
   * 失败不阻断本轮：模型没切成是「不理想」，整轮不跑是「不可用」。
   */
  if (input.model) {
    const applied = await call(proc, "session/set_config_option", { sessionId, configId: "model", value: input.model }, 15_000);
    if (applied.error) {
      input.onEvent({ type: "progress", note: `模型未能切换（${applied.error.message ?? "未知原因"}），本轮用 ${input.kind} 的默认模型` });
    }
  }

  /**
   * 档位必须**在设完模型之后**再设：`effort` 这一项是否存在取决于模型
   * （deepseek 有 low/high/max，big-pickle 没有）。失败静默 —— 档位是锦上添花，
   * 报错只会让用户以为整轮坏了。
   */
  if (input.reasoningEffort) {
    await call(proc, "session/set_config_option", { sessionId, configId: "effort", value: input.reasoningEffort }, 10_000);
  }

  const listener = (update: Record<string, unknown>): void => {
    for (const event of mapAcpUpdate(update)) {
      if (event.type === "text") text += event.text;
      if (event.type === "reasoning") reasoning += event.text;
      input.onEvent(event);
    }
  };
  proc.listeners.add(listener);

  const onAbort = (): void => {
    aborted = true;
    // ACP 的中断是通知（session/cancel），不是杀进程：保留会话可续。
    try { proc.child.stdin?.write(encodeAcpRequest({ jsonrpc: "2.0", id: proc.nextId++, method: "session/cancel", params: { sessionId } })); } catch { /* 进程已退 */ }
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });

  const result = await call(proc, "session/prompt", { sessionId, prompt: [{ type: "text", text: input.prompt }] }, timeoutMs);
  proc.listeners.delete(listener);
  input.signal?.removeEventListener("abort", onAbort);

  if (result.error) {
    return { ok: false, aborted, text, reasoning, sessionId, error: result.error.message ?? "ACP 回合失败" };
  }
  const meta = readAcpPromptResult(result.result);
  // prompt 的 result 只带 stopReason；正文与思考已经在通知里累积好了。
  return {
    ok: meta.stopReason !== "cancelled" && !aborted,
    aborted: aborted || meta.stopReason === "cancelled",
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
function ownProvidersOf(kind: string): string[] {
  // opencode 的 ACP 把「所有已认证 provider」都吐出来（实测 395 条里只有 13 条是自己的），
  // 必须只留 opencode/ 前缀。
  if (kind === "opencode") return ["opencode"];
  // hermes 的模型全部来自它自己配置的 portal（nvidia / openrouter / nous / custom / moa），
  // 那就是「它自己的模型池」—— 不过滤，靠分组区分。
  if (kind === "hermes") return [];
  if (kind === "claude") return ["anthropic", "claude"];
  if (kind === "gemini") return ["google", "gemini"];
  if (kind === "codex") return ["openai", "codex"];
  return [];
}

export async function listAcpModels(input: { kind: string; bin?: string }): Promise<{
  models: string[];
  /**
   * 带展示信息与来源的条目：
   *   · `label` 是上游给人看的名字（"OpenCode API / Muse Ember 1.1 Free"）；
   *   · `name` / `provider` 已经拆好（菜单里只显示 name，provider 当分组标签）；
   *   · `free` 由 core 的 isFreeModel 判定 —— 名字写法各家不同，这是唯一稳定依据。
   */
  entries: { id: string; label: string; name: string; provider: string; free: boolean }[];
  note: string;
}> {
  const cacheKey = await ensureProbe(input);
  if (!cacheKey) return { models: [], entries: [], note: "ACP 不可用（无法启动或握手失败）" };
  const options = probeConfigOptions.get(cacheKey) ?? [];
  const models: string[] = [];
  const entries: { id: string; label: string; name: string; provider: string; free: boolean }[] = [];
  const own = ownProvidersOf(input.kind);
  for (const raw of options) {
    const option = (raw ?? {}) as Record<string, unknown>;
    if (option.id !== "model" || !Array.isArray(option.options)) continue;
    for (const item of option.options) {
      const value = (item ?? {}) as Record<string, unknown>;
      // ACP 的取值可能带 provider 前缀（opencode/big-pickle），原样保留：CLI 认得它。
      const id = typeof value.value === "string" ? value.value.trim() : "";
      if (!id) continue;
      // 只收本家 provider 的模型：别家的（openrouter/agnes/sensenova…）不是这个 CLI 的模型池。
      if (own.length > 0) {
        const provider = id.indexOf("/") > 0 ? id.slice(0, id.indexOf("/")).toLowerCase() : "";
        if (!provider || !own.includes(provider)) continue;
      }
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
  }
  return { models, entries, note: models.length > 0 ? `来自 ${input.kind} 的 ACP configOptions（常驻）` : "该 CLI 的 ACP 未声明模型清单" };
}

/**
 * 读「这个模型自己支持哪些推理档位」。
 *
 * **档位不是全局固定的，而是模型的属性**。实测 opencode：同一会话里把 model 切成
 * `deepseek-v4.1-flash-free` 后 configOptions 会多出一项 `effort`（low/high/max/default）；
 * 换成 `big-pickle` 则**没有**这一项。所以必须按当前模型问一次。
 *
 * 常驻之后这一步只剩一次 RPC 往返（会话已建好），不再有 3s 的 session/new。
 */
export async function listAcpEfforts(input: { kind: string; bin?: string; model?: string }): Promise<{ options: string[]; current: string }> {
  const cacheKey = await ensureProbe(input);
  if (!cacheKey) return { options: [], current: "" };
  const proc = processes.get(cacheKey);
  const sessionId = probeSessions.get(cacheKey) ?? "";
  if (!proc || !sessionId) return { options: [], current: "" };
  let options = probeConfigOptions.get(cacheKey) ?? [];
  if (input.model) {
    const applied = await call(proc, "session/set_config_option", { sessionId, configId: "model", value: input.model }, 15_000);
    if (!applied.error) {
      const next = ((applied.result ?? {}) as Record<string, unknown>).configOptions;
      if (Array.isArray(next)) {
        options = next;
        probeConfigOptions.set(cacheKey, next);
      }
    }
  }
  const effort = options.find((raw) => ((raw ?? {}) as Record<string, unknown>).id === "effort") as Record<string, unknown> | undefined;
  const values = Array.isArray(effort?.options)
    ? (effort?.options as unknown[])
        .map((item) => (item ?? {}) as Record<string, unknown>)
        .map((item) => (typeof item.value === "string" ? item.value : ""))
        .filter(Boolean)
    : [];
  const current = typeof effort?.currentValue === "string" ? effort.currentValue : "";
  touch(cacheKey);
  return { options: values, current };
}

/**
 * 确保某家的探测会话就绪，返回它的 cacheKey。
 *
 * 这就是「常驻」的入口：进程、握手、会话三者都只做一次，之后所有查询直接复用。
 * 若进程在空闲回收里被关掉，这里会重新拉起（并从 configOptions 缓存失效开始重建）。
 */
async function ensureProbe(input: { kind: string; bin?: string }): Promise<string | null> {
  const bin = resolveAcpBin(input.bin, input.kind);
  const cacheKey = `${input.kind}::${bin}`;
  const warm = await prewarmAcp({ kind: input.kind, ...(input.bin ? { bin } : {}) });
  if (!warm.ok) return null;
  const proc = processes.get(cacheKey);
  const sessionId = probeSessions.get(cacheKey);
  if (!proc || !sessionId) return null;
  if (!probeConfigOptions.has(cacheKey)) {
    const created = await call(proc, "session/new", { cwd: process.cwd(), mcpServers: [] }, 15_000);
    const fresh = ((created.result ?? {}) as Record<string, unknown>).configOptions;
    if (Array.isArray(fresh)) probeConfigOptions.set(cacheKey, fresh);
    const freshId = readAcpSessionId(created.result);
    if (freshId) probeSessions.set(cacheKey, freshId);
  }
  return cacheKey;
}
/** 关闭所有 ACP 子进程（应用退出时调用；测试也用它清理）。 */
export function shutdownAcpProcesses(): void {
  for (const proc of processes.values()) {
    try { proc.child.kill(); } catch { /* 已退出 */ }
  }
  processes.clear();
}
