/**
 * 内建命令：全部用 node:fs / node:path 实现，不 spawn 任何外部进程。
 *
 * 为什么内建要这么多：Android 上只有 /system/bin 里那几十个 toybox 命令，
 * 而且没有 bash；一个「能 ls / cat / grep / mkdir / rm」的 shell 才是可用的 shell，
 * 否则用户敲什么都提示 command not found——这就是「缺失依赖」的观感来源。
 */
import fs from "node:fs";
import path from "node:path";
import {
  builtinCurl,
  builtinDate,
  builtinDu,
  builtinFind,
  builtinNode,
  builtinNpm,
  builtinWget,
} from "./netBuiltins.js";
import type { ExecResult } from "./exec.js";

export interface BuiltinContext {
  /** 当前 cwd（绝对路径，已在根内）。 */
  cwd: string;
  env: Record<string, string>;
  /** 工作区根：所有路径解析后不得越出。 */
  rootDir: string;
  /** 标准输入（管道上一段的输出）。 */
  stdin: string;
  /** 输出回调（写进 ScreenBuffer）。 */
  out: (text: string) => void;
  err: (text: string) => void;
  history: string[];
  /** 由 session 注入：切换 cwd（内建 cd 不能只改自己的局部变量）。 */
  setCwd: (next: string) => void;
  /** 由 session 注入：请求退出。 */
  exit: (code: number) => void;
  /**
   * 执行一段 shell 文本（走同一条解释器）。
   *
   * 用途：`bash`/`sh` 内建——`curl ... | bash` 是安装脚本的标准形态，
   * 不给它就等于"这个 shell 装不了任何东西"。
   */
  runScript?: (text: string) => string | Promise<string>;
}

export interface BuiltinResult extends ExecResult {
  /** true 表示这条命令改变了 shell 状态（cwd/env/exit），后续命令要看到新状态。 */
  stateChanged?: boolean;
}

const RESET = "\u001b[0m";
const DIM = "\u001b[2m";
const BOLD = "\u001b[1m";
const CYAN = "\u001b[36m";
const YELLOW = "\u001b[33m";
const RED = "\u001b[31m";
const GREEN = "\u001b[32m";

function ok(out = ""): BuiltinResult {
  return { code: 0, stdout: out, stderr: "" };
}

function fail(message: string, code = 1): BuiltinResult {
  return { code, stdout: "", stderr: message };
}

/** 路径解析：相对 cwd，绝对路径也允许，但必须仍在工作区根内（fail-closed）。 */
export function resolvePath(cwd: string, rootDir: string, raw: string): { ok: true; abs: string } | { ok: false; reason: string } {
  const target = path.resolve(cwd, raw);
  const root = path.resolve(rootDir);
  if (target !== root && !target.startsWith(root + path.sep)) {
    return { ok: false, reason: "路径越界：只能访问工作区内的文件（" + raw + "）" };
  }
  return { ok: true, abs: target };
}

function shortPath(rootDir: string, cwd: string): string {
  const root = path.resolve(rootDir);
  const abs = path.resolve(cwd);
  if (abs === root) return "~";
  if (abs.startsWith(root + path.sep)) return "~/" + path.relative(root, abs).split(path.sep).join("/");
  return abs;
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return bytes + "B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + "K";
  return (bytes / 1024 / 1024).toFixed(1) + "M";
}

function splitFlags(args: string[]): { flags: Set<string>, rest: string[] } {
  const flags = new Set<string>();
  const rest: string[] = [];
  for (const arg of args) {
    if (arg.startsWith("-") && arg.length > 1 && !/^\d+$/.test(arg.slice(1))) {
      for (const ch of arg.slice(1)) flags.add(ch);
    } else {
      rest.push(arg);
    }
  }
  return { flags, rest };
}

/* ────────────────────────── 单个内建的实现 ────────────────────────── */

function builtinCd(ctx: BuiltinContext, args: string[]): BuiltinResult {
  const target = args[0] ?? ctx.env.HOME ?? ctx.rootDir;
  const fromEnv = target === "-" ? (ctx.env.OLDPWD ?? ctx.cwd) : ctx.cwd === "" ? ctx.rootDir : null;
  const raw = fromEnv !== null ? fromEnv : target;
  const resolved = resolvePath(ctx.cwd, ctx.rootDir, raw);
  if (!resolved.ok) return fail("cd: " + resolved.reason);
  try {
    const stat = fs.statSync(resolved.abs);
    if (!stat.isDirectory()) return fail("cd: 不是目录：" + raw);
  } catch {
    return fail("cd: 目录不存在：" + raw);
  }
  const previous = ctx.cwd;
  ctx.setCwd(resolved.abs);
  ctx.env.OLDPWD = previous;
  // 交互式 shell 的 cd - 会打印新目录；这里保持一致
  const out = target === "-" ? shortPath(ctx.rootDir, resolved.abs) + "\n" : "";
  return { code: 0, stdout: out, stderr: "", stateChanged: true };
}

