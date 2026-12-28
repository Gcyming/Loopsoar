/**
 * lsh 的执行器（v2）。
 *
 * 与 v1 的关键差别：**管道是真管道**。
 * v1 把每一段的输出整段收完再喂下一段，于是 `tail -f`、`yes | head`、`npm i | tee log`
 * 这类要么永远不输出、要么把内存吃光。v2 对「全是外部命令」的管道用真实 stream 串联，
 * 只在链上出现内建命令时才退回收完再喂（内建是有限输出，语义不受影响）。
 *
 * 另外补齐：
 *   · 后台作业 `cmd &` + `jobs` / `wait` / `kill`；
 *   · 子 shell `( ... )` 与命令组 `{ ...; }`（前者隔离变量，后者不隔离）；
 *   · 命令替换 `$( ... )`（复制状态执行、取 stdout、去掉末尾换行）；
 *   · 退出码传播与 `set -e`。
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PassThrough, Readable, type Writable } from "node:stream";
import { BUILTINS, findOnPathAll } from "./builtins.js";
import { runCompoundRedirect } from "./compoundRedirects.js";
import { evalArithmetic, expandHeredoc, expandWordArgs, applyAssignment, parseAssignment, matchGlob, shellOption, setScalarValue, LshRuntimeError, type ExpandContext } from "./expand.js";
import type { AndOr, CaseCommand, Command, CondExpr, List, Pipeline, SimpleCommand } from "./parse.js";
import { wordText } from "./parse.js";
import { LshSyntaxError, type Redirect, type Word } from "./lexer.js";
import { childEnvironment, copyState, type ShellState, type StdinCursor } from "./shellState.js";

export { createState } from "./shellState.js";
export type { ShellState, StdinCursor } from "./shellState.js";

/** 单条命令的输出上限（内存兜底；超出只标记，不中断）。 */
const MAX_CAPTURE = 4 * 1024 * 1024;
/** 外部命令默认超时。 */
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

export interface Job {
  id: number;
  pid: number | undefined;
  command: string;
  child: ChildProcess | null;
  done: boolean;
  code: number;
}

export interface ExecIo {
  stdout: Writable;
  stderr: Writable;
  /** 交互输入（`read` 用）；默认空。 */
  stdin?: Readable;
  /**
   * 循环内共享的 stdin 游标。
   *
   * 为什么需要：`printf ... | while read l; do ...; done` 里 `read` 要**逐次**消费同一份
   * stdin，而每条命令都是独立的 `inStream`——不共享游标的话第二轮就读不到内容，
   * 表现为循环体一次都不执行（探针 while-read / read-heredoc 就是这个症状）。
   * 由 while / until / for 在进入循环前一次性读入并建游标，循环体内的 `read` 按行推进。
   */
  stdinCursor?: StdinCursor;
  /** 会话级输出回调（终端 UI 用）。 */
  onOutput?: (text: string) => void;
  /** 作业表（后台命令登记到这里）。 */
  jobs: Job[];
  /** 中止信号。 */
  signal: { aborted: boolean };
  /** 当前 cwd 提示：`< file` 的相对路径要靠它解析（循环建游标时还没进 runSimple）。 */
  cwdHint?: string;
  /** 深度（命令替换/子 shell 嵌套上限，防递归爆炸）。 */
  depth: number;
}

export type Exit = number;

/**
 * `break` / `continue` 的控制信号。
 *
 * 为什么用异常而不是返回值：这两个内建要**跳过当前迭代（甚至多层循环）的剩余语句**，
 * 而返回值只能传给直接调用者，穿透不了 `if` / `&&` / 命令组这些中间层。
 * 实测 `break` 原本压根没实现（探针 break-n 是靠"报错后继续跑"骗过了比对），
 * `continue` 则直接报「命令未找到」。
 */
class LoopSignal {
  constructor(
    readonly kind: "break" | "continue",
    readonly levels: number,
  ) {}
}

/**
 * `return N` 的控制信号（与 LoopSignal 同一套思路）。
 *
 * 为什么必须是异常：`return` 要跳过函数体剩余语句直接回到调用点，
 * 而它常常嵌在 `if` / `&&` / 循环里，返回值穿透不了这些中间层。
 * 没有它时 `f() { return 5; }` 会一路往下跑，递归函数直接无限循环到超时。
 */
class ReturnSignal {
  constructor(readonly code: number) {}
}

/**
 * 把循环体里抛出的 LoopSignal 按层次消费掉。
 *
 * 返回 "break" / "continue" = 本层要执行的动作（多层时把层数减一继续往外抛）；
 * 不是 LoopSignal 的错误原样抛出，绝不吞掉真实失败。
 */
function consumeLoopSignal(error: unknown): "break" | "continue" {
  if (!(error instanceof LoopSignal)) throw error;
  if (error.levels > 1) throw new LoopSignal(error.kind, error.levels - 1);
  return error.kind;
}

function expandContextFor(state: ShellState, extra?: Partial<ExpandContext>): ExpandContext {
  const bgPid = Number(state.env.LSH_LAST_BG_PID ?? "");
  return {
    cwd: state.cwd,
    env: state.env,
    lastCode: state.lastCode,
    pid: process.pid,
    positional: state.positional,
    // `$!`：最近一个后台作业的 pid/jobId。后台作业在进程内跑，拿不到真 pid 时用 jobId
    // （只要是稳定的数字，脚本里的 `kill $!` / 等号比较就不会拿到空串）。
    ...(Number.isFinite(bgPid) && bgPid > 0 ? { lastBgPid: bgPid } : {}),
    ...extra,
  };
}

/** 文件测试（`[[ -f x ]]` 与 test 内建共用同一份语义）。 */
function fileTest(op: string, target: string, state: ShellState): boolean {
  const resolved = path.isAbsolute(target) ? target : path.resolve(state.cwd, target);
  try {
    switch (op) {
      case "-e":
        return fs.existsSync(resolved);
      case "-f":
        return fs.statSync(resolved).isFile();
      case "-d":
        return fs.statSync(resolved).isDirectory();
      case "-s":
        return fs.statSync(resolved).size > 0;
      case "-L":
        return fs.lstatSync(resolved).isSymbolicLink();
      case "-p":
        return fs.statSync(resolved).isFIFO();
      case "-S":
        return fs.statSync(resolved).isSocket();
      case "-b":
        return fs.statSync(resolved).isBlockDevice();
      case "-c":
        return fs.statSync(resolved).isCharacterDevice();
      case "-r":
      case "-w":
        return fs.existsSync(resolved);
      case "-x":
        return findOnPathAll(target, state).length > 0 || fs.existsSync(resolved);
      default:
        return false;
    }
  } catch {
    return false;
  }
}

/**
 * 给循环建共享 stdin 游标：`while read l; do ...; done <<EOF` / `... | while read l`。
 *
 * 输入来源优先级（与 bash 一致）：复合命令自身的 heredoc / here-string / `< file` > 上游管道。
 * 已经是游标（嵌套循环）时原样透传，不会再读一次流——流只能被消费一次。
 */
