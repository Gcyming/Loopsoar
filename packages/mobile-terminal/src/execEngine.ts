/**
 * ExecEngine：Agent 面（非 PTY）统一执行引擎。
 * 一次 shell 命令 / run_code 共用一个管道：流式事件 → 超时杀进程树 → 20k 截断 + spill 落盘。
 * 引擎不含平台分支；平台差异来自 ShellProfile / LanguageRuntime / processTree 适配层。
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { clipToolOutput, DEFAULT_TOOL_OUTPUT_MAX_CHARS } from "loopsoar-core/engine";
import { classifyCommand } from "loopsoar-core/tools/classifier";
import { hardRuleCheck } from "loopsoar-core/tools/hard_rules";
import { TERMINAL_MAX_BYTES, TERMINAL_TIMEOUT_MS } from "loopsoar-contracts/security-policy";

import { buildExecEnv } from "./env.js";
import {
  createLanguageRuntimeRegistry,
  resolveRuntimeInvocation,
  type LanguageRuntimeRegistry,
  type LanguageRuntimeRegistryOptions,
} from "./languages.js";
import { CwdError, resolveCwdWithin, resolveRootDir } from "./paths.js";
import { killProcessTree } from "./processTree.js";
import {
  createShellProfileRegistry,
  type ShellKey,
  type ShellProfile,
  type ShellProfileRegistry,
  type ShellProfileRegistryOptions,
} from "./shellProfiles.js";
import { createOutputDecoder, limitLines } from "./text.js";

export type ExecEngineErrorCode =
  | "disposed"
  | "invalid_session"
  | "invalid_timeout"
  | "invalid_code"
  | "profile_unavailable"
  | "runtime_unavailable"
  | "blocked"
  | "cwd_missing"
  | "cwd_not_directory"
  | "cwd_escape"
  | "spawn_failed"
  | "aborted";

export class ExecEngineError extends Error {
  constructor(
    public readonly code: ExecEngineErrorCode,
    message: string,
    public readonly suggestion?: string,
  ) {
    super(message);
    this.name = "ExecEngineError";
  }
}

export interface ExecRunOptions {
  sessionId: string;
  command: string;
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  profile?: ShellKey;
  signal?: AbortSignal;
  toolName?: string;
}

export interface RunCodeOptions {
  sessionId: string;
  runtime: string;
  code: string;
  cwd?: string;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  signal?: AbortSignal;
  /** 调试用：保留临时目录并返回 codeFile 路径（正常执行必删）。 */
  keepTemp?: boolean;
}

export interface ExecResult {
  ok: boolean;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  aborted: boolean;
  stdout: string;
  stderr: string;
  /** 按到达顺序合并 stdout/stderr 的完整语义文本（可能已 20k 截断）。 */
  content: string;
  clipped: boolean;
  omittedChars: number;
  spillPath?: string;
  cwd: string;
  durationMs: number;
  truncatedByBytes: boolean;
  profile?: ShellKey;
  runtime?: string;
  /** 仅 keepTemp=true 时返回。 */
  codeFile?: string;
}

export type ExecEvent =
  | {
      type: "start";
      mode: "shell" | "code";
      sessionId: string;
      profile?: ShellKey;
      runtime?: string;
      cwd: string;
      startedAt: number;
    }
  | { type: "stdout"; data: string }
  | { type: "stderr"; data: string }
  | {
      type: "exit";
      code: number | null;
      signal: NodeJS.Signals | null;
      timedOut: boolean;
      durationMs: number;
    };

export interface SpillRequest {
  sessionId: string;
  toolName: string;
  text: string;
  command?: string;
  runtime?: string;
}

export type SpillHandler = (req: SpillRequest) => Promise<{ path: string } | undefined>;

export interface ExecEngineOptions {
  rootDir: string;
  shellRegistry?: ShellProfileRegistry;
  languageRegistry?: LanguageRuntimeRegistry;
  shellRegistryOptions?: ShellProfileRegistryOptions;
  languageRegistryOptions?: LanguageRuntimeRegistryOptions;
  env?: Record<string, string | undefined>;
  defaultTimeoutMs?: number;
  maxOutputChars?: number;
  maxCaptureBytes?: number;
  spill?: SpillHandler;
  /** 受限注入（测试用）：替换 spawn 实现。 */
  spawnImpl?: typeof spawn;
}

