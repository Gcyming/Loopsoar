/**
 * 执行器：把 AST 跑起来。
 *
 * 三条设计原则（都是被 Android 现实逼出来的）：
 *   1. **内建优先**：命令名命中内建表就不 spawn。Android 的 /system/bin 只有 toybox，
 *      而且不同厂商裁得不一样；全靠外部命令 = 用户敲什么都是 command not found。
 *   2. **外部命令不走 shell**：spawn(file, argv, {shell:false})。
 *      走 shell 意味着「参数里的 & | > 会被二次解释」，既是安全洞也是性能坑
 *      （每次都多一个 sh 进程）。
 *   3. **管道的每一段都在同一个进程内衔接**：上一段的 stdout 直接作为下一段的 stdin，
 *      不落临时文件。手机闪存写放大很贵，一个 grep 落三次盘毫无必要。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { BUILTIN_MAP, resolvePath, type Builtin, type BuiltinContext, type BuiltinResult } from "./builtins.js";
import { expandWords, type ExpandContext } from "./expand.js";
import type { List, Pipeline, SimpleCommand } from "./parser.js";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface JobRecord {
  id: number;
  command: string;
  startedAt: number;
  done: boolean;
  code: number | null;
}

export interface ExecContext {
  cwd: string;
  env: Record<string, string>;
  rootDir: string;
  history: string[];
  /** 供 cd / export 等内建改变会话状态。 */
  setCwd(next: string): void;
  setEnv(next: Record<string, string>): void;
  /** exit 内建：置位后执行器立刻停止后续命令。 */
  requestExit(code: number): void;
  /** 内部执行（命令替换 $(...) 用）：同步语义，返回 stdout。 */
  runSubshell(line: string): string;
  /**
   * 执行一段脚本并收集输出（bash/sh 内建用）。
   *
   * 与 runSubshell 的区别：这个**异步**，能跑多行、含管道与异步内建；
   * runSubshell 是同步兜底，只够应付 $(...) 那种简单替换。
   */
  runScript?: (text: string) => Promise<string>;
  /** 命令替换的递归深度，超过上限直接拒绝（防止 $(echo $(echo ...)) 炸栈）。 */
  depth: number;
  /** 后台任务表（& 用）。 */
  jobs: JobRecord[];
  /** 已退出命令的退出码（$?）。 */
  lastCode: number;
  /** 后台任务最后 pid（$!）。 */
  lastBgPid: number;
  /** 输出回调：把流式输出推给终端。 */
  out(text: string): void;
  err(text: string): void;
  signal?: AbortSignal;
  /** 外部命令的额外环境（PATH 等）。 */
  baseEnv: Record<string, string | undefined>;
  /** 一次性命令允许 spawn 的最大并发（管道段数）。 */
  maxPipeline?: number;
}

const MAX_SUBSHELL_DEPTH = 8;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;

/** PATH 解析：找可执行文件。Windows 认 PATHEXT，POSIX 认可执行位。 */
export function resolveCommand(name: string, env: Record<string, string | undefined>, cwd: string): string | null {
  if (name.includes("/") || name.includes("\\")) {
    const abs = path.resolve(cwd, name);
    try {
      fs.accessSync(abs, fs.constants.X_OK);
      return abs;
    } catch {
      return null;
    }
  }
  const pathValue = env.PATH ?? env.Path ?? "";
  const exts =
    process.platform === "win32"
      ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
      : [""];
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        const stat = fs.statSync(candidate);
        if (!stat.isFile()) continue;
        // Windows 上 Node 会自己处理 .cmd/.bat 的 shell 包装；POSIX 才需要 X_OK
        if (process.platform === "win32" || (stat.mode & 0o111) !== 0) return candidate;
      } catch {
        // 下一个目录
      }
    }
  }
  return null;
}

function expandContextOf(ctx: ExecContext, noGlob = false): ExpandContext {
  return {
    env: ctx.env,
    home: ctx.env.HOME ?? ctx.rootDir,
    cwd: ctx.cwd,
    ...(noGlob ? { noGlob } : {}),
    runSubshell: (line) => ctx.runSubshell(line),
    lastCode: ctx.lastCode,
  };
}