async function withStdinCursor(
  command: { redirects?: { op: string; target: { segments: { text: string; quote: string }[] }; heredoc?: { body: string; quoted: boolean } }[] },
  io: ExecIo,
  inStream: Readable | null,
  expandCtx?: ExpandContext,
): Promise<ExecIo> {
  if (io.stdinCursor) return io;
  const cursorOf = (text: string): ExecIo => ({ ...io, stdinCursor: { text, pos: 0 } });
  const redirects = command.redirects ?? [];
  for (const redirect of redirects) {
    if (redirect.op === "<<") {
      const body = redirect.heredoc?.body ?? "";
      return cursorOf(body);
    }
    if (redirect.op === "<<<") {
      const text = redirect.target.segments.map((segment) => segment.text).join("");
      return cursorOf(text);
    }
    /**
     * `< file`：`while read l; do ...; done < data.txt` 的输入来自文件。
     * 旧实现只给外部命令接文件，循环体里的 `read` 拿不到任何内容（探针 redir-input-builtin 失败）。
     */
    if (redirect.op === "<") {
      const raw = expandCtx
        ? ((await expandWordArgs(redirect.target as Word, expandCtx))[0] ?? "")
        : redirect.target.segments.map((segment) => segment.text).join("");
      const file = path.isAbsolute(raw) ? raw : path.resolve(io.cwdHint ?? process.cwd(), raw);
      try {
        const text = fs.readFileSync(file, "utf8");
        return cursorOf(text);
      } catch {
        // 读不到就退化成空输入：让 read 立刻失败、循环不执行（与 bash 的报错+空输入一致）
        return cursorOf("");
      }
    }
  }
  if (!inStream) return io;
  const text = await readAll(inStream);
  return cursorOf(text);
}

/** 把字符串写进可写流；流可能已被下游关闭（EPIPE），这里吞掉。 */
function writeTo(stream: Writable, text: string): void {
  if (!text) return;
  try {
    stream.write(text);
  } catch {
    // 下游已关闭：与 bash 的 SIGPIPE 等价，安静结束
  }
}

/** 收集可写流里的全部内容（用于内建段的缓冲管道）。 */
function collector(): { stream: PassThrough; text: () => string } {
  const stream = new PassThrough();
  let buffer = "";
  stream.on("data", (chunk: Buffer | string) => {
    const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const room = MAX_CAPTURE - buffer.length;
    if (room > 0) buffer += text.slice(0, room);
  });
  return { stream, text: () => buffer };
}

/** 解析重定向目标路径。 */
async function redirectTarget(redirect: Redirect, state: ShellState, io: ExecIo): Promise<string> {
  const args = await expandWordArgs(redirect.target, expandContextFor(state, { runSubstitution: (script) => runSubstitution(script, state, io) }));
  return path.isAbsolute(args[0]) ? args[0] : path.resolve(state.cwd, args[0]);
}

/** 命令替换：复制一份状态执行，返回 stdout（去尾部换行）。 */
export async function runSubstitution(script: string, state: ShellState, io: ExecIo): Promise<string> {
  if (io.depth > 8) return "";
  const sub = collector();
  const subState = copyState(state);
  const subIo: ExecIo = { ...io, stdout: sub.stream, stderr: io.stderr, depth: io.depth + 1 };
  await runScript(script, subState, subIo, false);
  state.lastCode = subState.lastCode;
  return sub.text().replace(/\n+$/, "");
}

/** 是不是内建命令（含函数与别名展开后的结果）。 */
function isBuiltin(name: string, state: ShellState): boolean {
  // eval / source / . 没有内置实现（要执行源码），但必须按内建处理，否则会去 PATH 找
  if (name === "eval" || name === "source" || name === ".") return true;
  return Boolean(BUILTINS[name]) || state.functions.has(name);
}

function timeoutOf(state: ShellState): number {
  const raw = state.env.LSH_TIMEOUT_MS;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_TIMEOUT_MS;
}

/** 启动一个外部进程（.cmd/.bat 经 cmd.exe；PATH 多候选按顺序重试）。 */
async function spawnExternal(
  argv: string[],
  state: ShellState,
  io: ExecIo,
  redirects: { stdin?: string; stdoutFile?: string; stdoutAppend?: boolean; stderrFile?: string; stderrAppend?: boolean; pipeOut?: boolean },
): Promise<{ child: ChildProcess | null; code: number }> {
  const [name, ...args] = argv;
  const candidates = findOnPathAll(name, { env: state.env, cwd: state.cwd });
  if (candidates.length === 0) {
    writeTo(io.stderr, "lsh: " + name + ": 命令未找到\n");
    return { child: null, code: 127 };
  }
  for (const candidate of candidates) {
    const isScript = process.platform === "win32" && /\.(cmd|bat)$/i.test(candidate);
    const comspec = process.env.ComSpec || "cmd.exe";
    const command = isScript ? comspec : candidate;
    const finalArgs = isScript ? ["/d", "/s", "/c", candidate, ...args] : args;
    let child: ChildProcess;
    try {
      child = spawn(command, finalArgs, {
        cwd: state.cwd,
        env: childEnvironment(state.env),
        windowsHide: true,
        stdio: [
          redirects.stdin !== undefined ? "pipe" : "pipe",
          redirects.pipeOut ? "pipe" : redirects.stdoutFile ? "pipe" : "pipe",
          redirects.stderrFile ? "pipe" : "pipe",
        ],
      });
    } catch {
      continue; // 换下一个候选
    }
    if (!child.pid) {
      // 同步失败（EINVAL 等）：试下一个
      child.removeAllListeners();
      continue;
    }
    return { child, code: 0 };
  }
  writeTo(io.stderr, "lsh: " + name + ": 无法启动（PATH 里有同名文件但都不是可执行程序）\n");
  return { child: null, code: 126 };
}

