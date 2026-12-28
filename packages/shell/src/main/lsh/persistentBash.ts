/**
 * 常驻 Agent bash（lsh 档真 bash 路径）。
 *
 * 为什么需要它（用户 lsh 问题总表 S2-1 / S3-4）：
 *   · 之前每条 terminal_run 都是 `bash --noprofile --norc -c <command>`：全新进程，
 *     变量 / export / cd / 函数 / alias 全部不保留，Agent 写多步脚本只能每次重新拼环境；
 *   · 现在改为「每个会话一个常驻 bash」：命令通过 stdin 送入同一个 shell，
 *     由 bash 自己按完整语法单元解析（if/for/heredoc/跨行函数保持自然语义），
 *     `shopt -s expand_aliases` 已由 shim 打开，先定义后使用的 alias 在下一行生效；
 *   · 命令本身**依然原样送入**，不做任何改写/转义/包裹。
 *
 * 协议：
 *   · Windows 上 bash/MSYS 不继承 Node 的 fd3（实测 `3: Bad file descriptor`），
 *     所以控制行走 stderr：以 U+001E 开头的整行是协议（带每次请求的随机 nonce），
 *     其余 stderr 行照常并入命令输出；
 *   · 每条命令发送：可选 `cd -- '<bashPath>'` 一行 → 命令原文（+空行防续行吞控制行）→
 *     控制行 `printf '\036<nonce>\t<rc>\t<pwd>\n' ... >&2`；控制行与命令分属不同行：
 *     bash 先解析/执行完整命令，再执行控制行，rc 与 PWD 准确；
 *   · 控制行到达后等 80ms 管道静默再结算（避免 stdout 尾巴晚一拍被截掉）；
 *   · 超时/中止：杀掉整棵进程树并把这个 shell 从池里摘掉，下次调用自动重建；
 *   · 命令显式 `exit`：shell 退出，摘掉并如实返回退出码；
 *   · 应用退出：shutdownPersistentShells() 统一清理（index.ts 的 killBackgroundTasks 调用）；
 *   · 同一会话的并发调用串行排队，不会串味。
 */
import { spawn, type ChildProcess } from "node:child_process";
import type { ToolResult } from "loopsoar-core/tools/registry";
import { OutputDecoder, sanitizeForModel } from "../outputText.js";
import { buildTerminalEnv, resolveProfile } from "../terminalProfiles.js";
import { bashCwdExtras, toBashPath } from "./realBash.js";
import { killProcessTree } from "../processTree.js";

const MAX_HEAD = 1_500_000;
const MAX_TAIL = 500_000;
const RESULT_HEAD = 48_000;
const RESULT_TAIL = 16_000;
/** 池容量上限：超出时淘汰最久未使用的空闲 shell。 */
const MAX_SHELLS = 4;

const LF = String.fromCharCode(10);
const TAB = String.fromCharCode(9);
const CTRL = String.fromCharCode(0x1e);

export interface PersistentBashInput {
  sessionId: string;
  /** 会话工作根（Windows 路径）。 */
  root: string;
  /** 本次 cwd（Windows 路径，已通过 resolveCwdWithin 校验）。 */
  cwd: string;
  /** 本次是否显式传了 cwd：显式传 → 强制 cd；未传 → 沿用 shell 当前目录（会话内 cd 持久化）。 */
  explicitCwd: boolean;
  command: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

function clipForModel(text: string): string {
  const total = text.length;
  if (total <= RESULT_HEAD + RESULT_TAIL) return text;
  const omitted = total - RESULT_HEAD - RESULT_TAIL;
  return `${text.slice(0, RESULT_HEAD)}…（中间省略 ${omitted} 字符；完整输出 ${total} 字符）…${text.slice(total - RESULT_TAIL)}`;
}

/** `/d/学业类/通信原理` → `D:\学业类\通信原理`（仅用于回执展示）。 */
export function fromBashPath(bashPath: string): string {
  const m = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(bashPath);
  if (!m) return bashPath;
  const drive = (m[1] ?? "c").toUpperCase();
  const rest = (m[2] ?? "").split("/").join(String.fromCharCode(92));
  return rest ? `${drive}:${String.fromCharCode(92)}${rest}` : `${drive}:${String.fromCharCode(92)}`;
}

interface FinishOptions {
  /** 超时毫秒数（给出即按超时结算并杀 shell）。 */
  timeoutMs?: number;
  /** shell 自身退出（exit / 崩溃）导致的结算。 */
  gone?: boolean;
}

interface PendingRequest {
  nonce: string;
  head: string;
  tail: string;
  totalChars: number;
  finish: (rawCode: number | null, opts?: FinishOptions) => void;
  timer: NodeJS.Timeout | null;
}

class PersistentBashShell {
  readonly key: string;
  readonly rootWin: string;
  readonly rootBash: string;
  child: ChildProcess | null = null;
  dead = false;
  /** 当前工作目录（bash 路径），由控制行回报。 */
  pwdBash: string;
  lastUsed = Date.now();
  private pending: PendingRequest | null = null;
  private pendingResult: { rawCode: number | null } | null = null;
  private drainTimer: NodeJS.Timeout | null = null;
  private errBuf = "";
  private outDecoder = new OutputDecoder();
  private errDecoder = new OutputDecoder();
  private queue: Promise<void> = Promise.resolve();
  /** Includes queued calls, not only the command currently awaiting a receipt. */
  private activeWork = 0;