/** 收集重定向目标：返回覆盖后的 stdout/stderr/stdin 文件句柄。 */
interface RedirectTargets {
  stdoutFile?: string;
  stdoutAppend?: boolean;
  stderrFile?: string;
  stderrAppend?: boolean;
  stdinFile?: string;
}

/** 设备文件白名单：shell 脚本里写 2>/dev/null 是肌肉记忆，必须支持。 */
const DEVICE_SINKS = new Set(["/dev/null", "NUL", "nul"]);

function collectRedirects(command: SimpleCommand, ctx: ExecContext): RedirectTargets {
  const targets: RedirectTargets = {};
  for (const redirect of command.redirects) {
    const expanded = expandWords([redirect.target], expandContextOf(ctx, true));
    const file = expanded[0];
    if (!file) continue;
    // /dev/null 是「丢弃」语义，不是文件写入：不该被工作区根限制拦下。
    if (DEVICE_SINKS.has(file)) {
      if (redirect.op === "<") targets.stdinFile = file;
      else {
        targets.stdoutFile = file;
        targets.stdoutAppend = true;
        if (redirect.op === "&>" || redirect.op === "2>" || redirect.op === "2>>") {
          targets.stderrFile = file;
          targets.stderrAppend = true;
        }
      }
      continue;
    }
    const resolved = resolvePath(ctx.cwd, ctx.rootDir, file);
    if (!resolved.ok) throw new Error(resolved.reason);
    switch (redirect.op) {
      case ">":
        targets.stdoutFile = resolved.abs;
        targets.stdoutAppend = false;
        break;
      case ">>":
        targets.stdoutFile = resolved.abs;
        targets.stdoutAppend = true;
        break;
      case "2>":
        targets.stderrFile = resolved.abs;
        targets.stderrAppend = false;
        break;
      case "2>>":
        targets.stderrFile = resolved.abs;
        targets.stderrAppend = true;
        break;
      case "&>":
        targets.stdoutFile = resolved.abs;
        targets.stdoutAppend = false;
        targets.stderrFile = resolved.abs;
        targets.stderrAppend = false;
        break;
      case "<":
        targets.stdinFile = resolved.abs;
        break;
    }
  }
  return targets;
}

function writeFile(target: string, data: string, append: boolean): void {
  // /dev/null（与 Windows 的 NUL）：写进去等于丢弃，不必真的碰文件系统
  if (DEVICE_SINKS.has(target)) return;
  if (append) fs.appendFileSync(target, data, "utf8");
  else fs.writeFileSync(target, data, "utf8");
}

/** 跑单条简单命令，返回它产生的 stdout/stderr 与退出码。 */
async function runSimpleCommand(command: SimpleCommand, ctx: ExecContext, stdin: string): Promise<ExecResult> {
  const argv = expandWords(command.words, expandContextOf(ctx));
  if (argv.length === 0) return { code: 0, stdout: "", stderr: "" };
  const targets = collectRedirects(command, ctx);
  const inputText = targets.stdinFile ? safeRead(targets.stdinFile) : stdin;
  const name = argv[0]!;
  const args = argv.slice(1);

  let result: ExecResult;
  const builtin = BUILTIN_MAP.get(name);
  if (builtin) {
    result = await runBuiltin(builtin, name, args, ctx, inputText);
    // 内建的报错常常没有结尾换行，直接拼到终端会与提示符粘在一起。
    if (result.stderr.length > 0 && !result.stderr.endsWith(String.fromCharCode(10))) {
      result.stderr += String.fromCharCode(10);
    }
  } else {
    result = await runExternal(name, args, ctx, inputText);
  }

  // 重定向在命令之后统一落盘：内建与外部命令走同一条路径，语义才一致
  if (targets.stdoutFile && result.stdout.length > 0) writeFile(targets.stdoutFile, result.stdout, targets.stdoutAppend === true);
  if (targets.stderrFile && result.stderr.length > 0) writeFile(targets.stderrFile, result.stderr, targets.stderrAppend === true);
  return {
    code: result.code,
    stdout: targets.stdoutFile ? "" : result.stdout,
    stderr: targets.stderrFile ? "" : result.stderr,
  };
}

