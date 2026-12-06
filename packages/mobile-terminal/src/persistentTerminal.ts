/**
 * TerminalManager：用户面持久终端（v1 管道模式，无 PTY）。
 * 每会话一条持久交互进程；与 ExecEngine 共用 ShellProfile / env / cwd / killTree / 解码。
 * 事件通过 onEvent 交给 WS 层，不依赖 Electron。
 */
import { spawn, type ChildProcess } from "node:child_process";

import { hardRuleCheck } from "loopsoar-core/tools/hard_rules";
import {
  TERMINAL_BUFFER_BYTES,
  TERMINAL_IDLE_MS,
  TERMINAL_INPUT_MAX_BYTES,
  TERMINAL_MAX_SESSIONS,
} from "loopsoar-contracts/security-policy";

import { buildExecEnv } from "./env.js";
import { CwdError, resolveCwdWithin, resolveRootDir } from "./paths.js";
import { killProcessTree } from "./processTree.js";
import {
  createShellProfileRegistry,
  type ShellKey,
  type ShellProfile,
  type ShellProfileRegistry,
  type ShellProfileRegistryOptions,
} from "./shellProfiles.js";
import { createOutputDecoder, normalizeTerminalText, type OutputDecoder } from "./text.js";

export type TerminalState = "starting" | "ready" | "exited" | "error";

export type TerminalErrorCode =
  | "disposed"
  | "limit"
  | "not_found"
  | "not_ready"
  | "input_too_large"
  | "blocked"
  | "profile_unavailable"
  | "cwd_missing"
  | "spawn_failed";

export class TerminalError extends Error {
  constructor(
    public readonly code: TerminalErrorCode,
    message: string,
    public readonly suggestion?: string,
  ) {
    super(message);
    this.name = "TerminalError";
  }
}

export interface TerminalInfo {
  terminalId: string;
  sessionId: string;
  profile: ShellKey;
  label: string;
  cwd: string;
  state: TerminalState;
  startedAt: number;
  pid?: number;
  reason?: string;
}

export type TerminalEvent =
  | { type: "state"; terminal: TerminalInfo }
  | { type: "data"; terminalId: string; data: string }
  | { type: "exit"; terminalId: string; code: number | null; signal: NodeJS.Signals | null }
  | { type: "error"; terminalId?: string; code: string; message: string };

export interface TerminalStartOptions {
  sessionId: string;
  profile?: ShellKey;
  cwd?: string;
  label?: string;
}

export interface TerminalResizeResult {
  applied: boolean;
  cols: number;
  rows: number;
  reason?: string;
}

export interface TerminalInputResult {
  accepted: boolean;
  blocked?: boolean;
  reason?: string;
}

export interface TerminalManagerOptions {
  rootDir: string;
  env?: Record<string, string | undefined>;
  registry?: ShellProfileRegistry;
  shellRegistryOptions?: ShellProfileRegistryOptions;
  maxSessions?: number;
  idleMs?: number;
  bufferBytes?: number;
  maxInputBytes?: number;
  flushIntervalMs?: number;
  checkIntervalMs?: number;
  now?: () => number;
  spawnImpl?: typeof spawn;
}

interface TerminalRecord {
  info: TerminalInfo;
  child: ChildProcess;
  profile: ShellProfile;
  stdoutDecoder: OutputDecoder;
  stderrDecoder: OutputDecoder;
  ring: string[];
  ringBytes: number;
  pending: string;
  pendingBytes: number;
  flushTimer?: NodeJS.Timeout;
  lastActivity: number;
  closing: boolean;
  exitEmitted: boolean;
}

const FLUSH_THRESHOLD_BYTES = 64 * 1024;
const MAX_RETAINED_EXITED = 16;

export class TerminalManager {
  readonly rootDir: string;
  private readonly baseEnv: Record<string, string | undefined>;
  private readonly registry: ShellProfileRegistry;
  private readonly maxSessions: number;
  private readonly idleMs: number;
  private readonly bufferBytes: number;
  private readonly maxInputBytes: number;
  private readonly flushIntervalMs: number;
  private readonly now: () => number;
  private readonly spawnImpl: typeof spawn;
  private readonly terminals = new Map<string, TerminalRecord>();
  private readonly listeners = new Set<(event: TerminalEvent) => void>();
  private readonly idleTimer: NodeJS.Timeout;
  private seq = 0;
  private disposed = false;