interface ExecuteSpec {
  sessionId: string;
  mode: "shell" | "code";
  toolName: string;
  label: string;
  command: string;
  args: string[];
  verbatim?: boolean;
  encoding: "utf-8" | "gbk";
  initEnv?: Record<string, string>;
  cwd: string;
  timeoutMs: number;
  extraEnv?: Record<string, string | undefined>;
  signal?: AbortSignal;
  profile?: ShellKey;
  runtime?: string;
  codeFile?: string;
  keepTemp?: boolean;
}

const MAX_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_CODE_CHARS = 200_000;

export class ExecEngine {
  readonly rootDir: string;
  private readonly shells: ShellProfileRegistry;
  private readonly languages: LanguageRuntimeRegistry;
  private readonly baseEnv: Record<string, string | undefined>;
  private readonly defaultTimeoutMs: number;
  private readonly maxOutputChars: number;
  private readonly maxCaptureBytes: number;
  private readonly spill?: SpillHandler;
  private readonly spawnImpl: typeof spawn;
  private readonly listeners = new Set<(event: ExecEvent) => void>();
  private readonly cwdBySession = new Map<string, string>();
  private readonly running = new Map<string, Set<ChildProcess>>();
  private disposed = false;

  constructor(opts: ExecEngineOptions) {
    this.rootDir = resolveRootDir(opts.rootDir);
    this.baseEnv = opts.env ?? (process.env as Record<string, string | undefined>);
    this.shells = opts.shellRegistry ?? createShellProfileRegistry({ baseEnv: this.baseEnv, ...(opts.shellRegistryOptions ?? {}) });
    this.languages = opts.languageRegistry ?? createLanguageRuntimeRegistry({ baseEnv: this.baseEnv, ...(opts.languageRegistryOptions ?? {}) });
    this.defaultTimeoutMs = opts.defaultTimeoutMs ?? TERMINAL_TIMEOUT_MS;
    this.maxOutputChars = opts.maxOutputChars ?? DEFAULT_TOOL_OUTPUT_MAX_CHARS;
    this.maxCaptureBytes = opts.maxCaptureBytes ?? TERMINAL_MAX_BYTES;
    this.spill = opts.spill;
    this.spawnImpl = opts.spawnImpl ?? spawn;
  }

  get shellRegistry(): ShellProfileRegistry {
    return this.shells;
  }

  get languageRegistry(): LanguageRuntimeRegistry {
    return this.languages;
  }

