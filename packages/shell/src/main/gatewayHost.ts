/**
 * 桌面端把「自己」交给 remote gateway 的适配层：会话、内核投影、对话。
 *
 * 这一层的意义是**能力映射**，不是能力新增：gateway 能做的事，桌面端本来就能做，
 * 这里只是把它翻译成远程侧看得懂的形状。所以有三条硬约束：
 *
 *   · 只读优先：列表/投影直接来自 SessionStore 与内核，不额外缓存第二份状态；
 *   · 执行仍归本机：sendChat 只是把一句话交给 ChatService，工具调用照旧走沙箱与确认
 *     （远程侧多一个 chat 入口，不会多一条绕过审批的路）；
 *   · 同一会话同时只跑一轮：ChatService 不是可重入的，远程连点两次必须被挡住，
 *     否则两轮回答会交错写进同一条消息流。
 */
import { spawn } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SENSITIVE_FILES } from "loopsoar-contracts/security-policy";
import { classifyCommand, hardRuleCheck } from "loopsoar-core";
import type { KernelProjection } from "loopsoar-core/engine";
import {
  GATEWAY_EXEC_MAX_COMMAND_CHARS,
  GATEWAY_EXEC_MAX_OUTPUT_BYTES,
  GATEWAY_EXEC_TIMEOUT_MS,
  GATEWAY_TIMELINE_MAX_ITEMS,
  GATEWAY_TIMELINE_PREVIEW_CHARS,
  GATEWAY_FS_LIST_MAX_ENTRIES,
  GATEWAY_FS_MAX_BYTES,
  type GatewayApprovalView,
  type GatewayAskView,
  type GatewayExecResponse,
  type GatewayModelsResponse,
  type GatewaySetModelResponse,
  type GatewayWorkspacesResponse,
  type GatewayTimelineItem,
  type GatewayTimelineResponse,
  type GatewayFsListResponse,
  type GatewayFsReadResponse,
  type GatewayHost,
  type GatewaySessionSummary,
  type GatewayViewResponse,
} from "loopsoar-gateway";
import type { PersistedSession, SessionMeta } from "./sessionStore.js";

/** 把任意值压成一行可读摘要（工具参数/结果可能很大，列表里只需要看懂）。 */
function previewOf(value: unknown): string {
  const text = typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value);
  if (!text) return "";
  return text.length > GATEWAY_TIMELINE_PREVIEW_CHARS ? text.slice(0, GATEWAY_TIMELINE_PREVIEW_CHARS) + "…" : text;
}

function deny(status: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode: status });
}

/** 屏幕运行期间禁止远程抓屏；开始后返回的在途结果也拒绝送出。 */
export async function guardedRemoteCapture<T>(
  screenActive: () => boolean,
  capture: () => Promise<T>,
): Promise<T> {
  if (screenActive()) throw deny(423, "屏幕操作进行中，远程抓屏已暂停");
  const result = await capture();
  if (screenActive()) throw deny(423, "屏幕操作进行中，远程抓屏结果已拦截");
  return result;
}

/**
 * 远程可读路径的判定（这一层是**唯一**的判定点，网关只负责转发）。
 *
 * 三条规则缺一不可：
 *   ① 必须有授权根；没有根 = 什么都不给（fail-closed，而不是"默认给整个用户目录"）；
 *   ② 解析后必须仍在某个根内（path.resolve 会把 .. 和绝对路径都算平，再比对前缀）；
 *   ③ 命中敏感文件名一律拒 —— 即使它在工作区里。桌面 Agent 读这些还要过一次确认，
 *      远程 view 档没有"确认"这一环，所以直接不给（纵深防御，不靠调用方自觉）。
 */
export function isSensitiveRelative(rel: string): boolean {
  const target = rel.split(path.sep).join("/").toLowerCase();
  const base = target.split("/").pop() ?? target;
  for (const raw of SENSITIVE_FILES) {
    const pattern = raw.toLowerCase();
    if (pattern.includes("*")) {
      if (pattern.startsWith("*.")) {
        if (base.endsWith(pattern.slice(1))) return true;
        continue;
      }
      if (pattern.endsWith("*")) {
        if (target.startsWith(pattern.slice(0, -1))) return true;
        continue;
      }
      const [head, tail = ""] = pattern.split("*");
      if (target.startsWith(head) && target.endsWith(tail)) return true;
      continue;
    }
    if (target === pattern || target.endsWith("/" + pattern) || base === pattern) return true;
  }
  return false;
}