/** 执行一条外部命令，把输出接到指定流。 */
async function runExternalCommand(
  argv: string[],
  state: ShellState,
  io: ExecIo,
  redirects: { stdinFile?: string; stdoutFile?: string; stdoutAppend?: boolean; stderrFile?: string; stderrAppend?: boolean },
  outStream: Writable,
  inStream: Readable | null,
  /** 2>&1：stderr 并进 outStream。 */
  mergeStderr = false,
): Promise<number> {
  const [name, ...args] = argv;
  const candidates = findOnPathAll(name, { env: state.env, cwd: state.cwd });
  if (candidates.length === 0) {
    writeTo(io.stderr, "lsh: " + name + ": 命令未找到（lsh 只内建常用命令；其余需要装在 PATH 里）\n");
    return 127;
  }
  const timeout = timeoutOf(state);
  for (const candidate of candidates) {
    const isScript = process.platform === "win32" && /\.(cmd|bat)$/i.test(candidate);
    const comspec = process.env.ComSpec || "cmd.exe";
    const spawnCommand = isScript ? comspec : candidate;
    const spawnArgs = isScript ? ["/d", "/s", "/c", candidate, ...args] : args;
    // 重定向到文件时由这里显式打开流：原来只把 stdio 设成 pipe 却从不写文件，
    // 于是 `cmd > out.txt` 对**外部命令**完全无效（输出仍回终端）。
    // 注意 fs.openSync 返回的是 number（fd），spawn 的 stdio 接受它，类型上需要绕过。
    const openTarget = (file: string | undefined, append: boolean | undefined): "pipe" | number => {
      if (!file) return "pipe";
      try {
        return fs.openSync(file, append ? "a" : "w");
      } catch {
        return "pipe";
      }
    };
    const stdoutTarget = openTarget(redirects.stdoutFile, redirects.stdoutAppend);
    const sharedTarget =
      mergeStderr && redirects.stdoutFile
        ? stdoutTarget
        : redirects.stderrFile && redirects.stderrFile === redirects.stdoutFile
          ? stdoutTarget
          : openTarget(redirects.stderrFile, redirects.stderrAppend);
    const stderrTarget = sharedTarget;
    const code = await new Promise<number | null>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(spawnCommand, spawnArgs, {
          cwd: state.cwd,
          env: childEnvironment(state.env),
          windowsHide: true,
          stdio: ["pipe", stdoutTarget as "pipe", stderrTarget as "pipe"],
        });
      } catch {
        resolve(null);
        return;
      }
      let settled = false;
      const done = (value: number | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(watch);
        resolve(value);
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // 已退出
        }
        writeTo(io.stderr, "\n[已超时终止：" + Math.round(timeout / 1000) + "s]\n");
        done(124);
      }, timeout);
      const watch = setInterval(() => {
        if (!io.signal.aborted) return;
        try {
          child.kill();
        } catch {
          // 已退出
        }
        done(130);
      }, 100);
      // stdout 被重定向到文件时 child.stdout 是 null，pipe 调用自然跳过
      child.stdout?.pipe(outStream, { end: false });
      child.stderr?.on("data", (chunk: Buffer) => {
        if (mergeStderr) {
          writeTo(outStream, chunk.toString("utf8"));
          return;
        }
        writeTo(io.stderr, chunk.toString("utf8"));
      });
      child.on("error", () => done(null));
      child.on("close", (exitCode) => done(exitCode ?? 0));
      if (inStream) inStream.pipe(child.stdin as Writable);
      else if (redirects.stdinFile !== undefined) {
        try {
          fs.createReadStream(redirects.stdinFile).pipe(child.stdin as Writable);
        } catch {
          child.stdin?.end();
        }
      } else child.stdin?.end();
    });
    // 文件描述符是这里打开的，也只能由这里关（否则每次重定向泄漏一个句柄）
    if (typeof stdoutTarget === "number") fs.closeSync(stdoutTarget);
    if (typeof stderrTarget === "number" && stderrTarget !== stdoutTarget) fs.closeSync(stderrTarget);
    if (code === null) continue; // 启动失败，换候选
    return code;
  }
  writeTo(io.stderr, "lsh: " + name + ": 无法启动\n");
  return 126;
}

/** 把输入流收成字符串（内建命令与需要字符串的场景用）。 */
function readAll(stream: Readable | null): Promise<string> {
  if (!stream) return Promise.resolve("");
  return new Promise((resolve) => {
    let text = "";
    stream.on("data", (chunk: Buffer | string) => {
      if (text.length < MAX_CAPTURE) text += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    });
    stream.on("end", () => resolve(text));
    stream.on("error", () => resolve(text));
    stream.resume();
  });
}

