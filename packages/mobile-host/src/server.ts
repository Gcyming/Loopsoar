/**
 * mobile-host 服务端：进程内装配 core + services，对外只给 HTTP + WS。
 *
 * 边界（硬约束）：
 *   · 不 import electron —— 内核与 services 是纯 Node；宿主是它们的第一公民；
 *   · 事件唯一事实源 = EventLog；HTTP/WS 都只是续读投影，不是第二份状态；
 *   · 审批默认拒绝：无人应答 = 超时 deny，永远不可配置成自动放行；
 *   · 磁盘日志 RunLogStore 与桌面壳同机制：启动重放 → 中断恢复 → 对齐磁盘 → 增量落盘。
 *
 * 0.3.0 相对 0.2.1 的实质变化（对应《移动端评审 2026-12-06》）：
 *   P0-a 会话历史改读磁盘 journal（runLog.read），不再依赖会裁剪的 EventLog 环形缓冲；
 *   P0-b /api/view 改为「读盘 + 投影」，内核投影只在读盘失败时兜底；
 *   P1   补齐 getSystemRules / guardToolCall / permissionPolicy / getContextWindow / getMaxOutputTokens，
 *        并真正开启器魂（soulEnabled 读设置，账本落本机 dataDir/soul）；
 *   P1   工具面从 3 个扩到 15 个（file_read、file_write、file_list、grep、web_search、web_fetch、
 *        memory_search、memory_add、skill_list、skill_read、todo_write、ask_user、ops_bash、ops_run_code）；
 *   P2   file_read 的图片提示按平台改写（移动端没有 browser_screenshot）；
 *   P2   配对失败计数 + 安全头；
 *   P2   中断轮次保留用户文本（不再两头一起丢）。
 */
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import {
  DEFAULT_EVENT_LOG_CAPACITY,
  EngineKernel,
  EventLog,
  SandboxManager,
  attachTransport,
  createNodePlatform,
  nodePathPort,
  projectSession,
  type KernelEvent,
  type KernelEventMeta,
  type KernelEventType,
  type KernelProjection,
} from "loopsoar-core";
import { inferModelCapabilities } from "loopsoar-core/modelCapabilities";
import type { LlmClient } from "loopsoar-core/llm";
import { ToolRegistry, type ToolDefinition } from "loopsoar-core/tools/registry";
import { ChatService, type ChatStreamResult, type PermissionRequestEvent } from "loopsoar-services";
import {
  ExecEngine,
  LanguageRuntimeRegistry,
  TerminalManager,
  createLanguageRuntimeRegistry,
  createOpsBashTool,
  createOpsRunCodeTool,
  createShellProfileRegistry,
  type ShellProfileRegistry,
} from "loopsoar-mobile-terminal";
import { AskBus } from "./askBus.js";
import { browseFetch, browseHeaders, extractHtmlText, extractHtmlTitle, searchUrlFor } from "./browseProxy.js";
import { handleBrowseRoutes } from "./browseRoutes.js";
import { installKernelUpgrade } from "./kernelSocket.js";
import { HostAuth } from "./auth.js";
import { describeMobileLlm, mobileLlmInfo } from "./llm.js";
import { HostMemory } from "./memory.js";
import {
  KERNEL_WS_PATH,
  MOBILE_HOST_APP_VERSION,
  MOBILE_HOST_BODY_LIMIT_BYTES,
  MOBILE_HOST_DEFAULT_PORT,
  MOBILE_HOST_EVENT_PAGE_DEFAULT,
  MOBILE_HOST_EVENT_PAGE_MAX,
  MOBILE_HOST_PROTOCOL_VERSION,
  MOBILE_HOST_SERVICE,
  MOBILE_HOST_WS_FLUSH_MS,
  MOBILE_HOST_WS_MAX_BATCH,
  TERMINAL_WS_PATH,
  type ApprovalChoice,
  type FsListResponse,
  type FsReadResponse,
  type HealthResponse,
  type MemoryListResponse,
  type MobileLlmInfo,
  type MobileSessionSummary,
  type MobileToolCategory,
  type MobileToolSummary,
  type RuntimesResponse,
  type SessionsResponse,
  type SettingsResponse,
  type SettingsTestResponse,
  type SkillResponse,
  type SkillsResponse,
  type ToolsResponse,
  type TodosResponse,
  type ModelsResponse,
  type ViewResponse,
  type WorkspacesResponse,
  type WsKernelClientMessage,
  type WsKernelServerMessage,
} from "./protocol.js";
import { recoverInterruptedRuns, type RunRecoverySummary } from "./recovery.js";
import { RunLogStore } from "./runLog.js";
import { guardToolCall, loadRules, type RuleSet } from "./rules.js";
import { sanitizeSessionId } from "./sessionId.js";
import { SessionMetaStore } from "./sessionMeta.js";
import { DEFAULT_WORKSPACE_ID, WorkspaceStore } from "./workspaces.js";
// 类型从 protocol 走：协议是唯一对外契约，别在路由里自造形状。
import { SettingsStore, fetchModelsFrom, testConnection, type SettingsSeed } from "./settings.js";
import { createSoulStore } from "./soulStore.js";
import { SkillHost } from "./skills.js";
import { HostSpillStore } from "./spill.js";
import { serveStatic } from "./static.js";
import { ShellSession } from "loopsoar-shell-js";
import { readHistoryFile, writeHistoryFile } from "./shellHistory.js";
import { ShellTerminalManager } from "./shellTerminal.js";
import { asTerminalBackend } from "./terminalBackend.js";
import { attachTerminalSocket } from "./terminalBridge.js";
import { TodoStore } from "./todos.js";
import { registerMobileTools } from "./tools.js";
import { WsKernelTransport } from "./transport.js";

export interface MobileHostOptions {
  /** Agent 工作区根（也是 ExecEngine/TerminalManager 的 cwd 边界）。 */
  workspaceRoot?: string;
  /** 数据目录（runs/ spill/ settings.json mobile-token.json），默认 <cwd>/.loopsoar/mobile-host。 */
  dataDir?: string;
  host?: string;
  port?: number;
  /** mobile-ui 构建产物目录；缺省不服务静态资源。 */
  staticDir?: string;
  /** 固定配对码（测试/CLI 用）；缺省随机生成，只打印在启动日志里。 */
  pairingCode?: string;
  /** 固定 token（测试/自动化用）；缺省持久化到 <dataDir>/mobile-token.json。 */
  token?: string;
  /** 审批超时，默认 5 分钟；超时 = 拒绝（fail-closed）。 */
  permTimeoutMs?: number;
  /** ask_user 超时，默认 3 分钟；超时按「未回答」继续。 */
  askTimeoutMs?: number;
  /** 事件日志容量；缺省 5000，但启动重放时自动放宽到能装下全部历史。 */
  eventCapacity?: number;
  /** 测试注入 mock LLM；不传则按设置（settings.json / LOOPSOAR_LIVE_* / 启动参数）解析。 */
  llm?: LlmClient;
  /** 覆盖环境变量（测试用；默认 process.env）。 */
  env?: Record<string, string | undefined>;
  /** 启动参数里的模型配置（APK 原生壳用 --llm-base/--llm-model/--llm-key 传入）。 */
  llmSeed?: SettingsSeed;
  /** 额外工具（测试注册自定义工具；生产可挂扩展）。 */
  tools?: ToolDefinition[];
  /** 共享 shell 探测结果（TerminalManager 与 profiles 帧用）。 */
  shellRegistry?: ShellProfileRegistry;
  /** 语言运行时注册表（只读探测 node/python3 等，GET /api/runtimes 用）；缺省自动探测。 */
  languageRegistry?: LanguageRuntimeRegistry;
  now?: () => number;
}