function insideRoot(abs: string, root: string): boolean {
  const norm = (value: string) => (process.platform === "win32" ? value.toLowerCase() : value);
  const a = norm(abs);
  const r = norm(root);
  return a === r || a.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/**
 * 远程执行时的环境变量白名单。
 *
 * 为什么不直接继承 process.env：那里面有 API Key、令牌、代理口令。
 * 远程执行不是"我自己在终端里敲"——它可能是令牌泄露后的第一跳，
 * 所以按最小必要给（够 PATH 解析、够临时目录、够读用户配置目录）。
 */
const EXEC_ENV_ALLOWLIST = [
  "PATH",
  "Path",
  "SystemRoot",
  "SystemDrive",
  "windir",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "ComSpec",
  "PATHEXT",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
];

function execEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of EXEC_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  // 让被执行的脚本能识别"这是远程会话"（例如提醒自己别做交互式等待）。
  env.LOOPSOAR_REMOTE = "1";
  return env;
}

/** 控制台解码：先按 UTF-8，出现替换字符再按 GB18030 重解（沿用交接包实测的结论）。 */
function decodeConsole(buf: Buffer): string {
  const utf8 = buf.toString("utf8");
  if (!utf8.includes("\uFFFD")) return utf8;
  try {
    return new TextDecoder("gb18030").decode(buf);
  } catch {
    return utf8;
  }
}

/** 把远程给的路径解析成绝对路径并做包含性检查；不合法直接抛（网关映射成 4xx）。 */
export function resolveRemotePath(roots: readonly string[], target: string): { abs: string; rel: string } {
  const usable = roots.map((root) => path.resolve(root)).filter(Boolean);
  if (usable.length === 0) throw deny(403, "未配置远程可读根");
  if (target.includes("\u0000")) throw deny(400, "路径非法");
  const abs = target ? path.resolve(usable[0]!, target) : usable[0]!;
  const root = usable.find((candidate) => insideRoot(abs, candidate));
  if (!root) throw deny(403, "路径不在授权根内");
  const rel = path.relative(root, abs) || ".";
  if (isSensitiveRelative(rel)) throw deny(403, "该文件属于敏感文件，远程不可读");
  return { abs, rel };
}

export interface ShellGatewayHostDeps {
  version: string;
  /** 数据目录（执行审计落 <dataDir>/gateway/exec-audit.jsonl）。 */
  dataDir: string;
  /** 远程只读面的授权根（绝对路径）。空数组 = 一律拒绝。 */
  allowedRoots: () => string[];
  /** 抓屏实现（桌面端注入 Electron 版本；测试注入假的，缺省 501）。 */
  captureScreen?: (options: { maxWidth?: number }) => Promise<{ bytes: Buffer; mime: string; width: number; height: number }>;
  /** 本机屏幕操作持有目标时，远程抓屏与在途结果都必须拒绝。 */
  screenActive?: () => boolean;
  sessions: {
    list(): SessionMeta[];
    get(id: string): PersistedSession | null;
  };
  kernel: {
    view(sessionId: string): KernelProjection | null;
  };
  chat: {
    stream(input: { message: string; sessionId?: string }, sink?: (item: unknown) => void): Promise<unknown>;
    /** 挂起中的权限确认（桌面端与远程侧看同一份）。 */
    pendingPermissions?(): unknown[];
    /** 结算确认；重复/过期返回 false。 */
    resolvePermission?(requestId: string, choice: "allow-once" | "allow-session" | "deny"): boolean;
  };
  /** 运行日志（工具事件的历史来源）。 */
  runLog?: { read(sessionId: string): { events: unknown[] } };
  /** 供应商 / 模型（切换 PC 上用的模型）。 */
  providers?: {
    list(): { id: string; provider?: string; name?: string; baseUrl: string; model: string; apiFormat?: "auto" | "openai" | "anthropic"; models?: { id: string; contextWindow?: number | null; maxOutputTokens?: number | null; thinking?: boolean; thinkingEfforts?: string[] }[] }[];
    active(): { id: string } | null;
    setActive(id: string): boolean;
    upsert(input: { id?: string; provider: string; baseUrl: string; model: string; apiFormat?: "auto" | "openai" | "anthropic"; models?: unknown }): unknown;
  };
  /** 工作区（手机端按工作区分组显示 PC 的会话）。 */
  workspaces?: { list(): { id: string; name: string }[] };
  /** PC 当前思考档位（只读展示）。 */
  effort?: () => string | null;