/** 执行一条简单命令。 */
async function runSimple(
  command: SimpleCommand,
  state: ShellState,
  io: ExecIo,
  inStream: Readable | null,
  outStream: Writable,
): Promise<number> {
  const expandCtx = expandContextFor(state, {
    runSubstitution: (script) => runSubstitution(script, state, io),
  });
  /**
   * 赋值前缀（`x=...`）的 RHS 不分词（bash 语义）。
   *
   * 普通参数才做 IFS 分词；`x=$(echo a b)` 若也分词，就会变成两条参数、`b` 被当命令执行
   * —— 这是实测过的回归。所以这里对「形如 NAME= 开头的词」单独走 expandWordAssignment。
   */
  const argv: string[] = [];
  const expansionPrefixSaved = new Map<string, string | undefined>();
  /**
   * 只有**命令名之前**的词才是赋值前缀。
   *
   * `let a=2+3` / `local v=1` 里的 `a=2+3` 是参数，不是赋值：一旦按赋值处理，
   * let 收到空参数、local 也压不进恢复栈（函数返回后变量还在，实测 [1] 而不是 []）。
   * 数组字面量 `a=(x y z)` 在词法上是多个词，所以按「整组词」交给 parseAssignment；
   * 它只在第一个词形如 NAME= / NAME+= / NAME[sub]= 时才认领。
   */
  let seenCommand = false;
  for (let wordIndex = 0; wordIndex < command.words.length; wordIndex += 1) {
    const word = command.words[wordIndex]!;
    if (!seenCommand) {
      const parsed = await parseAssignment(command.words.slice(wordIndex), expandCtx);
      if (parsed) {
        const { assignment } = parsed;
        // 纯标量赋值仍走 argv 的「前缀赋值」通道：它必须只对这一条命令生效
        if (assignment.subscript === undefined && !assignment.append && !assignment.arrayLiteral && assignment.values.length <= 1) {
          const value = assignment.values[0] ?? "";
          argv.push(assignment.name + "=" + value);
          if (!expansionPrefixSaved.has(assignment.name)) {
            expansionPrefixSaved.set(assignment.name, state.env[assignment.name]);
          }
          state.env[assignment.name] = value;
        } else {
          // 数组 / 元素 / 追加：只能直接写进 shell 变量（argv 表达不了 a[3]=q 这种形状）
          applyAssignment(state.env, assignment);
        }
        wordIndex += parsed.consumed - 1;
        continue;
      }
      seenCommand = true;
    }
    argv.push(...(await expandWordArgs(word, expandCtx)));
  }
  for (const [name, previous] of expansionPrefixSaved) {
    if (previous === undefined) delete state.env[name];
    else state.env[name] = previous;
  }
  if (argv.length === 0 && command.redirects.length === 0) return 0;

  // 前缀赋值：NODE_ENV=production pnpm build
  const commandState = copyState(state);
  const assignedNames: string[] = [];
  let head = 0;
  let prefixError = "";
  while (head < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[head])) {
    const eq = argv[head].indexOf("=");
    const key = argv[head]!.slice(0, eq);
    assignedNames.push(key);
    try {
      setScalarValue(commandState.env, key, argv[head]!.slice(eq + 1));
    } catch (error) {
      prefixError = (error as Error).message;
    }
    head += 1;
  }
  if (head >= argv.length) {
    if (prefixError) throw new LshRuntimeError(prefixError, 1);
    for (const key of assignedNames) state.env[key] = commandState.env[key]!;
    return 0;
  }
  if (prefixError) writeTo(io.stderr, "lsh: " + prefixError + "\n");
  for (const key of assignedNames) {
    if (commandState.env[key] !== undefined) commandState.env["LSH_EXPORT:" + key] = "1";
  }
  const [name, ...args] = argv.slice(head);

  /**
   * `command` / `builtin` 前缀：跳过函数与别名，强迫执行「真正的那一个」。
   * 排查「为什么我的 ls 行为和书上不一样」时这是唯一手段（别名/函数可能覆盖了内置）。
   */
  let commandBypass = false;
  let pendingName = name;
  let pendingArgs = args;
  while (pendingName === "command" || pendingName === "builtin") {
    // `command -v` / `command -V` 是**查询**，不是「跳过前缀执行下一个命令」：
    // 继续剥会把 -v 当命令名，报「-v: 命令未找到」。
    if (pendingName === "command" && (pendingArgs[0] === "-v" || pendingArgs[0] === "-V")) break;
    commandBypass = true;
    const [next, ...rest] = pendingArgs;
    if (!next) return 0;
    pendingName = next;
    pendingArgs = rest;
  }

  // 别名展开（`command` / `builtin` 前缀时跳过）
  let finalName = pendingName;
  let finalArgs = pendingArgs;
  const alias = commandBypass ? undefined : state.aliases.get(pendingName);
  if (alias) {
    const parts = alias.split(/\s+/).filter(Boolean);
    finalName = parts[0];
    finalArgs = [...parts.slice(1), ...pendingArgs];
  }
  if (state.xtrace) {
    writeTo(io.stderr, "+ " + [finalName, ...finalArgs].join(" ") + "\n");
  }

  // break / continue：**不是普通内建**，要穿透 if / && / 命令组跳到循环层。
  // 放在这里（名字定稿之后、重定向之前）：`break 2` 的参数是层数，不该被当文件目标。
  if (finalName === "break" || finalName === "continue") {
    const raw = finalArgs[0] ?? "1";
    const parsed = Number.parseInt(raw, 10);
    const levels = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
    throw new LoopSignal(finalName, levels);
  }
  // return N：跳出函数体（同样要穿透 if / 循环）
  if (finalName === "return") {
    const raw = finalArgs[0];
    const parsed = raw === undefined ? state.lastCode : Number.parseInt(raw, 10);
    throw new ReturnSignal(Number.isFinite(parsed) ? parsed : 0);
  }

  // 重定向
  let stdinFile: string | undefined;
  let stdoutFile: string | undefined;
  let stderrFile: string | undefined;
  let stdoutAppend = false;
  let stderrAppend = false;
  let heredocBody: string | undefined;
  let hereString: string | undefined;
  // 2>&1：stderr 也并进 stdout（管道与重定向都要能接到）；`>&1` 是 1>&1，等价于不动
  let mergeStderr = command.redirects.some((redirect) => redirect.op === "2>&1");
  // 1>&2 / >&2：stdout 并进 stderr（`echo err >&2` 是最常见的用法）
  let mergeStdout = command.redirects.some((redirect) => redirect.op === "1>&2" || redirect.op === ">&2");
  /** `2>&-` / `1>&-`：丢弃对应输出。 */
  let discardStdout = false;
  let discardStderr = false;
  /** fd 3 以上：本次命令要写进哪个文件。 */
  let extraOut: string | undefined;
  let extraOutAppend = false;
  let extraErr: string | undefined;
  for (const redirect of command.redirects) {
    if (redirect.op === "2>&1" || redirect.op === ">&1") continue;
    if (redirect.op === "1>&2" || redirect.op === ">&2") continue;
    // 通用 fd 复制/关闭（`3>&1`、`2>&-`）
    if (redirect.op === "fd>&" || redirect.op === "fd>&-") {
      const srcFd = redirect.fd ?? 1;
      const dstFd = redirect.dup;
      if (redirect.op === "fd>&-") {
        if (srcFd === 1) discardStdout = true;
        else if (srcFd === 2) discardStderr = true;
        else state.fds.delete(srcFd);
      } else if (dstFd === 1 && srcFd === 2) {
        mergeStderr = true;
      } else if (dstFd === 2 && srcFd === 1) {
        mergeStdout = true;
      } else if (dstFd !== undefined && dstFd >= 3) {
        const target = state.fds.get(dstFd);
        if (target) {
          if (srcFd === 2) {
            extraErr = target.path;
          } else {
            extraOut = target.path;
            extraOutAppend = target.append;
          }
        }
      }
      continue;
    }
    if (redirect.op === "fd>" || redirect.op === "fd>>" || redirect.op === "fd<") {
      const fd = redirect.fd ?? 3;
      const target = await redirectTarget(redirect, state, io);
      if (redirect.op === "fd<") continue;
      const append = redirect.op === "fd>>";
      // fd 3 以上：登记到会话 fd 表（`exec 3>log` 之后 `>&3` 才能写对地方）
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (!append) fs.writeFileSync(target, "");
      } catch {
        writeTo(io.stderr, "lsh: 无法写入 " + target + "\n");
      }
      state.fds.set(fd, { path: target, append });
      continue;
    }
    if (redirect.op === "<<") {
      const heredoc = redirect.heredoc;
      const body = heredoc?.body ?? "";
      // 未加引号的结束标记（<<EOF）在 bash 里**会**展开变量与命令替换；<<'EOF' 才原样
      heredocBody = heredoc && !heredoc.quoted ? await expandHeredoc(body, expandCtx) : body;
      continue;
    }
    if (redirect.op === "<<<") {
      hereString = (await expandWordArgs(redirect.target, expandCtx))[0] ?? "";
      continue;
    }
    const target = await redirectTarget(redirect, state, io);
    if (redirect.op === "<") stdinFile = target;
    else if (redirect.op === "2>" || redirect.op === "2>>") {
      stderrFile = target;
      stderrAppend = redirect.op === "2>>";
    } else if (redirect.op === "&>" || redirect.op === "&>>") {
      stdoutFile = target;
      stderrFile = target;
      stdoutAppend = redirect.op === "&>>";
      stderrAppend = stdoutAppend;
    } else {
      stdoutFile = target;
      stdoutAppend = redirect.op === ">>";
    }
  }

  // 写文件的重定向：先建好目录
  if (stdoutFile) {
    try {
      fs.mkdirSync(path.dirname(stdoutFile), { recursive: true });
      if (!stdoutAppend) fs.writeFileSync(stdoutFile, "");
    } catch {
      writeTo(io.stderr, "lsh: 无法写入 " + stdoutFile + "\n");
    }
  }
  if (stderrFile && stderrFile !== stdoutFile) {
    // 2> 的目标同样要先建出来：否则 cat 它的时候文件还不存在（实测 ENOENT）
    try {
      fs.mkdirSync(path.dirname(stderrFile), { recursive: true });
      if (!stderrAppend) fs.writeFileSync(stderrFile, "");
    } catch {
      writeTo(io.stderr, "lsh: 无法写入 " + stderrFile + "\n");
    }
  }

  const effectiveOut: Writable = outStream;

  const runBuiltinLike = async (): Promise<number> => {
    // eval / source / . 需要执行「字符串或文件里的源码」，所以只能在执行器里处理
    if (finalName === "eval" || finalName === "source" || finalName === ".") {
      const target = finalName === "eval" ? finalArgs.join(" ") : finalArgs[0] ?? "";
      let source = target;
      if (finalName !== "eval") {
        if (!target) {
          writeTo(io.stderr, "lsh: " + finalName + ": 需要文件名\n");
          return 2;
        }
        try {
          const full = path.isAbsolute(target) ? target : path.resolve(state.cwd, target);
          source = fs.readFileSync(full, "utf8");
        } catch {
          writeTo(io.stderr, "lsh: " + finalName + ": 无法读取 " + target + "\n");
          return 1;
        }
        const saved = state.positional;
        state.positional = finalArgs.slice(1);
        try {
          try {
            return await runScript(source, state, io, false);
          } catch (error) {
            if (error instanceof ReturnSignal) return error.code;
            throw error;
          }
        } finally {
          state.positional = saved;
        }
      }
      return runScript(source, state, io, false);
    }
    const builtin = BUILTINS[finalName];
    const fn = state.functions.get(finalName);
    /**
     * 内建的 stdin：heredoc / here-string / `< file` / 上游管道，四者按 bash 优先级取。
     *
     * `< file` 原来只对**外部命令**生效，内建完全读不到——于是 `cat < f` 输出空、
     * `while read l; do ...; done < f` 循环体一次都不执行。这是探针 redir-input-file
     * 与 redir-input-builtin 失败的直接原因。
     */
    let stdinText: string;
    /**
     * 循环内共享游标**只给 `read`**：其它命令（cat / grep）看到的是完整流，
     * 不能因为被摘了一行就只剩残片。`read` 是逐行语义，才需要游标推进。
     */
    if (heredocBody !== undefined) stdinText = heredocBody;
    else if (hereString !== undefined) stdinText = hereString;
    else if (stdinFile !== undefined) {
      try {
        stdinText = fs.readFileSync(stdinFile, "utf8");
      } catch {
        writeTo(io.stderr, "lsh: 无法读取 " + stdinFile + "\n");
        return 1;
      }
    } else if (io.stdinCursor) stdinText = io.stdinCursor.text.slice(io.stdinCursor.pos);
    else stdinText = await readAll(inStream);
    const prefixSaved = assignedNames.map((name) => ({
      name,
      previous: state.env[name],
      exported: state.env["LSH_EXPORT:" + name],
    }));
    for (const name of assignedNames) {
      if (commandState.env[name] !== undefined) {
        state.env[name] = commandState.env[name]!;
        state.env["LSH_EXPORT:" + name] = "1";
      }
    }
    const restorePrefix = (): void => {
      for (const { name, previous, exported } of prefixSaved) {
        if (previous === undefined) delete state.env[name];
        else state.env[name] = previous;
        if (exported === undefined) delete state.env["LSH_EXPORT:" + name];
        else state.env["LSH_EXPORT:" + name] = exported;
      }
    };
    if (fn) {
      // 函数：位置参数换成实参，环境共享；返回时还原 local 声明的变量
      const saved = state.positional;
      const localDepth = state.locals.length;
      state.positional = finalArgs;
      let code2: number;
      try {
        code2 = await runCommandInternal(fn, state, io, stdinText, effectiveOut);
      } catch (error) {
        // return N：正常跳出函数，退出码就是 N；其它信号（break/continue 超出层数）继续外抛
        if (error instanceof ReturnSignal) code2 = error.code;
        else throw error;
      } finally {
        state.positional = saved;
        while (state.locals.length > localDepth) {
          const { name, previous } = state.locals.pop()!;
          if (previous === undefined) delete state.env[name];
          else state.env[name] = previous;
        }
        restorePrefix();
      }
      return code2;
    }
    const collected: string[] = [];
    const sink = new PassThrough();
    sink.on("data", (chunk: Buffer) => collected.push(chunk.toString("utf8")));
    let result: { out?: string; err?: string; code: number };
    try {
      result = await builtin(
        finalArgs,
        {
          state,
          io,
          stdin: stdinText,
          ...(io.stdinCursor ? { stdinCursor: io.stdinCursor } : {}),
          out: sink,
          depth: io.depth,
          /**
           * 给内建注入「执行一条命令」的能力：xargs / find -exec 的语义是**执行**拼出来的命令，
           * 不是把它打印出来。这里复用当前执行器（因此内建、函数、别名、外部命令都认），
           * 并限制嵌套深度：`xargs xargs xargs` 不会无限套娃。
           */
          run: async (argv2: string[]) => {
            if (argv2.length === 0) return { out: "", code: 0 };
            const capture = collector();
            const words2 = argv2.map((arg) => ({ segments: [{ text: arg, quote: "single" as const }] }));
            const code2 = await runSimple(
              { kind: "simple", words: words2, redirects: [] },
              state,
              { ...io, stdout: capture.stream, depth: io.depth + 1 },
              null,
              capture.stream,
            );
            // 流写入是异步的：让出一拍，收集器才能拿到全部内容
            await new Promise((resolve) => setImmediate(resolve));
            return { out: capture.text(), code: code2 };
          },
        },
        argv.slice(head),
      );
    } finally {
      restorePrefix();
    }
    const body = collected.join("") + (result.out ?? "");
    /**
     * 输出落点优先级：fd 复制（`>&3`） > 丢弃（`1>&-`） > 文件重定向 > stderr 合流 > 正常 stdout。
     * 顺序不能换：`exec 3>log` 之后 `echo x >&3` 必须写进 log，而不是终端。
     */
    if (extraOut) fs.appendFileSync(extraOut, body);
    else if (discardStdout) {
      // `1>&-`：显式丢弃，什么都不写
    }
    // `>&2` / `1>&2`：stdout 并进 stderr（否则 `echo err >&2` 会静默丢掉输出）
    else if (mergeStdout) writeTo(io.stderr, body);
    // 落盘用同步写：流写入是异步的，调用方在同一个 tick 里读不到内容（实测重定向测试失败）
    else if (stdoutFile) fs.writeFileSync(stdoutFile, body, { flag: stdoutAppend ? "a" : "w" });
    else writeTo(effectiveOut, body);
    if (result.err) {
      if (extraErr) fs.appendFileSync(extraErr, result.err);
      else if (discardStderr) {
        // `2>&-`：显式丢弃
      } else if (mergeStderr) {
        if (stdoutFile) fs.appendFileSync(stdoutFile, result.err);
        else writeTo(effectiveOut, result.err);
      } else if (stderrFile) {
        if (stderrFile === stdoutFile) fs.appendFileSync(stderrFile, result.err);
        else fs.writeFileSync(stderrFile, result.err, { flag: stderrAppend ? "a" : "w" });
      }
      else writeTo(io.stderr, result.err);
    }
    return result.code;
  };

  // command / builtin 只跳过函数与别名，内建本身仍然可用
  if (isBuiltin(finalName, state)) return runBuiltinLike();

  const code = await runExternalCommand(
    [finalName, ...finalArgs],
    commandState,
    io,
    { ...(stdinFile ? { stdinFile } : {}), ...(stdoutFile ? { stdoutFile, stdoutAppend } : {}), ...(stderrFile ? { stderrFile, stderrAppend } : {}) },
    // `>&2`：外部命令的 stdout 也要改向 stderr
    mergeStdout ? io.stderr : effectiveOut,
    heredocBody !== undefined || hereString !== undefined
      ? Readable.from([heredocBody ?? hereString ?? ""])
      : inStream,
    mergeStderr,
  );
  return code;
}