  onEvent(listener: (event: ExecEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getSessionCwd(sessionId: string): string | undefined {
    return this.cwdBySession.get(sessionId);
  }

  setSessionCwd(sessionId: string, cwd: string): string {
    const resolved = resolveCwdWithin(this.rootDir, cwd);
    this.cwdBySession.set(sessionId, resolved);
    return resolved;
  }

  resetSession(sessionId: string): void {
    this.cwdBySession.delete(sessionId);
  }

  activeCount(): number {
    let count = 0;
    for (const set of this.running.values()) count += set.size;
    return count;
  }

  /** shell 命令执行（ops_bash 的引擎入口；引擎内再兜底一次危险命令闸）。 */
  async run(opts: ExecRunOptions): Promise<ExecResult> {
    this.assertNotDisposed();
    const sessionId = this.requireSession(opts.sessionId);
    if (typeof opts.command !== "string" || opts.command.length === 0) {
      throw new ExecEngineError("blocked", "命令不能为空");
    }
    const blocked = hardRuleCheck(opts.command);
    if (blocked.blocked) {
      throw new ExecEngineError("blocked", blocked.reason ?? "危险命令已拦截");
    }
    // 二道闸：命令分类器。当前实现与 hardRuleCheck 等价，只为接入未来更细的分类扩展；
    // 与桌面 terminalTools 的「硬规则 → 分类器」fail-closed 结构同构。
    if (classifyCommand(opts.command) === "block") {
      throw new ExecEngineError("blocked", "危险命令已拦截（分类器）");
    }
    const profile = await this.resolveProfile(opts.profile);
    const cwd = this.resolveCwdForRun(sessionId, opts.cwd);
    return this.execute({
      sessionId,
      mode: "shell",
      toolName: opts.toolName ?? "ops_bash",
      label: opts.command,
      command: profile.command,
      args: profile.execArgs(opts.command),
      verbatim: profile.verbatim,
      encoding: profile.encoding,
      initEnv: profile.initEnv,
      cwd,
      timeoutMs: opts.timeoutMs ?? this.defaultTimeoutMs,
      extraEnv: opts.env,
      signal: opts.signal,
      profile: profile.key,
    });
  }

  /** 语言运行时执行（ops_run_code 的引擎入口）：临时文件 → 解释器 → 流式 → 清理。 */
  async runCode(opts: RunCodeOptions): Promise<ExecResult> {
    this.assertNotDisposed();
    const sessionId = this.requireSession(opts.sessionId);
    const runtime = this.languages.get(opts.runtime);
    if (!runtime) {
      const available = this.languages.list().map((r) => r.key).join(", ");
      throw new ExecEngineError(
        "runtime_unavailable",
        `未注册的运行时：${opts.runtime}`,
        available ? `可用运行时：${available}` : "当前无已注册运行时",
      );
    }
    const availability = await this.languages.detect(runtime.key);
    if (!availability.available) {
      throw new ExecEngineError(
        "runtime_unavailable",
        `运行时 ${runtime.key} 不可用：${availability.reason ?? "未探测到"}`,
        availability.suggestion,
      );
    }
    if (typeof opts.code !== "string" || opts.code.trim().length === 0) {
      throw new ExecEngineError("invalid_code", "code 不能为空");
    }
    if (opts.code.length > MAX_CODE_CHARS) {
      throw new ExecEngineError("invalid_code", `code 过长（${opts.code.length} 字符，上限 ${MAX_CODE_CHARS}）`);
    }
    const cwd = this.resolveCwdForRun(sessionId, opts.cwd);
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "loopsoar-runcode-"));
    const codeFile = path.join(dir, `main${runtime.fileExtension}`);
    await fs.writeFile(codeFile, opts.code, { encoding: "utf8", mode: 0o600 });
    try {
      // 入口可能是不带执行位的脚本（Android assets），统一交给 resolveRuntimeInvocation 决定启动方式。
      const invocation = resolveRuntimeInvocation(runtime, runtime.execArgs(codeFile), this.baseEnv);
      const result = await this.execute({
        sessionId,
        mode: "code",
        toolName: "ops_run_code",
        label: `${runtime.key} ${path.basename(codeFile)}`,
        command: invocation.command,
        args: invocation.args,
        encoding: runtime.encoding,
        initEnv: runtime.initEnv,
        cwd,
        timeoutMs: opts.timeoutMs ?? this.defaultTimeoutMs,
        extraEnv: opts.env,
        signal: opts.signal,
        runtime: runtime.key,
        codeFile,
        keepTemp: opts.keepTemp,
      });
      return opts.keepTemp ? { ...result, codeFile } : result;
    } finally {
      if (!opts.keepTemp) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const set of this.running.values()) {
      for (const child of set) void killProcessTree(child);
    }
    this.running.clear();
    this.cwdBySession.clear();
    this.listeners.clear();
  }

  private assertNotDisposed(): void {
    if (this.disposed) throw new ExecEngineError("disposed", "ExecEngine 已释放");
  }

  private requireSession(sessionId: string): string {
    if (typeof sessionId !== "string" || sessionId.length === 0) {
      throw new ExecEngineError("invalid_session", "sessionId 不能为空");
    }
    return sessionId;
  }