function safeRead(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

async function runBuiltin(
  builtin: Builtin,
  name: string,
  args: string[],
  ctx: ExecContext,
  stdin: string,
): Promise<BuiltinResult> {
  let out = "";
  let err = "";
  const builtinContext: BuiltinContext = {
    cwd: ctx.cwd,
    env: ctx.env,
    rootDir: ctx.rootDir,
    stdin,
    out: (text) => {
      out += text;
    },
    err: (text) => {
      err += text;
    },
    history: ctx.history,
    setCwd: (next) => {
      ctx.setCwd(next);
    },
    exit: (code) => {
      ctx.requestExit(code);
    },
    // 给 bash/sh 内建用：优先走真正能跑多行的异步入口，没有才退回同步兜底。
    ...(ctx.runScript ? { runScript: ctx.runScript } : { runScript: async (text: string) => ctx.runSubshell(text) }),
  };
  try {
    // 内建的签名是 run(ctx, args)：ctx 在前，因为它要能改会话状态（cd/export/exit）
    const result = await builtin.run(builtinContext, args);
    return {
      code: result.code,
      stdout: result.stdout.length > 0 ? result.stdout : out,
      stderr: result.stderr.length > 0 ? result.stderr : err,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { code: 1, stdout: out, stderr: name + ": " + message + "\n" };
  }
}

async function runExternal(name: string, args: string[], ctx: ExecContext, stdin: string): Promise<ExecResult> {
  const resolved = resolveCommand(name, { ...ctx.baseEnv, PATH: ctx.env.PATH ?? ctx.baseEnv.PATH }, ctx.cwd);
  if (!resolved) {
    return { code: 127, stdout: "", stderr: name + ": command not found\n" };
  }
  return new Promise((resolve) => {
    // 数组累积 + 末尾 join：字符串 += 在"大量小块"下会退化成 O(n²)，
    // 一条几 MB 的构建命令能吃掉几百毫秒（与 execEngine 用同一策略）。
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let child;
    try {
      child = spawn(resolved, args, {
        cwd: ctx.cwd,
        env: { ...ctx.baseEnv, ...ctx.env } as NodeJS.ProcessEnv,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        // shell:false 是刻意的：参数原样传给目标程序，不会被二次解释
        shell: false,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      resolve({ code: 126, stdout: "", stderr: name + ": " + message + "\n" });
      return;
    }
    const onAbort = (): void => {
      try {
        if (process.platform === "win32" && typeof child.pid === "number") {
          spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
        } else {
          child.kill("SIGKILL");
        }
      } catch {
        // 已退出
      }
    };
    ctx.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      // 超出上限就**停止累积**但仍转发给前端：用户还要看得到输出，只是不再进结果。
      if (stdoutBytes < MAX_CAPTURE_BYTES) {
        stdoutChunks.push(text);
        stdoutBytes += chunk.length;
      }
      ctx.out(text);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      if (stderrBytes < MAX_CAPTURE_BYTES) {
        stderrChunks.push(text);
        stderrBytes += chunk.length;
      }
      ctx.err(text);
    });
    child.on("error", (error) => {
      ctx.signal?.removeEventListener("abort", onAbort);
      resolve({
        code: 126,
        stdout: stdoutChunks.join(""),
        stderr: stderrChunks.join("") + name + ": " + error.message + "\n",
      });
    });
    child.on("close", (code, signal) => {
      ctx.signal?.removeEventListener("abort", onAbort);
      const exitCode = typeof code === "number" ? code : signal ? 128 + (signalNumber(signal) ?? 0) : 0;
      resolve({ code: exitCode, stdout: stdoutChunks.join(""), stderr: stderrChunks.join("") });
    });
    if (stdin.length > 0) {
      child.stdin?.write(stdin);
    }
    child.stdin?.end();
  });
}

function signalNumber(signal: NodeJS.Signals): number | undefined {
  const table: Record<string, number> = { SIGINT: 2, SIGTERM: 15, SIGKILL: 9, SIGHUP: 1, SIGQUIT: 3 };
  return table[signal];
}

/** 跑一条管道：逐段衔接，最后一段的输出就是整条管道的输出。 */
async function runPipeline(pipeline: Pipeline, ctx: ExecContext): Promise<ExecResult> {
  if (pipeline.background) {
    // 后台：不等待结果，立刻返回。命令仍在同一进程里跑（Node 里没有真正的 shell job control），
    // jobs 表只是给用户一个「我确实起了它」的凭据与退出码回执。
    const job: JobRecord = {
      id: ctx.jobs.length + 1,
      command: pipeline.commands.map((command) => command.words.map((word) => word.raw).join(" ")).join(" | "),
      startedAt: Date.now(),
      done: false,
      code: null,
    };
    ctx.jobs.push(job);
    void (async () => {
      let stdin = "";
      for (const command of pipeline.commands) {
        const result = await runSimpleCommand(command, ctx, stdin);
        stdin = result.stdout;
        job.code = result.code;
      }
      job.done = true;
    })();
    return { code: 0, stdout: "", stderr: "" };
  }

  let stdin = "";
  let last: ExecResult = { code: 0, stdout: "", stderr: "" };
  for (const command of pipeline.commands) {
    last = await runSimpleCommand(command, { ...ctx, signal: ctx.signal }, stdin);
    stdin = last.stdout;
    if (ctx.signal?.aborted) break;
  }
  // 管道末端（没有重定向）的 stdout 必须回到终端：
  // 前面每段的 stdout 都被下一段吃掉了，最后一段没人接，不打印就等于「命令没输出」。
  if (last.stdout.length > 0) ctx.out(last.stdout);
  return last;
}

/** 跑一整个命令列表（含 && || ;）。 */
export async function runList(list: List, ctx: ExecContext): Promise<ExecResult> {
  let last: ExecResult = { code: 0, stdout: "", stderr: "" };
  for (const andOr of list.items) {
    if (ctx.signal?.aborted) return { code: 130, stdout: "", stderr: "" };
    last = await runPipeline(andOr.first, ctx);
    ctx.lastCode = last.code;
    if (last.stderr.length > 0) ctx.err(last.stderr);
    for (const next of andOr.rest) {
      const shouldRun = next.op === "&&" ? last.code === 0 : last.code !== 0;
      if (!shouldRun) continue;
      last = await runPipeline(next.pipeline, ctx);
      ctx.lastCode = last.code;
      if (last.stderr.length > 0) ctx.err(last.stderr);
    }
    if (ctx.signal?.aborted) break;
  }
  return last;
}

/** 命令替换 $(...) 的同步执行入口（executor 内部递归调用）。 */
export async function runCaptured(line: string, ctx: ExecContext, parseFn: (line: string) => List | null): Promise<string> {
  if (ctx.depth >= MAX_SUBSHELL_DEPTH) {
    throw new Error("命令替换嵌套过深（上限 " + MAX_SUBSHELL_DEPTH + " 层）");
  }
  const ast = parseFn(line);
  if (!ast) return "";
  let captured = "";
  const inner: ExecContext = {
    ...ctx,
    depth: ctx.depth + 1,
    // 子 shell 的输出不回显到终端，只捕获；cwd/env 的修改也不回传（与 POSIX 一致）
    out: (text) => {
      captured += text;
    },
    err: () => {
      // 子 shell 的 stderr 丢弃：否则 $(command -v x) 失败时会把噪声泼到终端
    },
    setCwd: () => {},
    setEnv: () => {},
    requestExit: () => {},
  };
  await runList(ast, inner);
  // 去掉尾部换行（POSIX 规定）
  return captured.replace(/\n+$/, "");
}