/** 把内建/函数接到一条字符串输入上执行（子 shell 与函数体复用）。 */
async function runCommandInternal(
  command: Command,
  state: ShellState,
  io: ExecIo,
  stdinText: string,
  outStream: Writable,
): Promise<number> {
  const nextIo = io.stdinCursor ? io : { ...io, stdinCursor: { text: stdinText, pos: 0 } };
  return runCommand(command, state, nextIo, Readable.from([stdinText]), outStream);
}

/** 按类型分发一条命令。 */
async function runCommand(
  command: Command,
  state: ShellState,
  io: ExecIo,
  inStream: Readable | null,
  outStream: Writable,
): Promise<number> {
  const redirects = "redirects" in command ? command.redirects : undefined;
  if (command.kind !== "simple" && redirects && redirects.length > 0) {
    const expandCtx = expandContextFor(state, {
      runSubstitution: (script) => runSubstitution(script, state, io),
    });
    return runCompoundRedirect({
      redirects,
      state,
      io,
      inStream,
      outStream,
      expandCtx,
      execute: (nextIo, input, output) => runCommandCore(command, state, nextIo, input, output),
    });
  }
  return runCommandCore(command, state, io, inStream, outStream);
}

async function runCommandCore(
  command: Command,
  state: ShellState,
  io: ExecIo,
  inStream: Readable | null,
  outStream: Writable,
): Promise<number> {
  switch (command.kind) {
    case "simple":
      return runSimple(command, state, io, inStream, outStream);
    case "subshell": {
      // 子 shell：变量隔离、cwd 隔离（`(cd x && pwd)` 不该影响外层）
      const sub = copyState(state);
      let buffer = "";
      const sink = new PassThrough();
      sink.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf8");
      });
      // `echo x | ( read v; ... )`：子 shell 也要拿到管道 stdin 的游标
      const subIo = await withStdinCursor({}, io, inStream);
      const code = await runList(command.body, sub, { ...subIo, stdout: sink, depth: io.depth + 1 });
      writeTo(outStream, buffer);
      state.lastCode = code;
      return code;
    }
    case "group":
      // 命令组：共享当前 shell 的状态（stdin 游标同样共享，`| { read v; }` 才能读到）
      return runList(command.body, state, { ...(await withStdinCursor({}, io, inStream)), stdout: outStream });
    case "if": {
      for (const clause of command.clauses) {
        const condCode = await runList(clause.cond, state, { ...io, stdout: io.stderr });
        if (condCode === 0) return runList(clause.body, state, { ...io, stdout: outStream });
      }
      if (command.elseBody) return runList(command.elseBody, state, { ...io, stdout: outStream });
      return 0;
    }
    case "for": {
      const expandCtx = expandContextFor(state, { runSubstitution: (script) => runSubstitution(script, state, io) });
      // 算术 for：`for ((i=0; i<3; i++))`。三段都在同一个变量环境里求值，
      // init 里的赋值必须写回 state.env，否则循环变量永远是空的。
      if (command.arith) {
        let guard = 0;
        if (command.arith.init) evalArithmetic(command.arith.init, expandCtx);
        let code = 0;
        for (;;) {
          if (io.signal.aborted) return 130;
          // 条件为空等价于恒真（`for ((;;))`）
          if (command.arith.cond && evalArithmetic(command.arith.cond, expandCtx) === 0) break;
          let control: "break" | "continue" | null = null;
          try {
            code = await runList(command.body, state, { ...io, stdout: outStream });
          } catch (error) {
            control = consumeLoopSignal(error);
          }
          if (state.pendingExit !== undefined) return state.pendingExit;
          if (control === "break") return 0;
          if (control === "continue") {
            // continue 也要执行 step（bash 语义：本轮末尾的步进照常发生）
            if (command.arith.step) evalArithmetic(command.arith.step, expandCtx);
            guard += 1;
            continue;
          }
          if (command.arith.step) evalArithmetic(command.arith.step, expandCtx);
          guard += 1;
          if (guard > 100000) {
            writeTo(io.stderr, "lsh: for 循环超过 100000 次，已中止\n");
            return 1;
          }
        }
        return code;
      }
      const values: string[] = [];
      if (command.words && command.words.length > 0) {
        for (const word of command.words) values.push(...(await expandWordArgs(word, expandCtx)));
      } else {
        values.push(...state.positional);
      }
      let code = 0;
      for (const value of values) {
        if (io.signal.aborted) return 130;
        setScalarValue(state.env, command.name, value);
        let control: "break" | "continue" | null = null;
        try {
          code = await runList(command.body, state, { ...io, stdout: outStream });
        } catch (error) {
          control = consumeLoopSignal(error);
        }
        if (state.pendingExit !== undefined) return state.pendingExit;
        if (control === "break") break;
        if (control === "continue") continue;
        if (state.errexit && code !== 0) return code;
      }
      setScalarValue(state.env, command.name, values[values.length - 1] ?? "");
      return code;
    }
    case "while": {
      let code = 0;
      let guard = 0;
      // `while read l; do ...; done <<EOF` / `... | while read l`：
      // 先把循环的输入整体读进来建游标，循环体里的 `read` 才能逐行推进。
      // `while read l; do ...; done < data.txt`：循环<的输入来自文件，
      // 必须带上 expandCtx 才能把 `< "$file"` 这类目标正确展开。
      const loopExpandCtx = expandContextFor(state, { runSubstitution: (script) => runSubstitution(script, state, io) });
      const loopIo = await withStdinCursor(command, { ...io, ...(io.cwdHint ? {} : { cwdHint: state.cwd }) }, inStream, loopExpandCtx);
      for (;;) {
        if (io.signal.aborted) return 130;
        const condCode = await runList(command.cond, state, { ...loopIo, stdout: io.stderr });
        if (state.pendingExit !== undefined) return state.pendingExit;
        const truthy = command.until ? condCode !== 0 : condCode === 0;
        if (!truthy) break;
        let control: "break" | "continue" | null = null;
        try {
          code = await runList(command.body, state, { ...loopIo, stdout: outStream });
        } catch (error) {
          control = consumeLoopSignal(error);
        }
        if (state.pendingExit !== undefined) return state.pendingExit;
        if (control === "break") break;
        guard += 1;
        // 死循环护栏：交互式 shell 里卡死比报错更糟
        if (guard > 100000) {
          writeTo(io.stderr, "lsh: while 循环超过 100000 次，已中止\n");
          return 1;
        }
      }
      return code;
    }
    case "func":
      state.functions.set(command.name, command.body);
      return 0;
    case "case":
      return runCase(command, state, io, outStream);
    case "cond": {
      const expandCtx = expandContextFor(state, { runSubstitution: (script) => runSubstitution(script, state, io) });
      return (await evalCondExpr(command.expr, state, expandCtx)) ? 0 : 1;
    }
    case "arith": {
      // (( )) 作为命令：退出码 = 表达式非零 ? 0 : 1（不是表达式的值）
      const expandCtx = expandContextFor(state, { runSubstitution: (script) => runSubstitution(script, state, io) });
      return evalArithmetic(command.expr, expandCtx) !== 0 ? 0 : 1;
    }
  }
}