  /** 当前有正在执行或排队的工作；池满时不能淘汰这些 shell。 */
  get busy(): boolean {
    return this.pending !== null || this.activeWork > 0;
  }

  constructor(key: string, rootWin: string) {
    this.key = key;
    this.rootWin = rootWin;
    this.rootBash = toBashPath(rootWin);
    this.pwdBash = this.rootBash;
    this.start();
  }

  private start(): void {
    const spec = resolveProfile("lsh")?.persistent;
    if (!spec) {
      this.dead = true;
      return;
    }
    const env = { ...buildTerminalEnv(), ...(spec.env ?? {}), ...bashCwdExtras(this.rootWin) };
    let child: ChildProcess;
    try {
      child = spawn(spec.command, spec.args, {
        cwd: this.rootWin,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: spec.verbatim === true,
        detached: process.platform !== "win32",
      });
    } catch {
      this.dead = true;
      return;
    }
    this.child = child;
    this.dead = false;
    liveShells.add(this);
    if (!shells.has(this.key)) shells.set(this.key, this);
    this.outDecoder = new OutputDecoder();
    this.errDecoder = new OutputDecoder();
    child.stdout?.on("data", (chunk: Buffer) => this.onData(this.outDecoder.write(chunk)));
    child.stderr?.on("data", (chunk: Buffer) => this.onStderr(this.errDecoder.write(chunk)));
    let exitCode: number | null | undefined;
    child.on("exit", (code) => {
      exitCode = code;
    });
    child.on("error", () => {
      if (this.child === child) this.handleGone(1);
    });
    child.on("close", () => {
      if (this.child === child) this.handleGone(exitCode !== undefined ? exitCode : 1);
    });
  }

  private handleGone(code: number | null): void {
    this.dead = true;
    liveShells.delete(this);
    if (shells.get(this.key) === this) shells.delete(this.key);
    const pending = this.pending;
    if (pending) pending.finish(code, { gone: true });
  }

  private onData(text: string): void {
    const pending = this.pending;
    if (!pending || !text) return;
    pending.totalChars += text.length;
    let rest = text;
    if (pending.head.length < MAX_HEAD) {
      const room = MAX_HEAD - pending.head.length;
      pending.head += rest.slice(0, room);
      rest = rest.slice(room);
    }
    if (rest) {
      pending.tail += rest;
      if (pending.tail.length > MAX_TAIL * 2) {
        pending.tail = pending.tail.slice(pending.tail.length - MAX_TAIL);
      }
    }
    // 控制行先于 stdout 尾巴到达的情况：推迟结算，数据继续进来就重置计时
    if (this.drainTimer) this.scheduleDrain();
  }

  private collected(pending: PendingRequest): { body: string; truncated: boolean; total: number } {
    const t = pending.tail.length > MAX_TAIL ? pending.tail.slice(pending.tail.length - MAX_TAIL) : pending.tail;
    return {
      body: pending.head + t,
      truncated: pending.totalChars > MAX_HEAD + MAX_TAIL,
      total: pending.totalChars,
    };
  }

  /**
   * stderr 行解析：以 U+001E 开头的整行是控制协议；其余是普通 stderr 输出。
   * 行缓冲保证控制行跨 chunk 时也能被识别。
   */
  private onStderr(chunk: string): void {
    if (!chunk) return;
    this.errBuf += chunk;
    let idx = this.errBuf.indexOf(LF);
    while (idx >= 0) {
      const line = this.errBuf.slice(0, idx).replace(/\r$/, "");
      this.errBuf = this.errBuf.slice(idx + 1);
      // 命令可以把 stderr 写成「没有换行的尾巴」（printf 'x' >&2、进度条、编译警告等），
      // 紧随其后的控制行会与这段文本落在同一行里。不能只认行首：按 CTRL 切分，
      // 控制行之前的部分按普通输出保留，控制行本身照常识别——否则碰到无换行 stderr
      // 就永远等不到回执，只能挂到超时。
      const ctrlAt = line.indexOf(CTRL);
      if (ctrlAt >= 0) {
        if (ctrlAt > 0) this.onData(line.slice(0, ctrlAt));
        this.onControlLine(line.slice(ctrlAt));
      } else {
        this.onData(line + LF);
      }
      idx = this.errBuf.indexOf(LF);
    }
  }

