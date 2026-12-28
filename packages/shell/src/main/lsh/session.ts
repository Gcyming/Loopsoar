/**
 * lsh 的会话状态与执行入口。
 *
 * 会话持有：cwd、环境变量、位置参数、函数、别名、上一条命令的退出码、历史。
 * 这些都是「shell 之所以是 shell」的部分 —— 每条命令单独起进程就全丢了。
 */
import os from "node:os";
import path from "node:path";
import { PassThrough, type Writable } from "node:stream";
import { createState, runScript, type ExecIo, type Job, type ShellState } from "./exec.js";

export interface LshSessionOptions {
  cwd: string;
  env: Record<string, string>;
  /** 提示符里的名字（默认 lsh）。 */
  name?: string;
  /** stdout 输出回调（子进程写 stdout；测试里收集）。 */
  onOutput?: (text: string) => void;
  /**
   * stderr 输出回调。
   *
   * 必须与 stdout 分开：以前两者共用一个回调，于是 `echo err >&2` 的内容被写进 stdout，
   * `2>/dev/null` 挡不住、`2>&1` 下还会重复一次。未提供时退回 onOutput（保持老调用方行为）。
   */
  onError?: (text: string) => void;
}

export interface LshRunResult {
  out: string;
  err: string;
  code: number;
  /** 调用了 exit 时的退出码。 */
  exitCode?: number;
  /** 是否已经通过 onOutput 实时输出过（调用方不要再打印一次）。 */
  streamed?: boolean;
  /** stderr 是否已经实时输出过（与 stdout 分开判断，否则 `>&2` 会重复打印）。 */
  streamedErr?: boolean;
}

/** 提示符：lsh ~/proj $ */
export function formatPrompt(cwd: string, name = "lsh"): string {
  const home = os.homedir();
  const shown = cwd === home ? "~" : cwd.startsWith(home) ? "~" + cwd.slice(home.length) : cwd;
  return "\x1b[38;5;180m" + name + "\x1b[0m \x1b[38;5;110m" + shown + "\x1b[0m $ ";
}

export class LshSession {
  cwd: string;
  readonly env: Record<string, string>;
  readonly history: string[] = [];
  lastCode = 0;
  private readonly name: string;
  private readonly onOutput?: (text: string) => void;
  private readonly onError?: (text: string) => void;
  private state: ShellState;
  private signal = { aborted: false };
  private running = false;
  private streamedOut = false;
  private streamedErr = false;
  private readonly jobs: Job[] = [];

  constructor(options: LshSessionOptions) {
    this.cwd = options.cwd;
    this.env = { ...options.env };
    this.name = options.name ?? "lsh";
    this.onOutput = options.onOutput;
    this.onError = options.onError ?? options.onOutput;
    this.state = createState(this.cwd, this.env);
  }

  prompt(): string {
    return formatPrompt(this.cwd, this.name);
  }

  interrupt(): void {
    this.signal.aborted = true;
  }

  get busy(): boolean {
    return this.running;
  }

  /** 当前状态（测试与调试用）。 */
  get shellState(): ShellState {
    return this.state;
  }

  /** 同步状态回会话（cwd/env 可能被 cd / export 改掉）。 */
  private syncBack(): void {
    this.cwd = this.state.cwd;
    this.lastCode = this.state.lastCode;
    for (const key of Object.keys(this.env)) {
      if (!(key in this.state.env)) delete this.env[key];
    }
    for (const [key, value] of Object.entries(this.state.env)) {
      if ((key.startsWith("LSH_") && !key.startsWith("LSH_OPT_")) || key.includes("[")) continue;
      if (this.env[key] !== value) this.env[key] = value;
    }
  }

  /** 执行一段源码（可多行）。 */
  async run(source: string): Promise<LshRunResult> {
    const text = source.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!text.trim()) return { out: "", err: "", code: this.lastCode };
    for (const line of text.split("\n")) this.history.push(line);
    if (this.history.length > 1000) this.history.splice(0, this.history.length - 1000);
    this.state.env.LSH_HISTORY = this.history.join("\n");
    this.signal = { aborted: false };
    this.streamedOut = false;
    this.streamedErr = false;
    this.running = true;

    const out = new PassThrough();
    const err = new PassThrough();
    let outText = "";
    let errText = "";
    out.on("data", (chunk: Buffer) => {
      const value = chunk.toString("utf8");
      outText += value;
      this.onOutput?.(value);
      this.streamedOut = true;
    });
    err.on("data", (chunk: Buffer) => {
      const value = chunk.toString("utf8");
      errText += value;
      // stderr 走独立回调：与 stdout 共用一个回调会让 `2>/dev/null` 失效
      this.onError?.(value);
      this.streamedErr = true;
    });

    const io: ExecIo = {
      stdout: out as unknown as Writable,
      stderr: err as unknown as Writable,
      jobs: this.jobs,
      signal: this.signal,
      depth: 0,
    };
    try {
      const code = await runScript(text, this.state, io);
      this.lastCode = this.state.pendingExit ?? code;
      this.syncBack();
      return {
        out: outText,
        err: errText,
        code: this.lastCode,
        ...(this.state.pendingExit !== undefined ? { exitCode: this.state.pendingExit } : {}),
        streamed: this.streamedOut,
        streamedErr: this.streamedErr,
      };
    } finally {
      this.running = false;
    }
  }
}