/**
 * `case` 的分支执行。
 *
 * 三种终止符的差别就是控制流本身：
 *   `;;`  结束整个 case；
 *   `;&`  无条件执行下一个 arm（fallthrough）；
 *   `;;&` 继续测试后续 arm 的模式（匹配上才执行）。
 */
async function runCase(command: CaseCommand, state: ShellState, io: ExecIo, outStream: Writable): Promise<number> {
  const expandCtx = expandContextFor(state, { runSubstitution: (script) => runSubstitution(script, state, io) });
  const value = (await expandWordArgs(command.word, expandCtx))[0] ?? "";
  let code = 0;
  let fallthrough = false;
  for (const arm of command.arms) {
    let matched = fallthrough;
    if (!matched) {
      for (const pattern of arm.patterns) {
        const text = (await expandWordArgs(pattern, { ...expandCtx, glob: false }))[0] ?? wordText(pattern);
        if (matchGlob(value, text)) {
          matched = true;
          break;
        }
      }
    }
    if (!matched) continue;
    code = await runList(arm.body, state, { ...io, stdout: outStream });
    if (state.pendingExit !== undefined) return state.pendingExit;
    if (arm.terminator === ";;") return code;
    fallthrough = arm.terminator === ";&";
  }
  return code;
}

/**
 * `[[ ]]` 的求值。
 *
 * 与 test 内建的关键差别：这里**不做字段分词**，`==` 右侧是 glob 模式、
 * `=~` 右侧是正则。所以它必须有自己的求值器，而不是把参数拆开喂给 test。
 */