  /** ask_user 总线（待答清单 + 回答）。 */
  asks?: {
    list(): GatewayAskView[];
    respond(input: { requestId: string; answer?: string; selected?: string[] }): boolean;
  };
  log?: (line: string) => void;
}

/** 正在跑的远程会话（按 sessionId）：挡住同一会话的并发远程轮次。 */
type BusySet = Set<string>;

export function createShellGatewayHost(deps: ShellGatewayHostDeps): GatewayHost {
  const log = deps.log ?? (() => {});
  const busy: BusySet = new Set();
  let turnSeq = 0;

  return {
    describe() {
      return { host: os.hostname(), platform: process.platform, version: deps.version };
    },

    async listSessions(): Promise<GatewaySessionSummary[]> {
      return deps.sessions.list().map((meta) => ({
        id: meta.id,
        title: meta.title,
        updatedAt: meta.updatedAt,
        turns: meta.messageCount,
        status: busy.has(meta.id) ? "running" : "idle",
        // 带上工作区：手机端靠它把会话分到"默认 / 其他工作区"下面，否则全挤在一组。
        ...(meta.workspaceId ? { workspaceId: meta.workspaceId } : {}),
      }));
    },

    async viewSession(sessionId: string): Promise<GatewayViewResponse | null> {
      // 优先用内核投影：它是「本轮正在发生什么」的权威视图（finalText 是全文，不是 delta 拼的）。
      const projection = deps.kernel.view(sessionId);
      if (projection) {
        return {
          sessionId,
          status: projection.status,
          finalText: projection.finalText,
          // 工具视图的内部字段会演进（name/toolName、status/state），这里做保守映射：
          // 宁可少给一个字段，也不要把内部类型泄成远程协议的一部分。
          tools: projection.tools.map((tool) => {
            const view = tool as unknown as { name?: string; toolName?: string; status?: string; state?: string; startedAt?: number; at?: number };
            return {
              name: view.name ?? view.toolName ?? "tool",
              status: view.status ?? view.state ?? "unknown",
              at: view.startedAt ?? view.at ?? 0,
            };
          }),
          lastSeq: projection.lastSeq,
          updatedAt: deps.sessions.get(sessionId)?.updatedAt ?? 0,
        };
      }
      // 内核里没有（进程刚起、还没跑过这一轮）：退回磁盘上的最后一条助手消息。
      const persisted = deps.sessions.get(sessionId);
      if (!persisted) return null;
      const lastAssistant = [...persisted.messages].reverse().find((m) => m.role === "assistant");
      return {
        sessionId,
        status: busy.has(sessionId) ? "running" : "idle",
        finalText: lastAssistant?.text ?? "",
        tools: [],
        lastSeq: 0,
        updatedAt: persisted.updatedAt,
      };
    },

    async sendChat(sessionId: string, text: string) {
      if (!deps.sessions.get(sessionId)) return null;
      if (busy.has(sessionId)) {
        // 网关把带 statusCode 的错误映射成对应状态码：409 =「状态冲突，稍后再发」。
        throw Object.assign(new Error("该会话正在生成中，请等这一轮结束"), { statusCode: 409 });
      }
      busy.add(sessionId);
      turnSeq += 1;
      const turnId = "remote-" + Date.now().toString(36) + "-" + turnSeq;
      // 不 await：一轮对话可能跑几分钟，HTTP 请求不能挂着。错误进日志，不吞。
      void deps.chat
        .stream({ message: text, sessionId })
        .catch((err: unknown) => log("[gateway] 远程轮次失败（" + sessionId + "）：" + (err instanceof Error ? err.message : String(err))))
        .finally(() => busy.delete(sessionId));
      return { turnId };
    },

    async listDir(dirPath: string): Promise<GatewayFsListResponse> {
      const { abs } = resolveRemotePath(deps.allowedRoots(), dirPath);
      const dirents = await fsp.readdir(abs, { withFileTypes: true }).catch(() => {
        throw deny(404, "目录不存在");
      });
      const kept = dirents.filter((entry) => !isSensitiveRelative(entry.name));
      const shown = kept.slice(0, GATEWAY_FS_LIST_MAX_ENTRIES);
      const entries: GatewayFsListResponse["entries"] = [];
      for (const entry of shown) {
        const info = await fsp.stat(path.join(abs, entry.name)).catch(() => null);
        if (!info) continue;
        entries.push({
          name: entry.name,
          kind: entry.isDirectory() ? "directory" : "file",
          bytes: entry.isDirectory() ? 0 : info.size,
          modifiedAt: info.mtimeMs,
        });
      }
      entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "directory" ? -1 : 1));
      return { path: abs, entries, omitted: Math.max(0, kept.length - shown.length) };
    },

    async readFile(filePath: string): Promise<GatewayFsReadResponse> {
      const { abs } = resolveRemotePath(deps.allowedRoots(), filePath);
      const info = await fsp.stat(abs).catch(() => {
        throw deny(404, "文件不存在");
      });
      if (!info.isFile()) throw deny(400, "不是普通文件");
      if (info.size > GATEWAY_FS_MAX_BYTES) throw deny(413, "文件超过 256KB，远程只读面不传大文件");
      const buf = await fsp.readFile(abs);
      // 二进制判定：前 4KB 出现 NUL 就当二进制。绝不把乱码当文本发出去——
      // 客户端会把乱码当内容继续推理，比直接报错危险得多。
      if (buf.subarray(0, 4096).includes(0)) throw deny(415, "二进制文件不提供远程读取");
      return { path: abs, bytes: info.size, text: buf.toString("utf8"), truncated: false };
    },

    /**
     * 完整时间线：磁盘消息 + 运行日志里的工具事件，合成一条按时间排的流。
     *
     * 为什么两个来源合起来：消息在 SessionStore（user/assistant 成对），
     * 工具调用只在运行日志里（tool/call + tool/result）。任何单一来源都给不出"这一路发生了什么"。
     */
    async timeline(sessionId: string): Promise<GatewayTimelineResponse | null> {
      const persisted = deps.sessions.get(sessionId);
      const events = deps.runLog?.read(sessionId).events ?? [];
      // 注意不能用「journal 对象存在与否」判会话存在：读不存在的会话也会返回一个空日志对象，
      // 那样会把"没有这个会话"伪装成"有会话但没内容"（200 + 空列表）。
      if (!persisted && events.length === 0) return null;

      const items: GatewayTimelineItem[] = [];
      for (const message of persisted?.messages ?? []) {
        if (message.role !== "user" && message.role !== "assistant") continue;
        items.push({ kind: "message", role: message.role, text: message.text, ts: message.ts });
      }

      const tools = new Map<string, Extract<GatewayTimelineItem, { kind: "tool" }>>();
      for (const raw of events) {
        const event = raw as { type?: string; ts?: number; data?: unknown };
        const data = (event.data ?? {}) as Record<string, unknown>;
        const at = typeof event.ts === "number" ? event.ts : 0;
        if (event.type === "tool/call") {
          const id = typeof data.toolCallId === "string" ? data.toolCallId : "";
          if (!id) continue;
          tools.set(id, {
            kind: "tool",
            toolCallId: id,
            name: typeof data.toolName === "string" ? data.toolName : "unknown",
            status: "running",
            args: previewOf(data.args),
            content: "",
            startedAt: at,
          });
          continue;
        }
        if (event.type === "tool/result") {
          const id = typeof data.toolCallId === "string" ? data.toolCallId : "";
          const view = tools.get(id);
          if (!view) continue;
          const result = (data.result ?? {}) as Record<string, unknown>;
          view.status = result.ok === false ? "failed" : "ok";
          if (typeof result.content === "string") view.content = previewOf(result.content);
          if (typeof result.error === "string") view.error = previewOf(result.error);
          view.endedAt = at;
        }
      }
      items.push(...tools.values());
      items.sort((a, b) => (a.kind === "message" ? a.ts : a.startedAt) - (b.kind === "message" ? b.ts : b.startedAt));

      const truncated = items.length > GATEWAY_TIMELINE_MAX_ITEMS;
      return {
        sessionId,
        items: truncated ? items.slice(-GATEWAY_TIMELINE_MAX_ITEMS) : items,
        truncated,
      };
    },

    async approvals(): Promise<GatewayApprovalView[]> {
      const list = deps.chat.pendingPermissions?.() ?? [];
      const out: GatewayApprovalView[] = [];
      for (const raw of list) {
        if (typeof raw !== "object" || raw === null) continue;
        const p = raw as Record<string, unknown>;
        const requestId = typeof p.requestId === "string" ? p.requestId : typeof p.eventId === "string" ? p.eventId : "";
        if (!requestId) continue;
        out.push({
          requestId,
          toolName: typeof p.toolName === "string" ? p.toolName : "tool",
          ...(typeof p.target === "string" ? { target: p.target } : {}),
          ...(typeof p.reason === "string" ? { reason: p.reason } : {}),
          ...(typeof p.requestedAt === "number" ? { requestedAt: p.requestedAt } : {}),
        });
      }
      return out;
    },

    async respondApproval(input: { requestId: string; choice: "allow-once" | "allow-session" | "deny" }): Promise<boolean> {
      return deps.chat.resolvePermission?.(input.requestId, input.choice) ?? false;
    },

    async models(): Promise<GatewayModelsResponse> {
      const list = deps.providers?.list() ?? [];
      const activeId = deps.providers?.active()?.id ?? null;
      return {
        providers: list.map((item) => ({
          id: item.id,
          // ProviderItem 没有独立的展示名：slug 就是用户认得出的那个（如 opencode-go）。
          name: item.name ?? item.provider ?? item.id,
          baseUrl: item.baseUrl,
          model: item.model,
          models: (item.models ?? []).map((m) => ({
            id: m.id,
            ...(typeof m.contextWindow === "number" ? { contextWindow: m.contextWindow } : {}),
            ...(typeof m.maxOutputTokens === "number" ? { maxOutputTokens: m.maxOutputTokens } : {}),
            ...(m.thinking ? { thinking: true } : {}),
            ...(m.thinkingEfforts && m.thinkingEfforts.length > 0 ? { thinkingEfforts: m.thinkingEfforts } : {}),
          })),
        })),
        activeId,
        effort: deps.effort?.() ?? null,
      };
    },

    async setActiveModel(input: { providerId: string; model?: string }): Promise<GatewaySetModelResponse> {
      const providers = deps.providers;
      if (!providers) return { ok: false, activeId: null, model: null };
      const switched = providers.setActive(input.providerId);
      if (!switched) return { ok: false, activeId: providers.active()?.id ?? null, model: null };
      if (input.model) {
        const item = providers.list().find((p) => p.id === input.providerId);
        if (item) {
          // 换模型 = 原地 upsert 同一条供应商（带上原 id，避免造出重复记录）。
          providers.upsert({
            id: item.id,
            provider: item.provider ?? item.id,
            baseUrl: item.baseUrl,
            model: input.model,
            ...(item.apiFormat ? { apiFormat: item.apiFormat } : {}),
            ...(item.models ? { models: item.models } : {}),
          });
        }
      }
      const active = providers.list().find((p) => p.id === (providers.active()?.id ?? ""));
      return { ok: true, activeId: providers.active()?.id ?? null, model: active?.model ?? null };
    },

    async workspaces(): Promise<GatewayWorkspacesResponse> {
      return {
        workspaces: (deps.workspaces?.list() ?? []).map((w) => ({ id: w.id, name: w.name })),
        activeId: null,
      };
    },

    async asks(): Promise<GatewayAskView[]> {
      return deps.asks?.list() ?? [];
    },

    async respondAsk(input: { requestId: string; answer?: string; selected?: string[] }): Promise<boolean> {
      return deps.asks?.respond(input) ?? false;
    },

    async captureScreen(options: { maxWidth?: number }) {
      if (!deps.captureScreen) throw deny(501, "当前宿主未提供抓屏能力");
      return guardedRemoteCapture(
        () => deps.screenActive?.() === true,
        () => deps.captureScreen!(options),
      );
    },

    async exec(command: string, options: { cwd?: string }): Promise<GatewayExecResponse> {
      const raw = command.trim();
      if (!raw) throw deny(400, "命令为空");
      if (raw.length > GATEWAY_EXEC_MAX_COMMAND_CHARS) throw deny(413, "命令过长");

      const { abs } = resolveRemotePath(deps.allowedRoots(), options.cwd ?? "");

      // 两层命令判定：硬规则（写死的禁止项）→ 分类器（危险类别）。
      const hard = hardRuleCheck(raw);
      if (hard.blocked) {
        await writeExecAudit({ command: raw, cwd: abs, code: null, ms: 0, blocked: "hard_rule" });
        throw deny(403, "命令被硬规则拒绝：" + (hard.reason ?? "命中禁止规则"));
      }
      if (classifyCommand(raw) === "block") {
        await writeExecAudit({ command: raw, cwd: abs, code: null, ms: 0, blocked: "classifier" });
        throw deny(403, "命令被分类器拒绝（危险类别）");
      }

      const started = Date.now();
      return await new Promise<GatewayExecResponse>((resolve, reject) => {
        const child = spawn(raw, { cwd: abs, shell: true, windowsHide: true, env: execEnv() });
        const chunks: { err: boolean; buf: Buffer }[] = [];
        let bytes = 0;
        let truncated = false;
        let timedOut = false;

        const collect = (err: boolean) => (buf: Buffer) => {
          bytes += buf.length;
          if (bytes > GATEWAY_EXEC_MAX_OUTPUT_BYTES) {
            // 超限就杀：不截半个输出继续跑，避免"看起来成功其实没跑完"。
            truncated = true;
            chunks.push({ err, buf: buf.subarray(0, Math.max(0, buf.length - (bytes - GATEWAY_EXEC_MAX_OUTPUT_BYTES))) });
            child.kill();
            return;
          }
          chunks.push({ err, buf });
        };
        child.stdout?.on("data", collect(false));
        child.stderr?.on("data", collect(true));

        const timer = setTimeout(() => {
          timedOut = true;
          child.kill();
        }, GATEWAY_EXEC_TIMEOUT_MS);
        timer.unref?.();

        child.on("error", (err) => {
          clearTimeout(timer);
          void writeExecAudit({ command: raw, cwd: abs, code: null, ms: Date.now() - started, blocked: "spawn_error" });
          reject(deny(500, "命令启动失败：" + err.message));
        });

        child.on("close", (code) => {
          clearTimeout(timer);
          const ms = Date.now() - started;
          const stdout = decodeConsole(Buffer.concat(chunks.filter((c) => !c.err).map((c) => c.buf)));
          const stderr = decodeConsole(Buffer.concat(chunks.filter((c) => c.err).map((c) => c.buf)));
          // 先落审计再回结果：否则调用方拿到"成功"时，审计可能还没写盘（事后查不到）。
          void writeExecAudit({ command: raw, cwd: abs, code, ms, timedOut, truncated }).then(() =>
            resolve({ stdout, stderr, code, timedOut, truncated, cwd: abs, ms }),
          );
        });
      });
    },
  };

  /** 远程执行审计：一行一条 JSONL，谁跑过什么、结果如何，事后能查。 */
  async function writeExecAudit(entry: {
    command: string;
    cwd: string;
    code: number | null;
    ms: number;
    timedOut?: boolean;
    truncated?: boolean;
    blocked?: string;
  }): Promise<void> {
    const line = JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n";
    const file = path.join(deps.dataDir, "gateway", "exec-audit.jsonl");
    try {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.appendFile(file, line, "utf8");
    } catch (err) {
      log("[gateway] 审计写入失败：" + (err instanceof Error ? err.message : String(err)));
    }
  }
}

/**
 * 桌面默认抓屏：Electron desktopCapturer。
 *
 * 懒加载 electron：单测跑在纯 Node 里，静态 import 会直接把测试拖进 electron 运行时。
 * 取主屏（sources[0] 在 Windows 上是主显示器），缩放到请求宽度，JPEG 出图。
 */
export async function captureScreenWithElectron(options: { maxWidth?: number } = {}): Promise<{
  bytes: Buffer;
  mime: string;
  width: number;
  height: number;
}> {
  const electron = (await import("electron")) as unknown as {
    desktopCapturer: { getSources(args: { types: string[]; thumbnailSize: { width: number; height: number } }): Promise<{ thumbnail: { toJPEG(quality: number): Buffer; getSize(): { width: number; height: number } } }[]> };
  };
  const width = Math.min(options.maxWidth ?? 1280, 2560);
  const sources = await electron.desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: { width, height: Math.round((width * 9) / 16) },
  });
  const primary = sources[0];
  if (!primary) throw deny(503, "没有可抓取的屏幕");
  const image = primary.thumbnail;
  const size = image.getSize();
  return { bytes: image.toJPEG(80), mime: "image/jpeg", width: size.width, height: size.height };
}
