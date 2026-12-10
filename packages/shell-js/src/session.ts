/**
 * ShellSession：一个有状态的 shell 会话。
 *
 * 为什么是「会话」而不是「函数」：cd / export / PWD 都是**状态**，
 * 一个无状态的执行器每次调用都要把上下文从外面重新灌一遍，
 * 那样用户敲 cd .. 之后 pwd 还是老目录——这正是玩具 shell 的失败点。
 */
import fs from "node:fs";
import path from "node:path";
import { BUILTIN_MAP, BUILTIN_NAMES, resolvePath } from "./builtins.js";
import { runList, type ExecContext, type JobRecord } from "./exec.js";
import { parse } from "./parser.js";
import { expandCommandSubstitution } from "./prepass.js";

export interface ShellSessionOptions {
  /** 工作区根：所有路径解析后不得越出。 */
  rootDir: string;
  /** 初始 cwd（默认 rootDir）。 */
  cwd?: string;
  /** 初始环境变量。 */
  env?: Record<string, string>;
  /** 输出回调；宿主把它接到终端。 */
  onOutput?: (text: string) => void;
  /** 历史持久化（可选）；不注入则只在内存里。 */
  historyStore?: { load(): string[]; save(lines: string[]): void };
  /** 一次 feed 最多积累多少行未闭合输入（防止一个坏引号吃光内存）。 */
  maxPendingLines?: number;
}

export interface ShellFeedResult {
  /** 是否已经执行完（false = 输入还不完整，等下一行）。 */
  done: boolean;
  /** 这次执行产生的输出（已通过 onOutput 同步推过一遍；这里是副本，便于测试）。 */
  output: string;
  /** 退出码；未执行时为 null。 */
  code: number | null;
  /** 用户在命令里写了 exit。 */
  exit?: boolean;
}

const DEFAULT_ENV: Record<string, string> = {
  PS1: "",
  TERM: "xterm-256color",
  LANG: "C.UTF-8",
  LC_ALL: "C.UTF-8",
};

const MAX_HISTORY = 500;

export class ShellSession {
  private cwdValue: string;
  private envValue: Record<string, string>;
  private readonly rootDir: string;
  private readonly onOutput: (text: string) => void;
  private readonly historyStore?: { load(): string[]; save(lines: string[]): void };
  private readonly historyLines: string[];
  private readonly maxPendingLines: number;
  private pending: string[] = [];
  private exitCode = 0;
  private exitRequested = false;
  private abortController: AbortController | null = null;
  private readonly jobs: JobRecord[] = [];
  private lastBgPid = 0;

  constructor(opts: ShellSessionOptions) {
    this.rootDir = path.resolve(opts.rootDir);
    this.cwdValue = opts.cwd ? path.resolve(opts.cwd) : this.rootDir;
    // cwd 必须在根内：否则一开始就能用 .. 逃出去
    if (this.cwdValue !== this.rootDir && !this.cwdValue.startsWith(this.rootDir + path.sep)) {
      this.cwdValue = this.rootDir;
    }
    this.envValue = { ...DEFAULT_ENV, ...(opts.env ?? {}) };
    this.envValue.PWD = this.cwdValue;
    this.onOutput = opts.onOutput ?? (() => {});
    this.historyStore = opts.historyStore;
    this.historyLines = opts.historyStore?.load() ?? [];
    this.maxPendingLines = opts.maxPendingLines ?? 64;
  }

  get cwd(): string {
    return this.cwdValue;
  }

  get env(): Record<string, string> {
    return { ...this.envValue };
  }

  get history(): string[] {
    return [...this.historyLines];
  }

  /** 提示符文本（ANSI 着色由宿主决定，这里只出纯文本）。 */
  prompt(): string {
    return this.shortenPath(this.cwdValue) + " $ ";
  }

  private shortenPath(cwd: string): string {
    const normalized = cwd.replace(/\\/g, "/");
    const root = this.rootDir.replace(/\\/g, "/");
    if (normalized === root) return "~";
    if (normalized.startsWith(root + "/")) return "~/" + normalized.slice(root.length + 1);
    return normalized;
  }

  /**
   * 执行一段脚本并把输出收集成字符串（bash/sh 内建用）。
   *
   * 为什么需要它：`curl -fsSL … | bash` 是所有安装脚本的默认形态。
   * 没有这条路，用户在这个 shell 里连"装个东西"都做不到。
   */
  async runScriptText(text: string): Promise<string> {
    let captured = "";
    await this.runSource(text, (chunk: string) => {
      captured += chunk;
    });
    return captured;
  }

  /**
   * 喂一行输入。
   *
   * 关键语义：语法错误（引号没闭合）不能抛给调用方——用户正在敲，还没写完。
   * 所以这里返回 done:false 让宿主继续等；只有真正解析成功的行才执行。
   */
  async feed(line: string): Promise<ShellFeedResult> {
    if (this.exitRequested) return { done: true, output: "", code: this.exitCode, exit: true };
    this.pending.push(line);
    const source = this.pending.join("\n");
    let ast;
    try {
      ast = parse(source);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/没有闭合|缺少目标/.test(message) && this.pending.length < this.maxPendingLines) {
        return { done: false, output: "", code: null };
      }
      this.pending = [];
      const text = "loopsoar: " + message + "\n";
      this.onOutput(text);
      return { done: true, output: text, code: 2 };
    }
    this.pending = [];
    if (!ast) return { done: true, output: "", code: 0 };