export interface MobileHostAddress {
  port: number;
  host: string;
  url: string;
}

export interface MobileHost {
  httpServer: Server;
  wsServer: WebSocketServer;
  kernel: EngineKernel;
  chat: ChatService;
  runLog: RunLogStore;
  /** 前端实际连的终端后端（内置 shell 或系统终端，见 terminalBackend.ts）。 */
  terminalBackend: import("./terminalBackend.js").TerminalBackend;
  terminalManager: TerminalManager;
  /** 语言运行时只读探测结果来源（GET /api/runtimes）。 */
  languageRegistry: LanguageRuntimeRegistry;
  registry: ToolRegistry;
  sandbox: SandboxManager;
  auth: HostAuth;
  settings: SettingsStore;
  memory: HostMemory;
  instanceId: string;
  bootedAt: number;
  llmInfo: MobileLlmInfo;
  recovery: RunRecoverySummary;
  workspaceRoot: string;
  dataDir: string;
  listen(overrides?: { port?: number; host?: string }): Promise<MobileHostAddress>;
  address(): MobileHostAddress | null;
  close(): Promise<void>;
}

function nowMs(opts: MobileHostOptions): () => number {
  return opts.now ?? (() => Date.now());
}

function parseCursor(raw: string | null): number {
  if (!raw) return 0;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(Buffer.byteLength(text)),
    // P2-5.3：局域网明文 HTTP 上跑 PWA，至少不给嗅探/Referer 泄漏留口子。
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
  });
  res.end(text);
}