  constructor(opts: TerminalManagerOptions) {
    this.rootDir = resolveRootDir(opts.rootDir);
    this.baseEnv = opts.env ?? (process.env as Record<string, string | undefined>);
    this.registry = opts.registry ?? createShellProfileRegistry({ baseEnv: this.baseEnv, ...(opts.shellRegistryOptions ?? {}) });
    this.maxSessions = opts.maxSessions ?? TERMINAL_MAX_SESSIONS;
    this.idleMs = opts.idleMs ?? TERMINAL_IDLE_MS;
    this.bufferBytes = opts.bufferBytes ?? TERMINAL_BUFFER_BYTES;
    this.maxInputBytes = opts.maxInputBytes ?? TERMINAL_INPUT_MAX_BYTES;
    this.flushIntervalMs = opts.flushIntervalMs ?? 30;
    this.now = opts.now ?? Date.now;
    this.spawnImpl = opts.spawnImpl ?? spawn;
    this.idleTimer = setInterval(() => this.sweepIdle(), Math.max(10, opts.checkIntervalMs ?? 5_000));
    this.idleTimer.unref?.();
  }

  get shellRegistry(): ShellProfileRegistry {
    return this.registry;
  }

  onEvent(listener: (event: TerminalEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  list(): TerminalInfo[] {
    return Array.from(this.terminals.values())
      .map((r) => ({ ...r.info }))
      .sort((a, b) => a.startedAt - b.startedAt);
  }

  listBySession(sessionId: string): TerminalInfo[] {
    return this.list().filter((t) => t.sessionId === sessionId);
  }

  /** 打开一条持久终端；等待子进程 spawn 成功（ready）或失败。 */
  async start(opts: TerminalStartOptions): Promise<TerminalInfo> {
    this.assertNotDisposed();
    if (typeof opts.sessionId !== "string" || opts.sessionId.length === 0) {
      throw new TerminalError("not_ready", "sessionId 不能为空");
    }
    if (this.activeCount() >= this.maxSessions) {
      throw new TerminalError("limit", `终端数已达上限（${this.maxSessions}）`, "请先关闭不用的终端");
    }
    const profile = await this.resolveProfile(opts.profile);
    let cwd: string;
    try {
      cwd = resolveCwdWithin(this.rootDir, opts.cwd);
    } catch (err) {
      if (err instanceof CwdError) throw new TerminalError("cwd_missing", err.message);
      throw err;
    }
    const terminalId = `term-${++this.seq}`;
    const startedAt = this.now();
    const info: TerminalInfo = {
      terminalId,
      sessionId: opts.sessionId,
      profile: profile.key,
      label: opts.label ?? profile.label,
      cwd,
      state: "starting",
      startedAt,
    };
    const env = buildExecEnv({ base: this.baseEnv, initEnv: profile.initEnv });
    let child: ChildProcess;
    try {
      child = this.spawnImpl(profile.command, profile.persistentArgs, {
        cwd,
        env: env as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
        windowsHide: true,
        windowsVerbatimArguments: profile.verbatim === true,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new TerminalError("spawn_failed", `无法启动 ${profile.command}：${message}`);
    }
    const record: TerminalRecord = {
      info,
      child,
      profile,
      stdoutDecoder: createOutputDecoder(profile.encoding),
      stderrDecoder: createOutputDecoder(profile.encoding),
      ring: [],
      ringBytes: 0,
      pending: "",
      pendingBytes: 0,
      lastActivity: startedAt,
      closing: false,
      exitEmitted: false,
    };
    if (typeof child.pid === "number") info.pid = child.pid;
    this.terminals.set(terminalId, record);
    this.pruneExited();

    child.stdout?.on("data", (chunk: Buffer) => this.onChildData(record, "stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer) => this.onChildData(record, "stderr", chunk));

    return new Promise<TerminalInfo>((resolve, reject) => {
      let settled = false;
      child.once("spawn", () => {
        if (settled) return;
        settled = true;
        info.state = "ready";
        this.emit({ type: "state", terminal: { ...info } });
        // profile.initInput：就绪后首条初始化命令（PowerShell 家族统一输出编码为 UTF-8）。
        if (profile.initInput) child.stdin?.write(profile.initInput);
        resolve({ ...info });
      });
      child.once("error", (err: NodeJS.ErrnoException) => {
        if (settled) {
          this.emit({ type: "error", terminalId, code: "spawn_failed", message: err.message });
          return;
        }
        settled = true;
        info.state = "error";
        info.reason = err.message;
        this.emit({ type: "state", terminal: { ...info } });
        this.emit({ type: "error", terminalId, code: "spawn_failed", message: err.message });
        reject(new TerminalError("spawn_failed", `无法启动 ${profile.command}：${err.code ?? ""} ${err.message}`));
      });
      child.once("close", (code, signal) => this.onChildClose(record, code, signal));
    });
  }

  /** 写 stdin：先按 shell 行尾归一，再逐行过危险命令闸（fail-closed）。 */
  input(terminalId: string, data: string): TerminalInputResult {
    const record = this.requireReady(terminalId);
    if (typeof data !== "string" || data.length === 0) return { accepted: true };
    const bytes = Buffer.byteLength(data, "utf8");
    if (bytes > this.maxInputBytes) {
      throw new TerminalError("input_too_large", `单次输入 ${bytes}B 超过上限 ${this.maxInputBytes}B`);
    }
    const normalized = this.normalizeInput(record.profile, data);
    const lines = normalized.split("\n").map((line) => line.replace(/\r$/, ""));
    for (const line of lines) {
      if (!line.trim()) continue;
      const check = hardRuleCheck(line);
      if (check.blocked) {
        const reason = check.reason ?? "危险命令已拦截";
        this.emit({ type: "data", terminalId, data: `\n[危险命令已拦截] ${reason}\n` });
        // 被拦截的行没有写入 stdin；补一条空行使 shell 回到新提示符，避免悬挂在续行等待。
        record.child.stdin?.write(record.profile.lineEnding === "crlf" ? "\r\n" : "\n");
        return { accepted: false, blocked: true, reason };
      }
    }
    record.child.stdin?.write(normalized);
    record.lastActivity = this.now();
    return { accepted: true };
  }

  /** v1 无 PTY：只回 ack，不改变进程窗口尺寸。 */
  resize(terminalId: string, cols: number, rows: number): TerminalResizeResult {
    this.require(terminalId);
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
      throw new TerminalError("not_ready", `无效尺寸：${cols}x${rows}`);
    }
    return { applied: false, cols, rows, reason: "v1 管道模式不支持 resize（无 PTY）" };
  }

  /** 发送 Ctrl+C：写 \x03，POSIX 家族同时给进程组 SIGINT。 */
  interrupt(terminalId: string): boolean {
    const record = this.require(terminalId);
    record.lastActivity = this.now();
    try {
      record.child.stdin?.write("\u0003");
    } catch {
      /* 已退出 */
    }
    if (record.profile.kind !== "windows" && record.child.pid) {
      try {
        process.kill(-record.child.pid, "SIGINT");
      } catch {
        /* 非进程组（或已退出）忽略 */
      }
    }
    return true;
  }

  /** 关闭单终端：标记 exited、杀进程树；实际退出事件由 close 回调补齐。 */
  close(terminalId: string, reason = "closed"): void {
    const record = this.terminals.get(terminalId);
    if (!record || record.info.state === "exited" || record.info.state === "error") return;
    record.closing = true;
    record.info.state = "exited";
    record.info.reason = reason;
    this.flush(record);
    void killProcessTree(record.child);
    this.emit({ type: "state", terminal: { ...record.info } });
  }

  closeSession(sessionId: string): number {
    let count = 0;
    for (const record of this.terminals.values()) {
      if (record.info.sessionId === sessionId && record.info.state !== "exited" && record.info.state !== "error") {
        this.close(record.info.terminalId, "session_closed");
        count += 1;
      }
    }
    return count;
  }

  closeAll(reason = "disposed"): number {
    let count = 0;
    for (const record of this.terminals.values()) {
      if (record.info.state !== "exited" && record.info.state !== "error") {
        this.close(record.info.terminalId, reason);
        count += 1;
      }
    }
    return count;
  }

  /** 重连回放：返回 ring buffer 内最近输出。 */
  history(terminalId: string): string {
    const record = this.require(terminalId);
    return record.ring.join("");
  }

  activeCount(): number {
    let count = 0;
    for (const record of this.terminals.values()) {
      if (record.info.state === "ready" || record.info.state === "starting") count += 1;
    }
    return count;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.idleTimer);
    for (const record of this.terminals.values()) {
      if (record.flushTimer) clearTimeout(record.flushTimer);
      void killProcessTree(record.child);
    }
    this.terminals.clear();
    this.listeners.clear();
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new TerminalError("disposed", "TerminalManager 已释放");
  }

  private async resolveProfile(key?: ShellKey): Promise<ShellProfile> {
    if (key) {
      const profile = this.registry.get(key);
      const availability = await this.registry.detect(key);
      if (!availability.available) {
        throw new TerminalError(
          "profile_unavailable",
          `shell ${key} 不可用：${availability.reason ?? "未探测到"}`,
          availability.suggestion,
        );
      }
      return profile;
    }
    const profile = await this.registry.defaultProfile();
    if (!profile) {
      throw new TerminalError("profile_unavailable", "当前环境未探测到可用 shell", "请安装 bash/sh，或检查 PATH");
    }
    return profile;
  }

  private normalizeInput(profile: ShellProfile, data: string): string {
    const lf = data.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    return profile.lineEnding === "crlf" ? lf.replace(/\n/g, "\r\n") : lf;
  }

  private require(terminalId: string): TerminalRecord {
    const record = this.terminals.get(terminalId);
    if (!record) throw new TerminalError("not_found", `终端不存在：${terminalId}`);
    return record;
  }

  private requireReady(terminalId: string): TerminalRecord {
    const record = this.require(terminalId);
    if (record.info.state !== "ready") {
      throw new TerminalError("not_ready", `终端未就绪（当前 ${record.info.state}）：${terminalId}`);
    }
    return record;
  }

  private onChildData(record: TerminalRecord, stream: "stdout" | "stderr", chunk: Buffer): void {
    const decoder = stream === "stdout" ? record.stdoutDecoder : record.stderrDecoder;
    const text = decoder.decode(chunk);
    if (!text) return;
    this.appendRing(record, text);
    record.lastActivity = this.now();
    record.pending += text;
    record.pendingBytes += Buffer.byteLength(text, "utf8");
    if (record.pendingBytes >= FLUSH_THRESHOLD_BYTES) {
      this.flush(record);
    } else if (!record.flushTimer) {
      record.flushTimer = setTimeout(() => {
        record.flushTimer = undefined;
        this.flush(record);
      }, this.flushIntervalMs);
      record.flushTimer.unref?.();
    }
  }

  private appendRing(record: TerminalRecord, text: string): void {
    record.ring.push(text);
    record.ringBytes += Buffer.byteLength(text, "utf8");
    while (record.ringBytes > this.bufferBytes && record.ring.length > 1) {
      const removed = record.ring.shift();
      if (removed) record.ringBytes -= Buffer.byteLength(removed, "utf8");
    }
  }

  private flush(record: TerminalRecord): void {
    if (record.flushTimer) {
      clearTimeout(record.flushTimer);
      record.flushTimer = undefined;
    }
    if (!record.pending) return;
    const text = normalizeTerminalText(record.pending);
    record.pending = "";
    record.pendingBytes = 0;
    if (text) this.emit({ type: "data", terminalId: record.info.terminalId, data: text });
  }

  private onChildClose(record: TerminalRecord, code: number | null, signal: NodeJS.Signals | null): void {
    this.flush(record);
    const tail = record.stdoutDecoder.flush() + record.stderrDecoder.flush();
    if (tail) {
      this.appendRing(record, tail);
      record.pending += tail;
      record.pendingBytes += Buffer.byteLength(tail, "utf8");
      this.flush(record);
    }
    if (record.info.state !== "exited") {
      record.info.state = "exited";
      record.info.reason = record.closing ? `closed:${record.info.reason ?? "closed"}` : "process_exit";
    }
    if (!record.exitEmitted) {
      record.exitEmitted = true;
      this.emit({ type: "exit", terminalId: record.info.terminalId, code, signal });
    }
    this.emit({ type: "state", terminal: { ...record.info } });
  }

  private sweepIdle(): void {
    if (this.disposed) return;
    const now = this.now();
    for (const record of this.terminals.values()) {
      if (record.info.state !== "ready") continue;
      if (now - record.lastActivity >= this.idleMs) this.close(record.info.terminalId, "idle");
    }
  }

  private pruneExited(): void {
    const exited = Array.from(this.terminals.values()).filter(
      (r) => r.info.state === "exited" || r.info.state === "error",
    );
    if (exited.length <= MAX_RETAINED_EXITED) return;
    exited
      .sort((a, b) => a.info.startedAt - b.info.startedAt)
      .slice(0, exited.length - MAX_RETAINED_EXITED)
      .forEach((r) => this.terminals.delete(r.info.terminalId));
  }

  private emit(event: TerminalEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* 监听器异常不影响终端 */
      }
    }
  }
}