    let captured = "";
    // 命令替换必须在解析后、展开前做：$(...) 里可能含空格与管道，
    // 先替换成一段（带引号的）结果，再交给词法层，才不会把结果拆成多个参数。
    let effective = source;
    try {
      effective = await expandCommandSubstitution(source, {
        run: async (inner) => {
          let output = "";
          await this.runSource(inner, (text) => {
            output += text;
          });
          return output;
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const text = "loopsoar: " + message + "\n";
      this.onOutput(text);
      return { done: true, output: text, code: 2 };
    }

    // 替换后的行可能已经不是原来那棵树，重新解析一次
    let finalAst;
    try {
      finalAst = effective === source ? ast : parse(effective);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const text = "loopsoar: " + message + "\n";
      this.onOutput(text);
      return { done: true, output: text, code: 2 };
    }
    if (!finalAst) return { done: true, output: "", code: 0 };

    // 记历史（连续重复不重复记）
    const trimmed = line.trim();
    if (trimmed.length > 0 && this.historyLines[this.historyLines.length - 1] !== trimmed) {
      this.historyLines.push(trimmed);
      while (this.historyLines.length > MAX_HISTORY) this.historyLines.shift();
      this.historyStore?.save(this.historyLines);
    }

    this.abortController = new AbortController();
    const code = await this.runSource(effective, (text) => {
      captured += text;
      this.onOutput(text);
    });
    this.abortController = null;
    return {
      done: true,
      output: captured,
      code,
      ...(this.exitRequested ? { exit: true } : {}),
    };
  }

  /** 执行一段源码并把输出交给 sink；返回退出码。命令替换也走这里（递归）。 */
  private async runSource(source: string, sink: (text: string) => void): Promise<number> {
    const ast = parse(source);
    if (!ast) return 0;
    const ctx = this.execContext(sink);
    try {
      const result = await runList(ast, ctx);
      this.exitCode = result.code;
      return result.code;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sink("loopsoar: " + message + "\n");
      this.exitCode = 1;
      return 1;
    }
  }

  private execContext(sink: (text: string) => void): ExecContext {
    const ctx: ExecContext = {
      cwd: this.cwdValue,
      env: this.envValue,
      rootDir: this.rootDir,
      history: this.historyLines,
      depth: 0,
      jobs: this.jobs,
      lastCode: this.exitCode,
      lastBgPid: this.lastBgPid,
      baseEnv: process.env as Record<string, string | undefined>,
      ...(this.abortController ? { signal: this.abortController.signal } : {}),
      setCwd: (next) => {
        this.cwdValue = next;
        this.envValue.PWD = next;
        ctx.cwd = next;
      },
      setEnv: (next) => {
        this.envValue = next;
        ctx.env = next;
      },
      requestExit: (code) => {
        this.exitRequested = true;
        this.exitCode = code;
      },
      // 命令替换由 prepass 在解析前处理；这里留一个安全兜底（同步返回空串）
      runSubshell: () => "",
      // bash/sh 内建要能真的跑脚本（curl … | bash 是安装脚本的标准形态）。
      runScript: (text: string) => this.runScriptText(text),
      out: sink,
      err: sink,
    };
    return ctx;
  }

  /** 中断当前命令（Ctrl-C）。 */
  interrupt(): void {
    this.abortController?.abort();
  }

  /** Tab 补全：命令名（内建 + PATH）与当前目录条目。 */
  complete(line: string, cursor: number): string[] {
    const head = line.slice(0, cursor);
    const lastSpace = head.lastIndexOf(" ");
    const word = head.slice(lastSpace + 1);
    const isCommandPosition = lastSpace < 0;
    if (isCommandPosition) {
      const candidates = new Set<string>(BUILTIN_NAMES);
      const pathValue = this.envValue.PATH ?? process.env.PATH ?? "";
      for (const dir of pathValue.split(path.delimiter)) {
        if (!dir) continue;
        try {
          for (const entry of fs.readdirSync(dir)) candidates.add(entry);
        } catch {
          // 目录不可读：跳过
        }
      }
      return [...candidates].filter((name) => name.startsWith(word)).sort().slice(0, 100);
    }
    // 路径补全：只在当前目录列，避免深递归
    const slash = word.lastIndexOf("/");
    const dirPart = slash >= 0 ? word.slice(0, slash + 1) : "";
    const prefix = slash >= 0 ? word.slice(slash + 1) : word;
    const base = path.resolve(this.cwdValue, dirPart || ".");
    try {
      return fs
        .readdirSync(base, { withFileTypes: true })
        .filter((entry) => entry.name.startsWith(prefix))
        .map((entry) => dirPart + entry.name + (entry.isDirectory() ? "/" : ""))
        .sort()
        .slice(0, 100);
    } catch {
      return [];
    }
  }

  /** 后台任务表（jobs 内建读它）。 */
  jobList(): JobRecord[] {
    return this.jobs.map((job) => ({ ...job }));
  }

  dispose(): void {
    this.abortController?.abort();
  }
}

/** 供宿主判断某个名字是不是内建（用于命令白名单）。 */
export function isBuiltin(name: string): boolean {
  return BUILTIN_MAP.has(name);
}

export { resolvePath };