function rawToString(raw: RawData): string {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw).toString("utf8");
  if (raw instanceof ArrayBuffer) return Buffer.from(raw).toString("utf8");
  return raw.toString("utf8");
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MOBILE_HOST_BODY_LIMIT_BYTES) {
        reject(Object.assign(new Error("请求体过大"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Object.assign(new Error("请求体不是合法 JSON"), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** HTTP Bearer 头解析（HostAuth 只做常时校验，不认识 HTTP 头）。 */
function bearerFrom(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer[ \t]+(.+)$/i.exec(header);
  return match ? match[1]!.trim() : null;
}

/** 外部入参的 sessionId 一律先净化：非法返回 undefined（由调用方回 400），绝不「修正后使用」。 */
function validSessionId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  return sanitizeSessionId(raw) ?? undefined;
}

function metaOf(event: KernelEvent): KernelEventMeta {
  const meta: KernelEventMeta = {};
  if (event.turn !== undefined) meta.turn = event.turn;
  if (event.step !== undefined) meta.step = event.step;
  return meta;
}

interface LoadedJournal {
  sessionId: string;
  events: KernelEvent[];
}

/** 工具分类：给设置页/工具页展示，也决定 plan 模式下哪些工具可见。 */
function categoryOfTool(name: string, permissions: Record<string, unknown> | undefined): MobileToolCategory {
  if (name.startsWith("memory_")) return "memory";
  if (name.startsWith("skill_")) return "memory";
  if (name.startsWith("delegate_") || name.startsWith("subagent_") || name === "todo_write" || name === "ask_user") return "agent";
  if (permissions?.browser) return "network";
  if (permissions?.terminal) return "terminal";
  if (permissions?.network) return "network";
  if (permissions?.write) return "write";
  if (permissions?.read) return "read";
  return "other";
}

/** plan 模式下只放只读类工具（与桌面「plan 只读」语义一致）。 */
function planAllowed(category: MobileToolCategory): boolean {
  return category === "read" || category === "memory" || category === "agent";
}

export function createMobileHost(opts: MobileHostOptions = {}): MobileHost {
  const now = nowMs(opts);
  const workspaceRoot = path.resolve(opts.workspaceRoot ?? process.cwd());
  const dataDir = path.resolve(opts.dataDir ?? path.join(process.cwd(), ".loopsoar/mobile-host"));
  const instanceId = randomBytes(8).toString("hex");
  const bootedAt = now();
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(workspaceRoot, { recursive: true });

  // 设置先解析：LLM 客户端由它惰性构建（改设置立即生效，无需重启）。
  const env = opts.env ?? process.env;
  const settings = new SettingsStore(dataDir, {
    ...(opts.llmSeed?.baseUrl ?? env.LOOPSOAR_LIVE_BASE_URL ? { baseUrl: opts.llmSeed?.baseUrl ?? env.LOOPSOAR_LIVE_BASE_URL } : {}),
    ...(opts.llmSeed?.model ?? env.LOOPSOAR_LIVE_MODEL ? { model: opts.llmSeed?.model ?? env.LOOPSOAR_LIVE_MODEL } : {}),
    ...(opts.llmSeed?.apiKey ?? env.LOOPSOAR_LIVE_API_KEY ? { apiKey: opts.llmSeed?.apiKey ?? env.LOOPSOAR_LIVE_API_KEY } : {}),
    ...(opts.llmSeed?.format ? { format: opts.llmSeed.format } : {}),
  });
  const injectedLlm = opts.llm;
  const llmInfo = (): MobileLlmInfo => {
    if (injectedLlm) return mobileLlmInfo("mock");
    const summary = settings.summary();
    if (summary.mode === "demo") {
      return {
        mode: "openai",
        configured: settings.isConfigured(),
        ...(summary.model ? { model: summary.model } : {}),
        ...(summary.baseUrl ? { baseUrl: summary.baseUrl } : {}),
      };
    }
    return {
      mode: summary.mode,
      configured: settings.isConfigured(),
      ...(summary.model ? { model: summary.model } : {}),
      ...(summary.baseUrl ? { baseUrl: summary.baseUrl } : {}),
    };
  };

  // 运行日志先读盘：重放前必须知道历史事件总量，才能把 EventLog 容量放宽到不裁历史
  const runLog = new RunLogStore(dataDir);
  const sessionIds = runLog.sessionIds();
  const journals: LoadedJournal[] = sessionIds.map((sessionId) => ({
    sessionId,
    events: runLog.read(sessionId).events,
  }));
  let loadedEvents = 0;
  for (const journal of journals) loadedEvents += journal.events.length;
  const capacity = opts.eventCapacity ?? Math.max(DEFAULT_EVENT_LOG_CAPACITY, loadedEvents + 512);
  const kernel = new EngineKernel({ log: new EventLog({ capacity, now }), now });

  // ① 重放：所有会话事件按全局 seq 合并后写入内存日志。
  //    seq 是全进程单调的，按升序重放能把原 seq 原样复现（journal 无缺口时），
  //    随后的恢复事件与实时事件因此能无缝续写回磁盘。
  const replay = journals
    .flatMap((journal) => journal.events.map((event) => ({ sessionId: journal.sessionId, event })))
    .sort((a, b) => a.event.seq - b.event.seq);
  for (const { sessionId, event } of replay) {
    kernel.log.append(event.type as KernelEventType, sessionId, event.data, metaOf(event));
  }

  // ② 恢复：半轮会话补 tool/result(unknown) + turn/end(aborted)（机制与桌面壳同源）
  const recovery = recoverInterruptedRuns({ kernel, runLog, sessionIds });

  // ③ 只读投影（启动快照）：/api/view 的读盘投影失败时兜底。
  const journalViews = new Map<string, KernelProjection>();
  for (const journal of journals) {
    journalViews.set(journal.sessionId, projectSession(journal.events));
  }

  // ④ 对齐磁盘（重放/恢复后内存里可能多出事件）；⑤ 开始增量落盘
  for (const sessionId of sessionIds) runLog.reconcile(sessionId, kernel.log.since(0, sessionId));
  const detachRunLog = runLog.attach(kernel);

  // 平台/工具/沙箱：与桌面壳层同一套装配，只是不注册浏览器工具（移动端没有 browser 域）
  const platform = createNodePlatform();
  const registry = new ToolRegistry();
  const shellRegistry = opts.shellRegistry ?? createShellProfileRegistry({ baseEnv: { ...process.env } });
  // 语言运行时只读探测：A7 终端页需要展示 node/python3 是否可用；不进工具注册表，只暴露探测结果。
  const languageRegistry = opts.languageRegistry ?? createLanguageRuntimeRegistry({ baseEnv: { ...process.env } });
  const spill = new HostSpillStore({ dataDir });
  const execEngine = new ExecEngine({ rootDir: workspaceRoot, shellRegistry, spill: spill.handler });
  registry.register(createOpsBashTool({ engine: execEngine }));
  registry.register(createOpsRunCodeTool({ engine: execEngine }));

  const memory = new HostMemory(dataDir);
  const skills = new SkillHost(dataDir, workspaceRoot);
  const soul = createSoulStore(dataDir);
  const sessionMeta = new SessionMetaStore(dataDir);
  // 工作区（"项目"）：会话按它分组，工具执行根也跟随它。
  // 注意 execEngine / sandbox 仍以 workspaceRoot 为根——它们要的是"最外层边界"，
  // 而 per-session 收窄发生在 tools 与 chat 的 resolveWorkspaceRoot 上，
  // 这样边界只会更小，不会越过根目录。
  // 第二个参数是登记表所在的数据目录（<dataDir>/workspaces.json）：
  // 系统目录选择器选中的目录要落盘，否则重启后就从列表里消失了。
  const workspaces = new WorkspaceStore(workspaceRoot, dataDir);
  const todos = new TodoStore();
  const askBus = new AskBus({
    ...(opts.askTimeoutMs !== undefined ? { timeoutMs: opts.askTimeoutMs } : {}),
    onRequest: (request) => broadcast({ type: "ask/request", request }),
    onResolved: (requestId) => broadcast({ type: "ask/resolved", requestId }),
  });

  registerMobileTools({
    registry,
    workspaceRoot: () => workspaceRoot,
    memory,
    skills,
    todos,
    ask: askBus,
    searchEngine: () => settings.read().searchEngine,
    platform,
  });
  for (const tool of opts.tools ?? []) registry.register(tool, { force: true });

  const sandbox = new SandboxManager({ workspaceRoot, paths: nodePathPort });
  sandbox.syncKnownTools(registry.list().map((tool) => tool.name));
  // 终端后端：**内置 shell 优先**。
  //
  // 为什么不是「有 bash 就用 bash」：Android 上 bash 从来不存在（只有 mksh/sh），
  // 探测结果永远是一排 ⛔；而内置 shell 跑在已经存在的 Node 里，零外部二进制、零 .so，
  // 从 Android 7 到 15 行为完全一致。这也是「不再出现缺失依赖」的根因解法。
  //
  // 系统终端仍然保留（desktop 调试时可以用真 bash），但仅在显式要求时启用：
  // 环境变量 LOOPSOAR_TERMINAL=system。
  const useSystemTerminal = (opts.env ?? process.env).LOOPSOAR_TERMINAL === "system";
  const shellSessionFor = (cwd: string, env: Record<string, string>, onOutput: (text: string) => void) =>
    new ShellSession({
      rootDir: workspaceRoot,
      cwd,
      env,
      onOutput,
      historyStore: {
        load: () => readHistoryFile(dataDir, "shell-history.json"),
        save: (lines) => writeHistoryFile(dataDir, "shell-history.json", lines),
      },
    });
  const shellTerminalManager = useSystemTerminal
    ? null
    : new ShellTerminalManager({
        rootDir: workspaceRoot,
        env: { ...process.env } as Record<string, string>,
        createEngine: ({ cwd, env, onOutput }) => {
          const session = shellSessionFor(cwd, env, onOutput);
          return {
            run: async (line: string) => {
              const result = await session.feed(line);
              return { code: result.code ?? 0, ...(result.exit ? { exit: true } : {}) };
            },
            prompt: () => session.prompt(),
            cwd: () => session.cwd,
            complete: (line: string, cursor: number) => session.complete(line, cursor),
            dispose: () => session.dispose(),
          };
        },
      });
  const terminalManager = new TerminalManager({ rootDir: workspaceRoot, registry: shellRegistry });
  const terminalBackend = asTerminalBackend(shellTerminalManager ?? terminalManager);
  const auth = new HostAuth(dataDir, {
    ...(opts.pairingCode !== undefined ? { pairingCode: opts.pairingCode } : {}),
    ...(opts.token !== undefined ? { token: opts.token } : {}),
  });
  let paired = opts.token !== undefined;

  const activeSessions = new Set<string>();
  const pendingApprovals = new Map<string, PermissionRequestEvent>();
  const kernelSockets = new Set<WebSocket>();
  const terminalSockets = new Set<WebSocket>();

  function sendWs(socket: WebSocket, message: WsKernelServerMessage): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify(message));
    } catch {
      // 连接已坏：close 回调会清理
    }
  }

  const broadcast = (message: WsKernelServerMessage): void => {
    for (const socket of kernelSockets) sendWs(socket, message);
  };

  /**
   * 会话历史（P0-a 修复）：从磁盘 journal 拼装，而不是读会裁剪的 EventLog。
   *
   * 为什么必须改：每个流式 chunk 都是一条 assistant/delta 事件，一轮 400–1500 条，
   * 5000 的环形缓冲只够 4–12 轮；溢出后老轮的 turn/start 被丢弃，模型「失忆」且不报错。
   * 读盘是每轮一次、几十 ms 的开销，换的是「历史永远完整」。
   *
   * 另外（P2-5.6）：用户发了一句就按停止时，assistant 缺失——旧实现把这一轮两头一起丢掉，
   * 下一轮模型看不到用户说过什么。现在保留用户文本，用占位符说明上一轮被中止。
   */
  function turnsOf(sessionId: string): { turn: number; user?: string; assistant?: string }[] {
    const { events } = runLog.read(sessionId);
    const turns = new Map<number, { user?: string; assistant?: string }>();
    for (const event of events) {
      const turn = event.turn ?? 0;
      const entry = turns.get(turn) ?? {};
      if (event.type === "turn/start") {
        const userText = (event.data as { userText?: unknown } | null)?.userText;
        if (typeof userText === "string") entry.user = userText;
      } else if (event.type === "turn/end") {
        const finalText = (event.data as { finalText?: unknown } | null)?.finalText;
        if (typeof finalText === "string" && finalText.length > 0) entry.assistant = finalText;
      }
      turns.set(turn, entry);
    }
    return [...turns.keys()]
      .sort((a, b) => a - b)
      .map((turn) => ({ turn, ...turns.get(turn)! }))
      .filter((entry) => entry.user !== undefined);
  }

  function historyOf(sessionId: string): { role: "user" | "assistant"; content: string }[] {
    const out: { role: "user" | "assistant"; content: string }[] = [];
    for (const entry of turnsOf(sessionId)) {
      out.push({ role: "user", content: entry.user! });
      out.push({
        role: "assistant",
        content: entry.assistant !== undefined ? entry.assistant : "（上一轮被中止，没有生成回复）",
      });
    }
    return out;
  }

  /** 规则文件（AGENTS.md）：每轮现读，改文件立即生效。 */
  // 规则按「工作根」缓存：每个项目可以有自己的 AGENTS.md，
  // 会话切到别的项目就必须读那一个，不能共用根目录的缓存。
  const rulesCache = new Map<string, { at: number; rules: RuleSet }>();
  function currentRules(root: string = workspaceRoot): RuleSet {
    const stamp = Date.now();
    const hit = rulesCache.get(root);
    if (hit && stamp - hit.at < 1500) return hit.rules;
    const rules = loadRules(root);
    rulesCache.set(root, { at: stamp, rules });
    return rules;
  }

  /** 会话的工作根：没有 sessionId（尚未建会话）时用根目录。 */
  function rootOf(sessionId?: string): string {
    if (!sessionId) return workspaceRoot;
    return workspaces.pathOf(sessionMeta.get(sessionId).workspaceId);
  }

  /** 上下文窗口：设置里显式给了就用，否则按模型名推断，最后保守取 32k。 */
  function contextWindowOf(): number {
    const current = settings.read();
    if (current.contextWindow) return current.contextWindow;
    const inferred = inferModelCapabilities(current.llm.model, { baseUrl: current.llm.baseUrl });
    return inferred.contextWindow ?? 32_000;
  }

  function maxOutputOf(): number | undefined {
    const current = settings.read();
    if (current.maxOutputTokens) return current.maxOutputTokens;
    const inferred = inferModelCapabilities(current.llm.model, { baseUrl: current.llm.baseUrl });
    return inferred.maxOutput;
  }

  const chat = new ChatService({
    ...(injectedLlm ? { llm: injectedLlm } : {}),
    // 惰性取客户端：设置页保存后下一轮就生效，不需要重启宿主。
    getLlm: () => injectedLlm ?? settings.buildClient(),
    platform,
    registry,
    sandbox,
    kernel,
    permVoters: ["ui", "mobile"],
    permTimeoutMs: opts.permTimeoutMs ?? 300_000,
    resolveWorkspaceRoot: (sessionId?: string) => rootOf(sessionId),
    getHistory: historyOf,
    spillToolResult: (input) => spill.toolResultSpill(input),
    // 规则：AGENTS.md 文本进提示词，同时编译成执行前守卫（与桌面同一套 core 实现）。
    getSystemRules: (sessionId?: string) => currentRules(rootOf(sessionId)).prompt,
    guardToolCall: ({ toolName, args, kind, target, sessionId }) => {
      const sessionRoot = rootOf(sessionId);
      const rules = currentRules(sessionRoot);
      return guardToolCall(rules, {
        toolName,
        args,
        ...(kind ? { kind } : {}),
        ...(target ? { target } : {}),
        workspaceRoot: sessionRoot,
      });
    },
    // 权限策略：设置页四档（read/write/terminal/network）；沙箱 L0–L5 仍在后面兜底。
    permissionPolicy: () => settings.read().permissions,
    getContextWindow: () => contextWindowOf(),
    ...(settings.read().compressRatio ? { getContextCompressRatio: () => settings.read().compressRatio ?? 0.75 } : {}),
    ...(maxOutputOf() ? { getMaxOutputTokens: () => maxOutputOf() } : {}),
    // 记忆召回 + 技能提示
    getMemoryFor: (text) => memory.promptFor(text),
    getSkillPrompt: (text) => skills.promptFor(text),
    // 器魂：设置可关；账本落本机（不与桌面共用，这是明确的产品决定，health 里也写明）。
    soulEnabled: () => settings.read().soulEnabled,
    getSoulGaps: () => soul.gaps(),
    getSoulPraxisLedger: () => soul.ledger(),
    setSoulPraxisLedger: (ledger) => soul.saveLedger(ledger),
    // 工具可见面：plan 模式只放只读类；build 模式全开（沙箱与权限仍逐次判定）。
    getToolAllowlist: (mode) => {
      if (mode !== "plan") return undefined;
      return registry
        .list()
        .filter((tool) => planAllowed(categoryOfTool(tool.name, tool.permissions as Record<string, unknown>)))
        .map((tool) => tool.name);
    },
    onPermissionRequest: (request) => {
      pendingApprovals.set(request.requestId, request);
      broadcast({ type: "approval/request", request });
    },
    onPermissionResolved: (requestId) => {
      pendingApprovals.delete(requestId);
      broadcast({ type: "approval/resolved", requestId });
    },
    onTurnComplete: ({ sessionId, result }) => {
      broadcast({ type: "session/updated", sessionId });
      // 待办是「这一轮的工作清单」：收束后清空，避免下一轮看到上一轮的残留。
      todos.clear(sessionId);
      broadcast({ type: "todos/updated", sessionId, todos: [] });
      void result;
    },
  });

  /* ────────────────────────── 配对限速（P2-5.2） ────────────────────────── */

  const pairFailures = new Map<string, { count: number; until: number }>();
  const PAIR_MAX_FAILURES = 5;
  const PAIR_LOCK_MS = 5 * 60 * 1000;

  function pairLocked(ip: string): boolean {
    const entry = pairFailures.get(ip);
    if (!entry) return false;
    if (entry.until > Date.now()) return true;
    pairFailures.delete(ip);
    return false;
  }

  function notePairFailure(ip: string): void {
    const entry = pairFailures.get(ip) ?? { count: 0, until: 0 };
    entry.count += 1;
    if (entry.count >= PAIR_MAX_FAILURES) {
      entry.count = 0;
      entry.until = Date.now() + PAIR_LOCK_MS;
    }
    pairFailures.set(ip, entry);
  }

  /* ────────────────────────── 会话摘要 ────────────────────────── */

  /** 首屏标题：第一条用户文本前 24 个字；没有就「新会话」。 */
  function titleFromEvents(events: readonly KernelEvent[]): string {
    for (const event of events) {
      if (event.type !== "turn/start") continue;
      const text = (event.data as { userText?: unknown } | null)?.userText;
      if (typeof text !== "string") continue;
      const flat = text.replace(/\s+/g, " ").trim();
      if (flat.length === 0) continue;
      return flat.length > 24 ? flat.slice(0, 24) + "…" : flat;
    }
    return "";
  }

  function summarizeSession(sessionId: string): MobileSessionSummary {
    const { events } = runLog.read(sessionId);
    const view = events.length > 0 ? projectSession(events) : kernel.view(sessionId) ?? journalViews.get(sessionId);
    const meta = sessionMeta.get(sessionId);
    const last = events.length > 0 ? events[events.length - 1] : undefined;
    const userTurns = events.filter((event) => event.type === "turn/start").length;
    return {
      sessionId,
      turn: view?.turn ?? 0,
      status: view?.status ?? "idle",
      lastSeq: view?.lastSeq ?? 0,
      title: (meta.title && meta.title.trim()) || titleFromEvents(events) || "新会话",
      updatedAt: meta.updatedAt ?? last?.ts ?? 0,
      messageCount: userTurns,
      workspaceId: meta.workspaceId ?? DEFAULT_WORKSPACE_ID,
    };
  }

  /** 会话 id 全集：磁盘 journal ∪ 内存内核，去掉已删除的。 */
  function allSessionIds(): string[] {
    const ids = new Set<string>([...runLog.sessionIds(), ...kernel.list()]);
    return [...ids].filter((id) => !sessionMeta.get(id).deletedAt);
  }

  /* ────────────────────────── HTTP ────────────────────────── */

  const httpServer = createServer((req, res) => {
    void handleHttp(req, res).catch((err: unknown) => {
      const statusCode = (err as { statusCode?: number })?.statusCode;
      if (!res.headersSent) {
        sendJson(res, typeof statusCode === "number" ? statusCode : 500, {
          error: err instanceof Error ? err.message : "内部错误",
        });
      } else {
        res.end();
      }
    });
  });

  function requireToken(req: IncomingMessage): boolean {
    const token = bearerFrom(req.headers.authorization);
    return auth.verify(token);
  }

  function health(): HealthResponse {
    const summary = settings.summary();
    return {
      ok: true,
      service: MOBILE_HOST_SERVICE,
      protocol: MOBILE_HOST_PROTOCOL_VERSION,
      instanceId,
      bootedAt,
      // P2-5.4：配对需求是真实状态，不是硬编码 true（注入了固定 token 时前端不该显示配对页）。
      pairRequired: opts.token === undefined,
      paired,
      sessions: allSessionIds().length,
      eventCapacity: capacity,
      llm: llmInfo(),
      soul: {
        enabled: settings.read().soulEnabled,
        reason: settings.read().soulEnabled
          ? "器魂已开启；账本在本机独立积累（不与桌面共用）"
          : "已在设置里关闭；工具面不再按意向收窄",
      },
      workspace: workspaceRoot,
      dataDir,
      tools: registry.list().length,
      version: MOBILE_HOST_APP_VERSION,
      settings: summary,
    };
  }

  async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      sendJson(res, 400, { error: "请求地址不合法" });
      return;
    }
    const pathname = url.pathname;

    // 公开接口：健康检查与配对（唯一两处不需要 token 的入口）
    if (pathname === "/api/health") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      sendJson(res, 200, health());
      return;
    }
    if (pathname === "/api/pair") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const ip = req.socket.remoteAddress ?? "unknown";
      if (pairLocked(ip)) {
        sendJson(res, 429, { error: "配对失败次数过多，请 5 分钟后再试" });
        return;
      }
      const body = (await readJsonBody(req)) as { code?: unknown };
      const code = typeof body.code === "string" ? body.code : "";
      const token = auth.pair(code);
      if (!token) {
        notePairFailure(ip);
        sendJson(res, 401, { error: "配对码无效" });
        return;
      }
      paired = true;
      sendJson(res, 200, { token });
      return;
    }

    // 其余接口一律要 token（fail-closed）
    if (pathname.startsWith("/api/")) {
      // iframe 的导航请求由浏览器自己发出，前端没法给它加 Authorization 头；
      // 所以 /api/browse 额外接受 ?token=（与 /ws upgrade 同一策略）。
      // 只对 browse 放开，不把 token 的泄漏面扩大到全部接口。
      const queryToken =
        pathname === "/api/browse" || pathname === "/api/browse/search"
          ? url.searchParams.get("token")
          : null;
      if (!requireToken(req) && !(queryToken !== null && auth.verify(queryToken))) {
        sendJson(res, 401, { error: "未授权" });
        return;
      }
      await handleApi(req, res, url, method);
      return;
    }

    if (serveStatic(req, res, opts.staticDir ? path.resolve(opts.staticDir) : undefined)) return;
    sendJson(res, 404, { error: "未找到该资源" });
  }

  async function handleApi(req: IncomingMessage, res: ServerResponse, url: URL, method: string): Promise<void> {
    const pathname = url.pathname;

    if (pathname === "/api/health") {
      sendJson(res, 200, health());
      return;
    }

    if (pathname === "/api/events") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const sessionId = validSessionId(url.searchParams.get("sessionId"));
      if (!sessionId) {
        sendJson(res, 400, { error: "sessionId 缺失或不合法" });
        return;
      }
      const cursor = parseCursor(url.searchParams.get("cursor"));
      const rawLimit = Number(url.searchParams.get("limit") ?? MOBILE_HOST_EVENT_PAGE_DEFAULT);
      const limit = Number.isFinite(rawLimit)
        ? Math.min(Math.max(1, Math.floor(rawLimit)), MOBILE_HOST_EVENT_PAGE_MAX)
        : MOBILE_HOST_EVENT_PAGE_DEFAULT;
      const events = kernel.log.since(cursor, sessionId).slice(0, limit);
      const response = {
        events,
        cursor: events.length > 0 ? events[events.length - 1]!.seq : cursor,
        lastSeq: kernel.log.lastSeq(),
        needsResync: kernel.log.gapFor(cursor) || cursor > kernel.log.lastSeq(),
        retainedFrom: kernel.log.retainedFrom(),
        instanceId,
      };
      sendJson(res, 200, response);
      return;
    }

    if (pathname === "/api/view") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const sessionId = validSessionId(url.searchParams.get("sessionId"));
      if (!sessionId) {
        sendJson(res, 400, { error: "sessionId 缺失或不合法" });
        return;
      }
      // P0-b：磁盘投影是权威（全量），内核投影只兜底；启动快照最后兜底。
      let view: KernelProjection | null = null;
      try {
        const { events } = runLog.read(sessionId);
        if (events.length > 0) view = projectSession(events);
      } catch {
        view = null;
      }
      view = view ?? kernel.view(sessionId) ?? journalViews.get(sessionId) ?? null;
      // 历史轮次（P0-c）：投影只描述"最终状态"，历史轮次里用户说过什么、
      // 助手回过多长，都只存在于 journal。移动端首屏若只渲染投影，
      // 长对话会退化成"只剩最后一轮"——用户会以为历史丢了。
      // 这里把逐轮文本一并给前端，由它拼成完整时间线（正文仍以投影/事件为权威）。
      const turns = view
        ? turnsOf(sessionId).map((entry) => ({
            turn: entry.turn,
            user: entry.user!,
            assistant: entry.assistant ?? "",
          }))
        : [];
      const response: ViewResponse = view
        ? { ok: true, view, turns }
        : { ok: false, view: null, reason: "会话尚未在内核中创建" };
      sendJson(res, 200, response);
      return;
    }

    if (pathname === "/api/runtimes") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const response: RuntimesResponse = { runtimes: await languageRegistry.detectAll() };
      sendJson(res, 200, response);
      return;
    }

    if (pathname === "/api/sessions") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const sessions = allSessionIds()
        .map((sessionId) => summarizeSession(sessionId))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const response: SessionsResponse = { sessions };
      sendJson(res, 200, response);
      return;
    }

    // /api/models/fetch：用**表单草稿**里的连接信息拉一次模型列表（不落盘）。
    //
    // 为什么参数化：供应商还在填写阶段，Key 与 Base URL 只在内存里。
    // 若要求"先保存再拉取"，一旦 Key 错了就会在磁盘上留一份坏配置，
    // 用户下次打开看到的是一堆报错而不是"再试一次"。
    if (pathname === "/api/models/fetch") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const body = (await readJsonBody(req)) as {
        baseUrl?: unknown;
        apiKey?: unknown;
        apiFormat?: unknown;
        headers?: unknown;
      };
      const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl : "";
      if (!baseUrl.trim()) {
        sendJson(res, 400, { error: "缺少 Base URL" });
        return;
      }
      const listed = await fetchModelsFrom({
        baseUrl,
        ...(typeof body.apiKey === "string" && body.apiKey ? { apiKey: body.apiKey } : {}),
        ...(typeof body.apiFormat === "string"
          ? { apiFormat: body.apiFormat as "auto" | "openai" | "anthropic" }
          : {}),
        ...(typeof body.headers === "string" ? { headers: body.headers } : {}),
      });
      sendJson(res, 200, {
        ok: true,
        supported: listed.supported,
        ...(listed.reason ? { reason: listed.reason } : {}),
        models: listed.models,
      } satisfies ModelsResponse);
      return;
    }

    if (pathname === "/api/workspaces") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      // 会话数在这里现算：工作区列表是「分组视图」的一部分，
      // 让前端再做一次 join 只会多一个可能不同步的数据源。
      const counts = new Map<string, number>();
      for (const sessionId of allSessionIds()) {
        const id = sessionMeta.get(sessionId).workspaceId ?? DEFAULT_WORKSPACE_ID;
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      const response: WorkspacesResponse = {
        workspaces: workspaces.list().map((item) => ({
          ...item,
          sessionCount: counts.get(item.id) ?? 0,
        })),
      };
      sendJson(res, 200, response);
      return;
    }

    if (pathname === "/api/workspace/create") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const body = (await readJsonBody(req)) as { name?: unknown };
      const name = asString(body.name);
      if (!name) {
        sendJson(res, 400, { error: "缺少 name" });
        return;
      }
      const created = workspaces.create(name);
      sendJson(res, 200, { ok: true, workspace: { ...created, sessionCount: 0 } });
      return;
    }

    // 与 /api/workspace/create 的分工：create 是「按名字在根下新建目录」，
    // add 是「把用户已经在系统文件管理器里选好的目录挂进来」（id 是相对根的路径）。
    if (pathname === "/api/workspace/add") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const body = (await readJsonBody(req)) as { path?: unknown };
      const target = asString(body.path);
      if (!target) {
        sendJson(res, 400, { error: "缺少 path" });
        return;
      }
      try {
        const added = workspaces.add(target);
        sendJson(res, 200, { ok: true, workspace: { ...added, sessionCount: 0 } });
      } catch (err) {
        // 目录不存在/越界/不是目录都在 add 里判过，这里统一回 400 让前端能显示原因。
        sendJson(res, 400, { error: err instanceof Error ? err.message : "登记工作区失败" });
      }
      return;
    }

    if (pathname === "/api/session/delete") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const body = (await readJsonBody(req)) as { sessionId?: unknown };
      const sessionId = validSessionId(body.sessionId);
      if (!sessionId) {
        sendJson(res, 400, { error: "sessionId 缺失或不合法" });
        return;
      }
      if (activeSessions.has(sessionId)) {
        sendJson(res, 409, { error: "该会话正在生成回复，请先停止" });
        return;
      }
      sessionMeta.markDeleted(sessionId);
      runLog.drop(sessionId);
      todos.clear(sessionId);
      broadcast({ type: "session/updated", sessionId });
      sendJson(res, 200, { ok: true, sessionId });
      return;
    }

    if (pathname === "/api/session/rename") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const body = (await readJsonBody(req)) as { sessionId?: unknown; title?: unknown };
      const sessionId = validSessionId(body.sessionId);
      const title = typeof body.title === "string" ? body.title.trim().slice(0, 80) : "";
      if (!sessionId) {
        sendJson(res, 400, { error: "sessionId 缺失或不合法" });
        return;
      }
      sessionMeta.patch(sessionId, { title, updatedAt: Date.now() });
      broadcast({ type: "session/updated", sessionId });
      sendJson(res, 200, { ok: true, sessionId, title });
      return;
    }

    if (pathname === "/api/chat/send") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const body = (await readJsonBody(req)) as {
        sessionId?: unknown;
        message?: unknown;
        mode?: unknown;
        workspaceId?: unknown;
      };
      const message = asString(body.message);
      if (!message) {
        sendJson(res, 400, { error: "缺少 message" });
        return;
      }
      const requested = validSessionId(body.sessionId);
      if (body.sessionId !== undefined && requested === undefined) {
        sendJson(res, 400, { error: "sessionId 不合法" });
        return;
      }
      const mode = body.mode === "plan" ? "plan" : "build";
      const sessionId = requested ?? "mobile-" + now().toString(36) + "-" + randomBytes(3).toString("hex");
      if (activeSessions.has(sessionId)) {
        sendJson(res, 409, { error: "该会话已有回复正在生成，请先停止或等待本轮结束" });
        return;
      }
      activeSessions.add(sessionId);
      // 新会话时把工作区固定下来；已有会话不改归属（否则历史与工具根会错位）。
      const requestedWorkspace = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
      const patch: Parameters<typeof sessionMeta.patch>[1] = { updatedAt: Date.now() };
      if (!requested && requestedWorkspace) patch.workspaceId = requestedWorkspace;
      sessionMeta.patch(sessionId, patch);
      // stream() 同步段已完成 startTurn，所以紧接着读到的 turn 就是本轮号
      let stream: Promise<ChatStreamResult>;
      try {
        stream = chat.stream({ message, sessionId, mode });
      } catch (err) {
        activeSessions.delete(sessionId);
        sendJson(res, 500, { error: err instanceof Error ? err.message : "启动对话失败" });
        return;
      }
      const turn = kernel.view(sessionId)?.turn ?? 0;
      broadcast({ type: "session/updated", sessionId });
      void stream
        .catch((err: unknown) => {
          try {
            kernel.log.append("error", sessionId, { message: err instanceof Error ? err.message : String(err) });
          } catch {
            // 日志是旁路，不得影响响应
          }
        })
        .finally(() => {
          activeSessions.delete(sessionId);
          sessionMeta.patch(sessionId, { updatedAt: Date.now() });
          broadcast({ type: "session/updated", sessionId });
        });
      sendJson(res, 202, { accepted: true, sessionId, turn });
      return;
    }

    if (pathname === "/api/chat/stop") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const body = (await readJsonBody(req)) as { sessionId?: unknown };
      const sessionId = validSessionId(body.sessionId);
      if (!sessionId) {
        sendJson(res, 400, { error: "缺少 sessionId 或格式不合法" });
        return;
      }
      sendJson(res, 200, { stopped: chat.stop(sessionId) });
      return;
    }

    if (pathname === "/api/approvals/respond") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const body = (await readJsonBody(req)) as { requestId?: unknown; choice?: unknown; customReason?: unknown };
      const requestId = asString(body.requestId);
      const choice = body.choice;
      if (!requestId || (choice !== "allow-once" && choice !== "allow-session" && choice !== "deny")) {
        sendJson(res, 400, { error: "requestId 或 choice 不合法" });
        return;
      }
      const resolved = chat.resolvePermission(requestId, choice as ApprovalChoice, asString(body.customReason), "mobile");
      sendJson(res, 200, { ok: true, resolved, requestId });
      return;
    }

    if (pathname === "/api/ask/respond") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const body = (await readJsonBody(req)) as { requestId?: unknown; answer?: unknown; skipped?: unknown };
      const requestId = asString(body.requestId);
      if (!requestId) {
        sendJson(res, 400, { error: "缺少 requestId" });
        return;
      }
      const result = askBus.respond(requestId, asString(body.answer), body.skipped === true);
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/todos") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      // 新会话还没有 sessionId：返回空清单而不是 400——首页拉取待办是常态，
      // 用错误码回应会让界面在「还没开始聊」时先显示一条红色报错。
      const sessionId = validSessionId(url.searchParams.get("sessionId"));
      const response: TodosResponse = { todos: sessionId ? todos.list(sessionId) : [] };
      sendJson(res, 200, response);
      return;
    }

    if (pathname === "/api/settings") {
      if (method === "GET") {
        const response: SettingsResponse = { settings: settings.toPublic(workspaceRoot) };
        sendJson(res, 200, response);
        return;
      }
      if (method === "PUT") {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        try {
          settings.patch(body as never);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : "设置不合法" });
          return;
        }
        broadcast({ type: "settings/updated" });
        const response: SettingsResponse = { settings: settings.toPublic(workspaceRoot) };
        sendJson(res, 200, { ok: true, ...response });
        return;
      }
      sendJson(res, 405, { error: "方法不允许" });
      return;
    }

    if (pathname === "/api/settings/test") {
      if (method !== "POST") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const body = (await readJsonBody(req)) as {
        baseUrl?: unknown;
        model?: unknown;
        apiKey?: unknown;
        apiFormat?: unknown;
      };
      const result: SettingsTestResponse = await testConnection(
        {
          ...(typeof body.baseUrl === "string" ? { baseUrl: body.baseUrl } : {}),
          ...(typeof body.model === "string" ? { model: body.model } : {}),
          ...(typeof body.apiKey === "string" ? { apiKey: body.apiKey } : {}),
          ...(body.apiFormat === "auto" || body.apiFormat === "openai" || body.apiFormat === "anthropic"
            ? { apiFormat: body.apiFormat }
            : {}),
        },
        settings,
      );
      sendJson(res, 200, result);
      return;
    }

    if (pathname === "/api/tools") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const tools: MobileToolSummary[] = registry.list().map((tool) => ({
        name: tool.name,
        description: tool.description,
        category: categoryOfTool(tool.name, tool.permissions as Record<string, unknown>),
      }));
      const response: ToolsResponse = { tools };
      sendJson(res, 200, response);
      return;
    }

    if (pathname === "/api/skills") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const response: SkillsResponse = {
        skills: skills.list().map((entry) => ({
          name: entry.name,
          description: entry.description,
          source: entry.source,
          path: entry.path,
        })),
      };
      sendJson(res, 200, response);
      return;
    }

    if (pathname === "/api/skill") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const name = url.searchParams.get("name") ?? "";
      const entry = skills.get(name);
      if (!entry) {
        sendJson(res, 404, { error: "没有这个技能：" + name });
        return;
      }
      const response: SkillResponse = { name: entry.name, content: entry.body };
      sendJson(res, 200, response);
      return;
    }

    if (pathname === "/api/memory") {
      if (method === "GET") {
        const query = url.searchParams.get("query") ?? undefined;
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const response: MemoryListResponse = {
          items: memory.list(query, Number.isFinite(limit) ? Math.min(200, Math.max(1, limit)) : 50),
        };
        sendJson(res, 200, response);
        return;
      }
      if (method === "POST") {
        const body = (await readJsonBody(req)) as { text?: unknown; tags?: unknown };
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (text.length === 0) {
          sendJson(res, 400, { error: "缺少 text" });
          return;
        }
        const tags = Array.isArray(body.tags) ? body.tags.filter((tag): tag is string => typeof tag === "string") : [];
        const added = memory.add(text, { tags, source: "user" });
        memory.flush();
        sendJson(res, 200, { ok: true, added: added.length });
        return;
      }
      if (method === "DELETE") {
        const id = url.searchParams.get("id") ?? "";
        sendJson(res, 200, { ok: memory.remove(id), id });
        return;
      }
      sendJson(res, 405, { error: "方法不允许" });
      return;
    }

    if (pathname === "/api/fs/list") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const relative = url.searchParams.get("path") ?? "";
      const target = path.resolve(workspaceRoot, relative);
      if (target !== workspaceRoot && !target.startsWith(workspaceRoot + path.sep)) {
        sendJson(res, 400, { error: "路径越界：只能浏览工作区" });
        return;
      }
      try {
        const entries = fs
          .readdirSync(target, { withFileTypes: true })
          .map((entry) => {
            const full = path.join(target, entry.name);
            let size = 0;
            let modified = 0;
            try {
              const stat = fs.statSync(full);
              size = stat.size;
              modified = stat.mtimeMs;
            } catch {
              // 断链/无权限：给 0
            }
            return {
              name: entry.name,
              path: path.relative(workspaceRoot, full).split(path.sep).join("/"),
              kind: entry.isDirectory() ? ("dir" as const) : ("file" as const),
              size,
              modified,
            };
          })
          .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
        const response: FsListResponse = { path: path.relative(workspaceRoot, target).split(path.sep).join("/"), entries };
        sendJson(res, 200, response);
      } catch (err) {
        sendJson(res, 400, { error: "列目录失败：" + (err instanceof Error ? err.message : String(err)) });
      }
      return;
    }

    if (pathname === "/api/fs/read") {
      if (method !== "GET") {
        sendJson(res, 405, { error: "方法不允许" });
        return;
      }
      const relative = url.searchParams.get("path") ?? "";
      const target = path.resolve(workspaceRoot, relative);
      if (target !== workspaceRoot && !target.startsWith(workspaceRoot + path.sep)) {
        sendJson(res, 400, { error: "路径越界：只能浏览工作区" });
        return;
      }
      try {
        const stat = fs.statSync(target);
        if (stat.isDirectory()) {
          sendJson(res, 400, { error: "这是目录，不是文件" });
          return;
        }
        const limit = 256 * 1024;
        const buffer = fs.readFileSync(target);
        const slice = buffer.subarray(0, limit);
        if (slice.includes(0)) {
          sendJson(res, 200, { error: "二进制文件，暂不支持预览", path: relative });
          return;
        }
        const response: FsReadResponse = {
          path: relative,
          text: slice.toString("utf8"),
          bytes: buffer.length,
          truncated: buffer.length > limit,
        };
        sendJson(res, 200, response);
      } catch (err) {
        sendJson(res, 404, { error: "读取失败：" + (err instanceof Error ? err.message : String(err)) });
      }
      return;
    }

    // ── AI 浏览器 ────────────────────────────────────────────────────────
    // 三条路由的实现搬到 browseRoutes.ts：server.ts 保持"总表"的读感，
    // 每个接口只占一行接线。
    if (
      await handleBrowseRoutes(
        {
          pathname,
          method,
          url,
          platform,
          getSearchEngine: () => settings.read().searchEngine,
          browseFetch,
          searchUrlFor,
          browseHeaders,
          extractHtmlTitle,
          extractHtmlText,
          sendJson,
        },
        res,
      )
    ) {
      return;
    }

    sendJson(res, 404, { error: "未找到该接口" });
  }

  /* ────────────────────────── WebSocket ────────────────────────── */

  // WebSocket：/ws 内核事件流，/ws/terminal 用户终端；两者都必须带有效 token。
  // 握手校验与 upgrade 分派在 kernelSocket.ts（协议层，不掺 HTTP 路由）。
  const wsServer = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  installKernelUpgrade(
    {
      wsServer,
      auth,
      kernelWsPath: KERNEL_WS_PATH,
      terminalWsPath: TERMINAL_WS_PATH,
      bearerFrom,
      validSessionId,
      parseCursor,
      rawToString,
      now,
      sendWs,
      attachKernel: attachKernelSocket,
      attachTerminal: (ws, sessionId) =>
        attachTerminalSocket(ws, terminalBackend, {
          ...(sessionId ? { sessionId } : {}),
          profiles: shellRegistry,
        }),
      onTerminalOpen: (ws) => terminalSockets.add(ws),
      onTerminalClose: (ws) => terminalSockets.delete(ws),
    },
    httpServer,
  );
  function attachKernelSocket(ws: WebSocket, initialSessionId: string | undefined, initialCursor: number): void {
    kernelSockets.add(ws);
    let sessionId = initialSessionId;
    let cursor = initialCursor;
    const transport = new WsKernelTransport(ws);
    let attachment = attachTransport(kernel.log, transport, {
      cursor,
      ...(sessionId ? { sessionId } : {}),
      flushMs: MOBILE_HOST_WS_FLUSH_MS,
      maxBatch: MOBILE_HOST_WS_MAX_BATCH,
    });

    const sendHello = (): void => {
      sendWs(ws, {
        type: "hello",
        protocol: MOBILE_HOST_PROTOCOL_VERSION,
        instanceId,
        sessionId: sessionId ?? null,
        cursor,
        lastSeq: kernel.log.lastSeq(),
        retainedFrom: kernel.log.retainedFrom(),
        needsResync: kernel.log.gapFor(cursor),
        llm: llmInfo(),
      });
    };
    sendHello();
    // 重连时未决审批/询问重新发一次（同一 requestId，前端按 id 去重；结算只能成功一次）
    for (const request of pendingApprovals.values()) sendWs(ws, { type: "approval/request", request });
    for (const request of askBus.pendingRequests()) sendWs(ws, { type: "ask/request", request });
    if (sessionId) sendWs(ws, { type: "todos/updated", sessionId, todos: todos.list(sessionId) });

    const onMessage = (raw: RawData): void => {
      let message: WsKernelClientMessage;
      try {
        message = JSON.parse(rawToString(raw)) as WsKernelClientMessage;
      } catch {
        sendWs(ws, { type: "error", message: "消息不是合法 JSON" });
        return;
      }
      if (!message || typeof message !== "object" || typeof (message as { type?: unknown }).type !== "string") {
        sendWs(ws, { type: "error", message: "消息缺少 type" });
        return;
      }
      if (message.type === "ping") {
        sendWs(ws, { type: "pong", ts: now() });
        return;
      }
      if (message.type === "subscribe") {
        const rawNext = (message as { sessionId?: unknown }).sessionId;
        const nextSession = rawNext === undefined ? undefined : validSessionId(rawNext);
        if (rawNext !== undefined && !nextSession) {
          sendWs(ws, { type: "error", message: "sessionId 不合法" });
          return;
        }
        attachment.detach();
        sessionId = nextSession;
        cursor = parseCursor(
          typeof (message as { cursor?: unknown }).cursor === "number"
            ? String((message as { cursor: number }).cursor)
            : null,
        );
        attachment = attachTransport(kernel.log, transport, {
          cursor,
          ...(sessionId ? { sessionId } : {}),
          flushMs: MOBILE_HOST_WS_FLUSH_MS,
          maxBatch: MOBILE_HOST_WS_MAX_BATCH,
        });
        sendHello();
        if (sessionId) sendWs(ws, { type: "todos/updated", sessionId, todos: todos.list(sessionId) });
        return;
      }
      if (message.type === "approval/respond") {
        const choice = message.choice;
        if (choice !== "allow-once" && choice !== "allow-session" && choice !== "deny") {
          sendWs(ws, { type: "error", message: "choice 不合法" });
          return;
        }
        const resolved = chat.resolvePermission(
          message.requestId,
          choice as ApprovalChoice,
          asString((message as { customReason?: unknown }).customReason),
          "mobile",
        );
        sendWs(ws, { type: "approval/result", requestId: message.requestId, resolved });
        return;
      }
      if (message.type === "ask/respond") {
        const result = askBus.respond(
          message.requestId,
          asString((message as { answer?: unknown }).answer),
          (message as { skipped?: unknown }).skipped === true,
        );
        sendWs(ws, { type: "ask/resolved", requestId: message.requestId });
        if (!result.ok) sendWs(ws, { type: "error", message: "该询问已被处理或已超时" });
        return;
      }
      sendWs(ws, { type: "error", message: "未知消息类型" });
    };

    ws.on("message", onMessage);
    ws.on("close", () => {
      kernelSockets.delete(ws);
      attachment.detach();
    });
    ws.on("error", () => {
      kernelSockets.delete(ws);
      attachment.detach();
    });
  }

  /* ────────────────────────── 生命周期 ────────────────────────── */

  function addressOf(): MobileHostAddress | null {
    const addr = httpServer.address();
    if (!addr || typeof addr === "string") return null;
    const info = addr as AddressInfo;
    const displayHost = info.address === "0.0.0.0" || info.address === "::" ? "127.0.0.1" : info.address;
    return { port: info.port, host: info.address, url: "http://" + displayHost + ":" + info.port };
  }

  const host: MobileHost = {
    httpServer,
    wsServer,
    kernel,
    chat,
    runLog,
    terminalBackend,
    terminalManager,
    languageRegistry,
    registry,
    sandbox,
    auth,
    settings,
    memory,
    instanceId,
    bootedAt,
    llmInfo: llmInfo(),
    recovery,
    workspaceRoot,
    dataDir,
    address: addressOf,
    listen: (overrides = {}) =>
      new Promise<MobileHostAddress>((resolve, reject) => {
        const port = overrides.port ?? opts.port ?? MOBILE_HOST_DEFAULT_PORT;
        const bindHost = overrides.host ?? opts.host ?? "0.0.0.0";
        const onError = (err: unknown): void => {
          httpServer.off("listening", onListening);
          reject(err instanceof Error ? err : new Error(String(err)));
        };
        const onListening = (): void => {
          httpServer.off("error", onError);
          const address = addressOf();
          if (!address) {
            reject(new Error("监听成功但拿不到地址"));
            return;
          }
          resolve(address);
        };
        httpServer.once("error", onError);
        httpServer.once("listening", onListening);
        httpServer.listen(port, bindHost);
      }),
    close: async () => {
      detachRunLog();
      memory.flush();
      askBus.dispose();
      for (const sessionId of [...activeSessions]) {
        try {
          chat.stop(sessionId);
        } catch {
          // 关停阶段尽最大努力
        }
      }
      for (const ws of kernelSockets) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      for (const ws of terminalSockets) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      kernelSockets.clear();
      terminalSockets.clear();
      terminalManager.dispose();
      shellTerminalManager?.dispose();
      await new Promise<void>((resolve) => wsServer.close(() => resolve()));
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };

  return host;
}

/** 启动日志（绝不含 token / apiKey）。 */
export function formatMobileHostBanner(host: MobileHost, address: MobileHostAddress): string {
  return [
    "Loopsoar 移动端宿主已启动",
    "  " + address.url,
    "  数据目录 " + host.dataDir,
    "  工作区 " + host.workspaceRoot,
    "  工具 " + host.registry.list().length + " 个",
    "  配对码 " + host.auth.code + "（单次有效，配对后失效）",
    "  " + describeMobileLlm(host.llmInfo),
  ].join("\n");
}