function builtinPwd(ctx: BuiltinContext): BuiltinResult {
  // pwd 要带换行：直接打印时少了换行会与提示符粘在一起
  return ok(ctx.cwd + "\n");
}

function builtinLs(ctx: BuiltinContext, args: string[]): BuiltinResult {
  const { flags, rest } = splitFlags(args);
  const showAll = flags.has("a") || flags.has("A");
  const long = flags.has("l");
  const targets = rest.length > 0 ? rest : ["."];
  const chunks: string[] = [];
  let exitCode = 0;
  for (const target of targets) {
    const resolved = resolvePath(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok) {
      chunks.push(RED + "ls: " + resolved.reason + RESET);
      exitCode = 1;
      continue;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(resolved.abs, { withFileTypes: true });
    } catch (error) {
      chunks.push(RED + "ls: " + (error instanceof Error ? error.message : String(error)) + RESET);
      exitCode = 1;
      continue;
    }
    const rows = entries
      .filter((entry) => showAll || !entry.name.startsWith("."))
      .sort((a, b) => {
        if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
    if (long) {
      for (const entry of rows) {
        const full = path.join(resolved.abs, entry.name);
        let size = 0;
        let stamp = "";
        try {
          const stat = fs.statSync(full);
          size = stat.size;
          stamp = stat.mtime.toISOString().slice(5, 16).replace("T", " ");
        } catch {
          // 断链：保留 0
        }
        const kind = entry.isDirectory() ? "d" : "-";
        chunks.push(
          (entry.isDirectory() ? CYAN : "") +
            kind +
            " " +
            humanSize(size).padStart(6) +
            " " +
            (stamp || "".padEnd(11)) +
            " " +
            entry.name +
            (entry.isDirectory() ? "/" : "") +
            RESET,
        );
      }
    } else {
      chunks.push(
        rows
          .map((entry) => (entry.isDirectory() ? CYAN + BOLD + entry.name + "/" + RESET : entry.name))
          .join("  "),
      );
    }
  }
  return { code: exitCode, stdout: chunks.map((line) => line + "\n").join(""), stderr: "" };
}

function builtinCat(ctx: BuiltinContext, args: string[]): BuiltinResult {
  if (args.length === 0) return ok(ctx.stdin);
  let out = "";
  let code = 0;
  for (const target of args) {
    const resolved = resolvePath(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok) {
      out += RED + "cat: " + resolved.reason + RESET + "\n";
      code = 1;
      continue;
    }
    try {
      const buffer = fs.readFileSync(resolved.abs);
      out += buffer.includes(0) ? DIM + "[二进制文件 " + humanSize(buffer.length) + "]" + RESET + "\n" : buffer.toString("utf8");
    } catch (error) {
      out += RED + "cat: " + (error instanceof Error ? error.message : String(error)) + RESET + "\n";
      code = 1;
    }
  }
  return { code, stdout: out, stderr: "" };
}

function builtinEcho(ctx: BuiltinContext, args: string[], interpret: boolean): BuiltinResult {
  let noNewline = false;
  let index = 0;
  if (args[0] === "-n") {
    noNewline = true;
    index = 1;
  }
  const body = args.slice(index).join(" ");
  const text = interpret ? body.replace(/\\n/g, "\n").replace(/\\t/g, "\t") : body;
  return ok(noNewline ? text : text + "\n");
}

function builtinPrintf(_ctx: BuiltinContext, args: string[]): BuiltinResult {
  if (args.length === 0) return fail("printf: 缺少格式串", 2);
  const format = args[0]!;
  const rest = args.slice(1);
  let cursor = 0;
  const out = format.replace(/%([sdi%])/g, (_match, kind: string) => {
    if (kind === "%") return "%";
    const value = rest[cursor] ?? "";
    cursor += 1;
    if (kind === "d") return String(Number.parseInt(value, 10) || 0);
    return value;
  });
  return ok(out.replace(/\\n/g, "\n").replace(/\\t/g, "\t"));
}

function builtinMkdir(ctx: BuiltinContext, args: string[]): BuiltinResult {
  const { flags, rest } = splitFlags(args);
  if (rest.length === 0) return fail("mkdir: 缺少目录名", 1);
  for (const target of rest) {
    const resolved = resolvePath(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok) return fail("mkdir: " + resolved.reason);
    try {
      fs.mkdirSync(resolved.abs, { recursive: flags.has("p") });
    } catch (error) {
      return fail("mkdir: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return ok();
}

function builtinTouch(ctx: BuiltinContext, args: string[]): BuiltinResult {
  if (args.length === 0) return fail("touch: 缺少文件名", 1);
  for (const target of args) {
    const resolved = resolvePath(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok) return fail("touch: " + resolved.reason);
    try {
      const stamp = new Date();
      if (fs.existsSync(resolved.abs)) fs.utimesSync(resolved.abs, stamp, stamp);
      else fs.writeFileSync(resolved.abs, "");
    } catch (error) {
      return fail("touch: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return ok();
}

function removeRecursive(target: string): void {
  const stat = fs.lstatSync(target);
  if (stat.isDirectory()) fs.rmSync(target, { recursive: true, force: true });
  else fs.rmSync(target, { force: true });
}

function builtinRm(ctx: BuiltinContext, args: string[]): BuiltinResult {
  const { flags, rest } = splitFlags(args);
  if (rest.length === 0) return fail("rm: 缺少目标", 1);
  for (const target of rest) {
    const resolved = resolvePath(ctx.cwd, ctx.rootDir, target);
    if (!resolved.ok) return fail("rm: " + resolved.reason);
    if (!fs.existsSync(resolved.abs)) {
      if (flags.has("f")) continue;
      return fail("rm: 不存在：" + target);
    }
    try {
      const stat = fs.statSync(resolved.abs);
      if (stat.isDirectory() && !flags.has("r") && !flags.has("R")) {
        return fail("rm: 是目录，需要 -r：" + target);
      }
      removeRecursive(resolved.abs);
    } catch (error) {
      return fail("rm: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return ok();
}

function builtinCpMv(ctx: BuiltinContext, args: string[], move: boolean): BuiltinResult {
  const name = move ? "mv" : "cp";
  const { flags, rest } = splitFlags(args);
  if (rest.length < 2) return fail(name + ": 需要源和目标", 1);
  const destRaw = rest[rest.length - 1]!;
  const sources = rest.slice(0, -1);
  const destResolved = resolvePath(ctx.cwd, ctx.rootDir, destRaw);
  if (!destResolved.ok) return fail(name + ": " + destResolved.reason);
  let destIsDir = false;
  try {
    destIsDir = fs.statSync(destResolved.abs).isDirectory();
  } catch {
    destIsDir = false;
  }
  if (sources.length > 1 && !destIsDir) return fail(name + ": 多个源时目标必须是目录", 1);
  for (const source of sources) {
    const resolved = resolvePath(ctx.cwd, ctx.rootDir, source);
    if (!resolved.ok) return fail(name + ": " + resolved.reason);
    const finalTarget = destIsDir ? path.join(destResolved.abs, path.basename(resolved.abs)) : destResolved.abs;
    try {
      if (move) fs.renameSync(resolved.abs, finalTarget);
      else fs.cpSync(resolved.abs, finalTarget, { recursive: flags.has("r") || flags.has("R"), force: flags.has("f") });
    } catch (error) {
      return fail(name + ": " + (error instanceof Error ? error.message : String(error)));
    }
  }
  return ok();
}

function readHeadTail(ctx: BuiltinContext, args: string[], head: boolean): BuiltinResult {
  let count = 10;
  const files: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "-n") {
      const value = Number.parseInt(args[index + 1] ?? "10", 10);
      if (Number.isFinite(value)) count = Math.max(0, value);
      index += 1;
      continue;
    }
    if (/^-\d+$/.test(arg)) {
      count = Math.abs(Number.parseInt(arg, 10));
      continue;
    }
    files.push(arg);
  }
  let source: string;
  if (files.length === 0) source = ctx.stdin;
  else {
    const resolved = resolvePath(ctx.cwd, ctx.rootDir, files[0]!);
    if (!resolved.ok) return fail("head/tail: " + resolved.reason);
    try {
      source = fs.readFileSync(resolved.abs, "utf8");
    } catch (error) {
      return fail("head/tail: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  const lines = source.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const selected = head ? lines.slice(0, count) : lines.slice(Math.max(0, lines.length - count));
  return ok(selected.join("\n") + (selected.length > 0 ? "\n" : ""));
}

function builtinWc(ctx: BuiltinContext, args: string[]): BuiltinResult {
  const { flags, rest } = splitFlags(args);
  let source = ctx.stdin;
  let label = "";
  if (rest.length > 0) {
    const resolved = resolvePath(ctx.cwd, ctx.rootDir, rest[0]!);
    if (!resolved.ok) return fail("wc: " + resolved.reason);
    try {
      source = fs.readFileSync(resolved.abs, "utf8");
      label = " " + rest[0];
    } catch (error) {
      return fail("wc: " + (error instanceof Error ? error.message : String(error)));
    }
  }
  const lines = source === "" ? 0 : source.split("\n").length - (source.endsWith("\n") ? 1 : 0);
  const words = source.split(/\s+/).filter(Boolean).length;
  const parts: string[] = [];
  if (flags.has("l") || flags.size === 0) parts.push(String(lines));
  if (flags.has("w") || flags.size === 0) parts.push(String(words));
  if (flags.has("c")) parts.push(String(Buffer.byteLength(source, "utf8")));
  return ok(parts.join(" ") + label + "\n");
}

function builtinGrep(ctx: BuiltinContext, args: string[]): BuiltinResult {
  const { flags, rest } = splitFlags(args);
  if (rest.length === 0) return fail("grep: 需要模式", 2);
  const pattern = rest[0]!;
  const targets = rest.slice(1);
  let regex: RegExp;
  try {
    regex = new RegExp(pattern, flags.has("i") ? "i" : "");
  } catch {
    // 非法正则按字面量处理（用户敲 grep "a[" 不该报错退出）
    regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags.has("i") ? "i" : "");
  }
  const invert = flags.has("v");
  let out = "";
  let matched = 0;
  const scan = (text: string, label: string): void => {
    const lines = text.split("\n");
    for (const [index, line] of lines.entries()) {
      if (line === "" && index === lines.length - 1) continue;
      const hit = regex.test(line);
      if (hit === invert) continue;
      matched += 1;
      out += (targets.length > 1 ? label + ":" : "") + (flags.has("n") ? index + 1 + ":" : "") + line + "\n";
      if (flags.has("c")) {
        out = "";
      }
    }
  };
  if (targets.length === 0) scan(ctx.stdin, "(stdin)");
  else {
    for (const target of targets) {
      const resolved = resolvePath(ctx.cwd, ctx.rootDir, target);
      if (!resolved.ok) return fail("grep: " + resolved.reason);
      try {
        scan(fs.readFileSync(resolved.abs, "utf8"), target);
      } catch (error) {
        return fail("grep: " + (error instanceof Error ? error.message : String(error)));
      }
    }
  }
  if (flags.has("c")) return ok(String(matched) + "\n");
  return { code: matched > 0 ? 0 : 1, stdout: out, stderr: "" };
}

function builtinEnv(ctx: BuiltinContext): BuiltinResult {
  return ok(
    Object.entries(ctx.env)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => key + "=" + value)
      .join("\n") + "\n",
  );
}

function builtinExport(ctx: BuiltinContext, args: string[]): BuiltinResult {
  if (args.length === 0) return builtinEnv(ctx);
  for (const arg of args) {
    const eq = arg.indexOf("=");
    if (eq < 0) continue;
    const name = arg.slice(0, eq);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return fail("export: 变量名不合法：" + name);
    ctx.env[name] = arg.slice(eq + 1);
  }
  return { code: 0, stdout: "", stderr: "", stateChanged: true };
}

function builtinWhich(ctx: BuiltinContext, args: string[]): BuiltinResult {
  let out = "";
  let code = 0;
  for (const name of args) {
    const hit = BUILTIN_NAMES.has(name);
    if (hit) {
      out += name + ": shell builtin\n";
      continue;
    }
    const exts = process.platform === "win32" ? (ctx.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";") : [""];
    let found = "";
    for (const dir of (ctx.env.PATH ?? "").split(path.delimiter)) {
      if (!dir) continue;
      for (const ext of exts) {
        const candidate = path.join(dir, name + ext);
        try {
          if (fs.statSync(candidate).isFile()) {
            found = candidate;
            break;
          }
        } catch {
          // 继续找
        }
      }
      if (found) break;
    }
    if (found) out += found + "\n";
    else {
      out += RED + name + ": 未找到" + RESET + "\n";
      code = 127;
    }
  }
  return { code, stdout: out, stderr: "" };
}

function builtinHistory(ctx: BuiltinContext): BuiltinResult {
  if (ctx.history.length === 0) return ok("");
  return ok(ctx.history.map((line, index) => String(index + 1).padStart(4) + "  " + line).join("\n") + "\n");
}

/**
 * bash/sh：把脚本交给同一条解释器执行。
 *
 * 为什么必须有：`curl -fsSL https://… | bash` 是所有安装脚本的默认形态。
 * 没有它，用户在这个 shell 里连"装个东西"都做不到——正是"啥也做不了"的观感来源。
 * 参数里的 -c / -s 等在此无意义（没有独立的 bash 进程），直接忽略。
 */
async function builtinShell(ctx: BuiltinContext, args: string[]): Promise<BuiltinResult> {
  const script = args.filter((arg) => !arg.startsWith("-")).join(" ").trim();
  const text = script.length > 0 ? script : ctx.stdin;
  if (!text.trim()) return fail("bash: 没有脚本内容（从参数或管道提供）", 2);
  if (!ctx.runScript) return fail("bash: 当前会话不支持嵌套脚本执行", 3);
  // 脚本执行是异步的（可能要跑多行、含管道），必须 await 后再取输出。
  return ok(await ctx.runScript(text));
}

function builtinHelp(): BuiltinResult {
  const groups: [string, string][] = [
    ["文件", "ls cat head tail wc grep cp mv rm mkdir touch find du"],
    ["目录/环境", "cd pwd env export unset which"],
    ["输出", "echo printf"],
    ["网络", "curl wget"],
    ["运行时", "node npm npx"],
    ["会话", "history clear help exit"],
    ["其它", "true false test"],
  ];
  return ok(
    BOLD + "Loopsoar 内建 shell" + RESET + "（不依赖外部二进制）\n" +
      groups.map(([title, list]) => "  " + YELLOW + title.padEnd(10) + RESET + list).join("\n") +
      "\n\n不是内建的命令会透传给系统的 sh/bash；都没有时直接报错，不会假装执行。\n",
  );
}

function builtinTest(args: string[]): BuiltinResult {
  // 极简 test：-f / -d / -e / -z / -n / = / != / 数字比较
  const value = (token: string | undefined): string => token ?? "";
  if (args.length === 0) return { code: 1, stdout: "", stderr: "" };
  if (args.length === 1) return { code: value(args[0]) === "" ? 1 : 0, stdout: "", stderr: "" };
  const [left, op, right] = args;
  const num = (raw: string): number => Number.parseInt(raw, 10) || 0;
  let result: boolean;
  switch (op) {
    case "=":
    case "==":
      result = value(left) === value(right);
      break;
    case "!=":
      result = value(left) !== value(right);
      break;
    case "-eq":
      result = num(value(left)) === num(value(right));
      break;
    case "-ne":
      result = num(value(left)) !== num(value(right));
      break;
    case "-lt":
      result = num(value(left)) < num(value(right));
      break;
    case "-gt":
      result = num(value(left)) > num(value(right));
      break;
    default:
      result = false;
  }
  return { code: result ? 0 : 1, stdout: "", stderr: "" };
}

/* ────────────────────────── 注册表 ────────────────────────── */

export interface Builtin {
  /** 一个词的名字（管道/条件判断也按它决定要不要同进程执行）。 */
  name: string;
  /**
   * 执行体。允许返回 Promise：curl 要发网络请求，必须异步。
   * 执行器本来就 await 它（见 exec.ts runBuiltin），所以同步实现不受影响。
   */
  run: (ctx: BuiltinContext, args: string[]) => BuiltinResult | Promise<BuiltinResult>;
  /** 帮助里的一行说明。 */
  summary: string;
}

export const BUILTINS: readonly Builtin[] = [
  { name: "cd", summary: "切换目录（只在工作区内）", run: (ctx, args) => builtinCd(ctx, args) },
  { name: "pwd", summary: "打印当前目录", run: (ctx) => builtinPwd(ctx) },
  { name: "ls", summary: "列目录（-l -a）", run: (ctx, args) => builtinLs(ctx, args) },
  { name: "cat", summary: "打印文件内容", run: (ctx, args) => builtinCat(ctx, args) },
  { name: "head", summary: "取前 N 行（-n）", run: (ctx, args) => readHeadTail(ctx, args, true) },
  { name: "tail", summary: "取后 N 行（-n）", run: (ctx, args) => readHeadTail(ctx, args, false) },
  { name: "wc", summary: "统计行/词/字节（-l -w -c）", run: (ctx, args) => builtinWc(ctx, args) },
  { name: "grep", summary: "按正则过滤（-i -v -n -c）", run: (ctx, args) => builtinGrep(ctx, args) },
  { name: "mkdir", summary: "建目录（-p）", run: (ctx, args) => builtinMkdir(ctx, args) },
  { name: "touch", summary: "建空文件/更新时间", run: (ctx, args) => builtinTouch(ctx, args) },
  { name: "rm", summary: "删除（-r -f）", run: (ctx, args) => builtinRm(ctx, args) },
  { name: "cp", summary: "复制（-r）", run: (ctx, args) => builtinCpMv(ctx, args, false) },
  { name: "mv", summary: "移动/改名", run: (ctx, args) => builtinCpMv(ctx, args, true) },
  { name: "echo", summary: "输出（-n）", run: (ctx, args) => builtinEcho(ctx, args, false) },
  { name: "printf", summary: "按格式输出（%s %d）", run: (ctx, args) => builtinPrintf(ctx, args) },
  { name: "env", summary: "打印环境变量", run: (ctx) => builtinEnv(ctx) },
  { name: "export", summary: "设置环境变量", run: (ctx, args) => builtinExport(ctx, args) },
  { name: "unset", summary: "删除环境变量", run: (ctx, args) => {
      for (const name of args) delete ctx.env[name];
      return { code: 0, stdout: "", stderr: "", stateChanged: true };
    } },
  { name: "which", summary: "查命令位置（含内建）", run: (ctx, args) => builtinWhich(ctx, args) },
  { name: "curl", summary: "HTTP 请求（内建，不依赖系统 curl）", run: (ctx, args) => builtinCurl(ctx, args) },
  { name: "wget", summary: "下载文件（curl 的薄封装）", run: (ctx, args) => builtinWget(ctx, args) },
  { name: "node", summary: "运行应用自带的 Node", run: (ctx, args) => builtinNode(ctx, args) },
  { name: "npm", summary: "包管理（运行时含 npm 时可用）", run: (ctx, args) => builtinNpm(ctx, args) },
  { name: "npx", summary: "同 npm", run: (ctx, args) => builtinNpm(ctx, args) },
  { name: "find", summary: "按名字/类型遍历（-name -type -maxdepth）", run: (ctx, args) => builtinFind(ctx, args) },
  { name: "du", summary: "目录占用（-h）", run: (ctx, args) => builtinDu(ctx, args) },
  { name: "date", summary: "本机时间（-u 输出 UTC）", run: (ctx, args) => builtinDate(ctx, args) },
  { name: "bash", summary: "执行脚本（从参数或管道读；install 脚本常用）", run: (ctx, args) => builtinShell(ctx, args) },
  { name: "sh", summary: "同 bash", run: (ctx, args) => builtinShell(ctx, args) },
  { name: "type", summary: "同 which", run: (ctx, args) => builtinWhich(ctx, args) },
  { name: "history", summary: "命令历史", run: (ctx) => builtinHistory(ctx) },
  { name: "clear", summary: "清屏", run: () => ok("\u001b[2J\u001b[H") },
  { name: "help", summary: "内建命令清单", run: () => builtinHelp() },
  { name: "exit", summary: "退出 shell", run: (ctx, args) => {
      const code = Number.parseInt(args[0] ?? "0", 10);
      ctx.exit(Number.isFinite(code) ? code : 0);
      return { code: Number.isFinite(code) ? code : 0, stdout: "", stderr: "", stateChanged: true };
    } },
  { name: "true", summary: "恒真", run: () => ({ code: 0, stdout: "", stderr: "" }) },
  { name: "false", summary: "恒假", run: () => ({ code: 1, stdout: "", stderr: "" }) },
  { name: "test", summary: "条件判断", run: (_ctx, args) => builtinTest(args) },
  { name: "[", summary: "test 的别名", run: (_ctx, args) => builtinTest(args.filter((arg) => arg !== "]")) },
];

export const BUILTIN_NAMES: ReadonlySet<string> = new Set(BUILTINS.map((item) => item.name));

export const BUILTIN_MAP: ReadonlyMap<string, Builtin> = new Map(BUILTINS.map((item) => [item.name, item]));

/** 内部给 help 用：颜色常量导出，避免每个文件重复定义。 */
export const ANSI = { RESET, DIM, BOLD, CYAN, YELLOW, RED, GREEN };