  private onControlLine(line: string): void {
    const pending = this.pending;
    if (!pending) return;
    const parts = line.slice(1).split(TAB);
    if ((parts[0] ?? "") !== pending.nonce) {
      // 不是本请求的控制行：按普通 stderr 输出保留
      this.onData(line + LF);
      return;
    }
    const rc = Number.parseInt(parts[1] ?? "", 10);
    const pwd = parts.slice(2).join(TAB);
    if (pwd) this.pwdBash = pwd;
    if (pending.timer) {
      clearTimeout(pending.timer);
      pending.timer = null;
    }
    this.pendingResult = { rawCode: Number.isFinite(rc) ? rc : null };
    this.scheduleDrain();
  }

  /** 结算前把 stderr 行缓冲里尚未以换行结束的尾巴并回输出。 */
  private flushErrBuf(): void {
    if (!this.errBuf) return;
    const rest = this.errBuf;
    this.errBuf = "";
    const ctrlAt = rest.indexOf(CTRL);
    if (ctrlAt >= 0) {
      if (ctrlAt > 0) this.onData(rest.slice(0, ctrlAt));
      this.onControlLine(rest.slice(ctrlAt).replace(/\r$/, ""));
      return;
    }
    this.onData(rest);
  }

  private scheduleDrain(): void {
    if (this.drainTimer) clearTimeout(this.drainTimer);
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      const pr = this.pendingResult;
      this.pendingResult = null;
      if (pr && this.pending) this.pending.finish(pr.rawCode);
    }, 80);
  }

  run(input: PersistentBashInput): Promise<ToolResult> {
    this.activeWork += 1;
    const task = this.queue.then(() => this.executeOne(input)).finally(() => {
      this.activeWork -= 1;
      pruneIdleShells();
    });
    this.queue = task.then(() => undefined, () => undefined);
    return task;
  }

  private executeOne(input: PersistentBashInput): Promise<ToolResult> {
    return new Promise<ToolResult>((resolve) => {
      if (input.signal?.aborted) {
        resolve({ ok: false, content: "[已取消] 工具执行被中止" });
        return;
      }
      if (this.dead || !this.child || !this.child.stdin || this.child.stdin.destroyed) {
        this.start();
      }
      if (this.dead || !this.child || !this.child.stdin) {
        resolve({ ok: false, content: "[启动失败] 常驻 bash 进程不可用（profile: lsh）" });
        return;
      }
      const stdin = this.child.stdin;
      this.lastUsed = Date.now();
      const nonce = `${++persistentBashSeq}-${Date.now().toString(36)}`;
      let settled = false;
      const shell = this;

      const finish = (rawCode: number | null, opts: FinishOptions = {}): void => {
        if (settled) return;
        settled = true;
        if (pending.timer) clearTimeout(pending.timer);
        if (shell.drainTimer) {
          clearTimeout(shell.drainTimer);
          shell.drainTimer = null;
        }
        shell.pendingResult = null;
        shell.pending = null;
        input.signal?.removeEventListener("abort", onAbort);
        shell.flushErrBuf();
        const { body: rawBody, truncated, total } = shell.collected(pending);
        const body = clipForModel(sanitizeForModel(rawBody));
        const cwdShow = fromBashPath(shell.pwdBash);
        const tag = `（cwd: ${cwdShow}，profile: lsh，shell: bash）`;
        if (opts.timeoutMs !== undefined) {
          resolve({
            ok: false,
            content: `[超时 ${opts.timeoutMs}ms] 已终止命令${tag}${body ? LF + LF + body : ""}`,
          });
          shell.kill();
          return;
        }
        const note = truncated ? `${LF}…（输出共 ${total} 字符，仅保留前 1.5MB 与末尾 0.5MB，中段已省略）` : "";
        const suffix = `[退出码 ${rawCode === null ? "null" : rawCode}]${tag}`;
        resolve({ ok: rawCode === 0, content: `${body}${note}${body ? LF : ""}${suffix}` });
      };
      const pending: PendingRequest = {
        nonce,
        head: "",
        tail: "",
        totalChars: 0,
        finish,
        timer: null,
      };
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        if (pending.timer) clearTimeout(pending.timer);
        if (shell.drainTimer) {
          clearTimeout(shell.drainTimer);
          shell.drainTimer = null;
        }
        shell.pending = null;
        shell.pendingResult = null;
        input.signal?.removeEventListener("abort", onAbort);
        shell.flushErrBuf();
        const { body } = shell.collected(pending);
        resolve({
          ok: false,
          content: `[已取消] 工具执行被中止${body ? LF + LF + sanitizeForModel(body) : ""}`,
        });
        shell.kill();
      };
      shell.pending = pending;
      input.signal?.addEventListener("abort", onAbort, { once: true });

      /**
       * cwd：显式传 → 每次都先 cd 到指定目录（不比较字符串：MSYS 会把同一目录报成
       * /tmp/... 或 /c/Users/... 两种等价写法，字符串比较会误判并把会话目录拉回根）；
       * 未传 → 沿用 shell 当前目录，让会话内 cd 持久化。
       */
      const lines: string[] = [];
      if (input.explicitCwd) {
        const targetBash = toBashPath(input.cwd);
        lines.push(`cd -- '${targetBash.split("'").join("'\\''")}' || printf '[lsh] cd 失败：%s\\n' '${targetBash}' >&2`);
      }
      // 命令原文原样送入；末尾补空行防「命令以反斜杠续行」吞掉控制行
      lines.push(input.command);
      lines.push("");
      lines.push(`__loopsoar_rc=$?; printf '${CTRL}${nonce}${TAB}%s${TAB}%s${LF}' "$__loopsoar_rc" "$PWD" >&2`);
      try {
        stdin.write(lines.join(LF) + LF);
      } catch {
        finish(1);
        return;
      }
      pending.timer = setTimeout(() => {
        pending.timer = null;
        finish(null, { timeoutMs: input.timeoutMs });
      }, input.timeoutMs);
    });
  }

  kill(): void {
    this.dead = true;
    if (shells.get(this.key) === this) shells.delete(this.key);
    if (this.child) {
      killProcessTree(this.child);
    }
    this.pendingResult = null;
  }
}