async function evalCondExpr(expr: CondExpr, state: ShellState, ctx: ExpandContext): Promise<boolean> {
  switch (expr.op) {
    case "and":
      return (await evalCondExpr(expr.left, state, ctx)) && (await evalCondExpr(expr.right, state, ctx));
    case "or":
      return (await evalCondExpr(expr.left, state, ctx)) || (await evalCondExpr(expr.right, state, ctx));
    case "not":
      return !(await evalCondExpr(expr.expr, state, ctx));
    case "word": {
      const value = (await expandWordArgs(expr.word, ctx))[0] ?? "";
      return value.length > 0;
    }
    case "unary": {
      const value = (await expandWordArgs(expr.operand, ctx))[0] ?? "";
      if (expr.operator === "-z") return value.length === 0;
      if (expr.operator === "-n") return value.length > 0;
      return fileTest(expr.operator, value, state);
    }
    case "binary": {
      const left = (await expandWordArgs(expr.left, ctx))[0] ?? "";
      switch (expr.operator) {
        case "=":
        case "==": {
          // 右侧是模式：先展开变量，但**不**做通配展开（[[ ]] 的语义）
          const pattern = await expandCondPattern(expr.right, ctx);
          return matchGlob(left, pattern);
        }
        case "!=": {
          const pattern = await expandCondPattern(expr.right, ctx);
          return !matchGlob(left, pattern);
        }
        case "=~": {
          const source = await expandCondPattern(expr.right, ctx);
          try {
            return new RegExp(source).test(left);
          } catch {
            return false;
          }
        }
        case "<":
          return left < ((await expandWordArgs(expr.right, ctx))[0] ?? "");
        case ">":
          return left > ((await expandWordArgs(expr.right, ctx))[0] ?? "");
        case "-nt":
        case "-ot":
        case "-ef": {
          const right = (await expandWordArgs(expr.right, ctx))[0] ?? "";
          const a = path.resolve(state.cwd, left);
          const b = path.resolve(state.cwd, right);
          try {
            if (expr.operator === "-ef") return fs.statSync(a).ino === fs.statSync(b).ino;
            const ta = fs.statSync(a).mtimeMs;
            const tb = fs.statSync(b).mtimeMs;
            return expr.operator === "-nt" ? ta > tb : ta < tb;
          } catch {
            return false;
          }
        }
        default: {
          const right = (await expandWordArgs(expr.right, ctx))[0] ?? "";
          if (/^-?[0-9]+$/.test(left) && /^-?[0-9]+$/.test(right)) {
            const a = Number(left);
            const b = Number(right);
            switch (expr.operator) {
              case "-eq":
                return a === b;
              case "-ne":
                return a !== b;
              case "-lt":
                return a < b;
              case "-le":
                return a <= b;
              case "-gt":
                return a > b;
              case "-ge":
                return a >= b;
              default:
                return false;
            }
          }
          return false;
        }
      }
    }
  }
}

/**
 * `[[ ]]` 里作为模式/正则的右侧词。
 *
 * 只做参数与命令替换（`[[ $x == $prefix* ]]` 必须能展开变量），
 * 但**不**做 glob 展开、不拆词：模式就是模式。
 */
async function expandCondPattern(word: Word, ctx: ExpandContext): Promise<string> {
  const pieces = await expandWordArgs(word, { ...ctx, glob: false });
  return pieces.join(" ");
}