  private async resolveProfile(requested?: ShellKey): Promise<ShellProfile> {
    if (requested) {
      const profile = this.shells.get(requested);
      // 内置 shell 不是可执行文件：绝不能拿去 spawn（会得到 ENOENT 并让 ops_bash 全废）。
      if (profile.builtin === true) {
        throw new ExecEngineError(
          "profile_unavailable",
          "内置 shell 只用于交互式终端，不能作为命令执行器",
          "请改用系统 shell（bash/sh/powershell）",
        );
      }
      const availability = await this.shells.detect(requested);
      if (!availability.available) {
        throw new ExecEngineError(
          "profile_unavailable",
          `shell ${requested} 不可用：${availability.reason ?? "未探测到"}`,
          availability.suggestion,
        );
      }
      return profile;
    }
    const profile = await this.shells.defaultProfile();
    if (!profile) {
      throw new ExecEngineError("profile_unavailable", "当前环境未探测到可用 shell", "请安装 bash/sh，或检查 PATH");
    }
    return profile;
  }

  private resolveCwdForRun(sessionId: string, requested?: string): string {
    try {
      const cwd = resolveCwdWithin(this.rootDir, requested, this.cwdBySession.get(sessionId));
      if (requested !== undefined) this.cwdBySession.set(sessionId, cwd);
      return cwd;
    } catch (err) {
      if (err instanceof CwdError) throw new ExecEngineError(err.code, err.message);
      throw err;
    }
  }

  private normalizeTimeout(timeoutMs?: number): number {
    const value = timeoutMs ?? this.defaultTimeoutMs;
    if (!Number.isFinite(value) || value <= 0) {
      throw new ExecEngineError("invalid_timeout", `无效超时：${timeoutMs}`);
    }
    return Math.min(Math.max(1_000, Math.round(value)), MAX_TIMEOUT_MS);
  }