let persistentBashSeq = 0;
const shells = new Map<string, PersistentBashShell>();
/**
 * 所有仍可能持有子进程树的壳，独立于 LRU 映射表。
 * 被池淘汰/重连的壳即使已不在 shells 里，退出时也必须一起清理，不能留下孤儿 bash。
 */
const liveShells = new Set<PersistentBashShell>();

/** Trim only idle shells so a concurrent burst never kills queued work. */
function pruneIdleShells(): void {
  if (shells.size <= MAX_SHELLS) return;
  const idle = [...shells.values()]
    .filter((candidate) => !candidate.dead && !candidate.busy)
    .sort((a, b) => a.lastUsed - b.lastUsed);
  for (const victim of idle) {
    if (shells.size <= MAX_SHELLS) break;
    victim.kill();
    shells.delete(victim.key);
  }
}

/**
 * 在会话常驻 bash 中执行一条命令（仅 lsh 档真 bash 路径调用）。
 * 同一 sessionId+root 复用同一个 shell；会话内变量/函数/alias/cd 全部保留。
 */
export function runPersistentBash(input: PersistentBashInput): Promise<ToolResult> {
  const key = `${input.sessionId}${CTRL}${toBashPath(input.root)}`;
  let shell = shells.get(key);
  if (!shell || shell.dead) {
    for (const [candidateKey, candidate] of shells) {
      if (candidate.dead) shells.delete(candidateKey);
    }
    if (shells.size >= MAX_SHELLS) {
      // 只淘汰真正空闲的 shell；所有 shell 都在执行时宁可短暂超池，也不能打断活跃任务。
      let victim: PersistentBashShell | null = null;
      for (const candidate of shells.values()) {
        if (candidate.dead || candidate.busy) continue;
        if (!victim || candidate.lastUsed < victim.lastUsed) victim = candidate;
      }
      if (victim) {
        victim.kill();
        shells.delete(victim.key);
      }
    }
    shell = new PersistentBashShell(key, input.root);
    shells.set(key, shell);
  }
  return shell.run(input);
}

/** 应用退出时调用：杀掉所有常驻 bash（含其进程树）。 */
export function shutdownPersistentShells(): void {
  const targets = new Set<PersistentBashShell>([...shells.values(), ...liveShells]);
  for (const shell of targets) shell.kill();
  shells.clear();
  liveShells.clear();
}

/** 供测试/诊断：当前池中的活跃 shell 数。 */
export function persistentShellCount(): number {
  return shells.size;
}

/** 供测试/诊断：仍由本模块持有、尚未确认退出的 shell 实例数（含已从 LRU 表淘汰者）。 */
export function persistentLiveShellCount(): number {
  return liveShells.size;
}