/** 执行一条管道。 */
async function runPipeline(
  pipeline: Pipeline,
  state: ShellState,
  io: ExecIo,
  inStream: Readable | null,
  outStream: Writable,
): Promise<number> {
  if (pipeline.commands.length === 1) {
    const code = await runCommand(pipeline.commands[0], state, io, inStream, outStream);
    state.lastCode = pipeline.negate ? (code === 0 ? 1 : 0) : code;
    // PIPESTATUS：单条命令时也必须是 [code]，否则 `${PIPESTATUS[0]}` 读不到值
    publishPipeStatus(state, [code]);
    return state.lastCode;
  }
  let input: Readable | null = inStream;
  let code = 0;
  const codes: number[] = [];
  for (let index = 0; index < pipeline.commands.length; index += 1) {
    const isLast = index === pipeline.commands.length - 1;
    const stage = new PassThrough();
    code = await runCommand(pipeline.commands[index], state, io, input, isLast ? outStream : stage);
    codes.push(code);
    // 上一段写完必须显式结束，否则下一段读 stdin 会一直等 end（实测挂死在这里）
    if (!isLast) {
      stage.end();
      input = stage;
    }
    if (io.signal.aborted) break;
  }
  publishPipeStatus(state, codes);
  /**
   * `set -o pipefail`：任一段失败，整条管道的退出码取**最后一个失败**的那个。
   * 默认（不设 pipefail）是「最后一段说了算」，于是 `false | true` 是 0 ——
   * 这正是 shell 脚本里最容易吞掉错误的地方。
   */
  if (shellOption(state.env, "pipefail")) {
    const failed = codes.filter((item) => item !== 0);
    if (failed.length > 0) code = failed[failed.length - 1]!;
  }
  state.lastCode = pipeline.negate ? (code === 0 ? 1 : 0) : code;
  return state.lastCode;
}

/**
 * 把本轮管道的各段退出码写进 `PIPESTATUS`（数组变量），供 `${PIPESTATUS[0]}` 读取。
 *
 * 为什么每次都要覆盖：bash 里 PIPESTATUS 只反映**最近一条**管道；
 * 不清空的话上一次的残留会冒充本次结果，排查脚本错误时会被误导。
 */
function publishPipeStatus(state: ShellState, codes: number[]): void {
  const previous = Number(state.env["LSH_DECL:a:PIPESTATUS:len"] ?? "0");
  for (let index = 0; index < Math.max(previous, codes.length); index += 1) {
    delete state.env[`PIPESTATUS[${index}]`];
  }
  codes.forEach((item, index) => {
    state.env[`PIPESTATUS[${index}]`] = String(item);
  });
  state.env["LSH_DECL:a:PIPESTATUS:len"] = String(codes.length);
}

/** 执行一个 and/or 列表。 */
async function runList(list: List, state: ShellState, io: ExecIo): Promise<number> {
  let code = state.lastCode;
  let ranAny = false;
  for (let entryIndex = 0; entryIndex < list.length; entryIndex += 1) {
    const entry: AndOr = list[entryIndex]!;
    if (state.pendingExit !== undefined) return state.pendingExit;
    if (io.signal.aborted) {
      state.lastCode = 130;
      return 130;
    }
    if (ranAny && state.errexit && code !== 0 && entry.connector !== "&&" && entry.connector !== "||") return code;
    if (entry.connector === "&&" && code !== 0) continue;
    if (entry.connector === "||" && code === 0) continue;
    if (entry.connector === "&") {
      // 后台作业：登记并立刻返回
      const jobId = io.jobs.filter((job) => !job.done).length + 1;
      const collectorStream = new PassThrough();
      collectorStream.on("data", (chunk: Buffer) => writeTo(io.stdout, chunk.toString("utf8")));
      const detached = { ...io, jobs: io.jobs };
      const bgState = copyState(state);
      void runPipeline(entry.pipeline, bgState, { ...detached, stdout: collectorStream }, null, collectorStream).then((bgCode) => {
        const job = io.jobs.find((candidate) => candidate.id === jobId);
        if (job) {
          job.done = true;
          job.code = bgCode;
        }
      });
      io.jobs.push({ id: jobId, pid: undefined, command: "后台命令", child: null, done: false, code: 0 });
      // `$!`：记下最近一次后台作业号（后台在进程内跑，jobId 是稳定数字）
      state.env.LSH_LAST_BG_PID = String(jobId);
      writeTo(io.stderr, "[" + jobId + "] 已转入后台\n");
      code = 0;
      ranAny = true;
      continue;
    }
    code = await runPipeline(entry.pipeline, state, io, null, io.stdout);
    ranAny = true;
    if (state.pendingExit !== undefined) return state.pendingExit;
  }
  state.lastCode = code;
  return code;
}

/**
 * 执行一段脚本源码（命令替换与 `-c` 共用）。
 *
 * 整段源码**一次解析**：v2 逐行 parseScript，于是任何跨行结构（for/if/while、
 * 多行 heredoc 之后的行）都会在第二行报「缺少 done」—— Agent 写的脚本天然带换行，
 * 这是「运行失败」的头号原因。换行在词法里是 newline token，解析器按语句分隔符处理。
 *
 * 失败时错误带结构化分类（LSH_SYNTAX / LSH_UNSUPPORTED），并在文案里写明
 * 「这是脚本语法问题，不是安全拦截」：Agent 才能判断该改脚本还是换命令。
 * 安全拦截由守卫层负责，文案是 BLOCKED / 危险命令已拦截。
 */
export async function runScript(source: string, state: ShellState, io: ExecIo, runExitTrap = true): Promise<number> {
  const { parseScript } = await import("./parse.js");
  let list;
  try {
    list = parseScript(source).list;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof LshSyntaxError ? error.code : "LSH_SYNTAX";
    writeTo(io.stderr, `lsh: [${code}] ${message}（这是脚本语法问题，不是安全拦截；请修正脚本后重试）\n`);
    state.lastCode = 2;
    return 2;
  }
  let code: number;
  try {
    code = await runList(list, state, io);
  } catch (error) {
    // 顶层漏出来的 break / continue：说明它不在任何循环里。bash 也是报错而不是静默成功；
    // 这里给出可自纠的文案（Agent 读到就知道是脚本结构问题）。
    if (error instanceof LoopSignal) {
      writeTo(io.stderr, `lsh: ${error.kind}: 只能在 for / while / until 循环内使用\n`);
      state.lastCode = 1;
      return 1;
    }
    // `set -u` 命中未定义变量：bash 用 127 退出并只打一行可读信息，不打堆栈
    if (error instanceof LshRuntimeError) {
      writeTo(io.stderr, `lsh: ${error.message}\n`);
      state.lastCode = error.exitCode;
      return error.exitCode;
    }
    throw error;
  }
  if (io.signal.aborted) return 130;
  state.lastCode = code;
  /**
   * `trap '...' EXIT`：整段脚本正常跑完后执行一次。
   *
   * 与 bash 一致：EXIT trap 在脚本退出时触发，且只触发一次（触发后清掉，
   * 否则 `source` 进来的脚本会让同一个钩子反复执行）。
   */
  const exitTrap = runExitTrap ? state.env["LSH_TRAP:EXIT"] : undefined;
  if (exitTrap) {
    delete state.env["LSH_TRAP:EXIT"];
    try {
      await runList(parseScript(exitTrap).list, state, io);
    } catch {
      // 钩子失败不改写原退出码：它是「收尾动作」，不该反转脚本结果
    }
  }
  return code;
}