  private emit(event: ExecEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        /* 监听器异常不能影响执行 */
      }
    }
  }

  private track(sessionId: string, child: ChildProcess): void {
    let set = this.running.get(sessionId);
    if (!set) {
      set = new Set();
      this.running.set(sessionId, set);
    }
    set.add(child);
    child.once("close", () => {
      const current = this.running.get(sessionId);
      current?.delete(child);
      if (current && current.size === 0) this.running.delete(sessionId);
    });
  }

  private execute(spec: ExecuteSpec): Promise<ExecResult> {
    const timeoutMs = this.normalizeTimeout(spec.timeoutMs);
    const env = buildExecEnv({ base: this.baseEnv, initEnv: spec.initEnv, extra: spec.extraEnv });
    const startedAt = Date.now();
    const cwd = spec.cwd;

    return new Promise<ExecResult>((resolve, reject) => {
      let stdoutDecoder;
      let stderrDecoder;
      try {
        stdoutDecoder = createOutputDecoder(spec.encoding);
        stderrDecoder = createOutputDecoder(spec.encoding);
      } catch (err) {
        reject(new ExecEngineError("runtime_unavailable", err instanceof Error ? err.message : String(err)));
        return;
      }

      let child: ChildProcess;
      try {
        child = this.spawnImpl(spec.command, spec.args, {
          cwd,
          env: env as NodeJS.ProcessEnv,
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
          windowsHide: true,
          windowsVerbatimArguments: spec.verbatim === true,
        });
      } catch (err) {
        reject(new ExecEngineError("spawn_failed", `无法启动 ${spec.command}：${err instanceof Error ? err.message : String(err)}`));
        return;
      }
      this.track(spec.sessionId, child);
      this.emit({
        type: "start",
        mode: spec.mode,
        sessionId: spec.sessionId,
        ...(spec.profile ? { profile: spec.profile } : {}),
        ...(spec.runtime ? { runtime: spec.runtime } : {}),
        cwd,
        startedAt,
      });

      /**
       * stdout/stderr 用数组累积，最后 join 一次。
       *
       * 为什么不是字符串 +=：V8 的 rope 在**短时间大量小块**下会退化成 O(n²)，
       * 一条输出几 MB 的构建命令能吃掉几百毫秒——这正是 ops_bash「性能一般」的一部分。
       * 数组 push 是摊销 O(1)，join 一次线性。
       */
      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let truncatedByBytes = false;
      let timedOut = false;
      let aborted = spec.signal?.aborted === true;
      let settled = false;
      const merged: string[] = [];

      const append = (stream: "stdout" | "stderr", text: string): void => {
        if (!text) return;
        if (stream === "stdout") stdoutChunks.push(text);
        else stderrChunks.push(text);
        merged.push(text);
        this.emit({ type: stream, data: text });
      };

      const onData = (stream: "stdout" | "stderr") => (chunk: Buffer) => {
        if (settled) return;
        if (stream === "stdout") stdoutBytes += chunk.length;
        else stderrBytes += chunk.length;
        if ((stream === "stdout" ? stdoutBytes : stderrBytes) > this.maxCaptureBytes) {
          truncatedByBytes = true;
          return;
        }
        const decoder = stream === "stdout" ? stdoutDecoder : stderrDecoder;
        append(stream, decoder.decode(chunk));
      };

      child.stdout?.on("data", onData("stdout"));
      child.stderr?.on("data", onData("stderr"));

      let timer: NodeJS.Timeout | undefined;
      let fallbackTimer: NodeJS.Timeout | undefined;
      let abortListener: (() => void) | undefined;

      const clearTimers = (): void => {
        if (timer) clearTimeout(timer);
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (abortListener && spec.signal) spec.signal.removeEventListener("abort", abortListener);
      };

      const kill = (): void => {
        void killProcessTree(child);
        if (!fallbackTimer) {
          fallbackTimer = setTimeout(() => {
            if (settled) return;
            void finalize(child.exitCode, child.signalCode, true);
          }, 5_000);
          fallbackTimer.unref?.();
        }
      };

      const finalize = async (code: number | null, signal: NodeJS.Signals | null, forced = false): Promise<void> => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (stdoutDecoder) append("stdout", stdoutDecoder.flush());
        if (stderrDecoder) append("stderr", stderrDecoder.flush());
        const durationMs = Date.now() - startedAt;
        const rawContent = merged.join("");
        let spillPath: string | undefined;
        if (rawContent.length > this.maxOutputChars && this.spill) {
          try {
            const spilled = await this.spill({
              sessionId: spec.sessionId,
              toolName: spec.toolName,
              text: rawContent,
              ...(spec.mode === "shell" ? { command: spec.label } : {}),
              ...(spec.runtime ? { runtime: spec.runtime } : {}),
            });
            spillPath = spilled?.path;
          } catch {
            spillPath = undefined;
          }
        }
        const clipped = clipToolOutput(rawContent, {
          maxChars: this.maxOutputChars,
          ...(spillPath ? { spillPath } : {}),
        });
        const result: ExecResult = {
          ok: code === 0 && !timedOut && !aborted && !forced,
          exitCode: code,
          signal,
          timedOut,
          aborted,
          stdout: limitLines(clipToolOutput(stdoutChunks.join(""), { maxChars: this.maxOutputChars }).text),
          stderr: limitLines(clipToolOutput(stderrChunks.join(""), { maxChars: this.maxOutputChars }).text),
          content: clipped.text,
          clipped: clipped.clipped,
          omittedChars: clipped.omittedChars,
          ...(spillPath ? { spillPath } : {}),
          cwd,
          durationMs,
          truncatedByBytes,
          ...(spec.profile ? { profile: spec.profile } : {}),
          ...(spec.runtime ? { runtime: spec.runtime } : {}),
        };
        this.emit({ type: "exit", code, signal, timedOut, durationMs });
        resolve(result);
      };

      child.once("error", (err: NodeJS.ErrnoException) => {
        if (settled) return;
        settled = true;
        clearTimers();
        reject(
          new ExecEngineError(
            "spawn_failed",
            `无法执行 ${spec.command}：${err.code ? err.code + " " : ""}${err.message}`,
          ),
        );
      });

      child.once("close", (code, signal) => {
        void finalize(code, signal);
      });

      timer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        kill();
      }, timeoutMs);
      timer.unref?.();

      if (spec.signal) {
        abortListener = () => {
          if (settled) return;
          aborted = true;
          kill();
        };
        if (spec.signal.aborted) {
          aborted = true;
          kill();
        } else {
          spec.signal.addEventListener("abort", abortListener, { once: true });
        }
      }
    });
  }
}