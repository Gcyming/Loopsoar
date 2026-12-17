/**
 * coreutils 的纯 TypeScript 实现（lsh 的「自带工具集」）。
 *
 * 为什么必须有：上一版直接依赖 PATH 里的 ls/grep/sed/awk —— 在没装 Git Bash 的 Windows 上
 * 这些一个都没有，等于「bash 能跑但什么都干不了」。用报错掩饰不足是不可接受的，
 * 所以这里把它们实现出来：Node 的 fs + 字符串处理足够覆盖这些命令的常用语义。
 *
 * 与 GNU coreutils 的差异（有意）：
 *   · 只支持最常用选项（-l -a -n -r -i -v -c -E -F -d …），不追求全参数兼容；
 *   · 输出在保持语义的前提下简化（例如 `ls -l` 的权限列只给 rw 位）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Builtin, BuiltinIo, BuiltinResult } from "./types.js";

const ok = (out = ""): BuiltinResult => ({ out, code: 0 });
const bad = (err: string, code = 1): BuiltinResult => ({ err, code });

/** 统一解析相对路径。 */
function resolve(p: string, io: BuiltinIo): string {
  if (!p) return io.state.cwd;
  const expanded = p === "~" ? (io.state.env.HOME ?? io.state.cwd) : p;
  return path.isAbsolute(expanded) ? path.normalize(expanded) : path.resolve(io.state.cwd, expanded);
}

/** 读文件或 stdin（`-` 或没有文件名时读 stdin）。 */
function readInput(files: string[], io: BuiltinIo): { text: string; err: string } {
  if (files.length === 0 || (files.length === 1 && files[0] === "-")) return { text: io.stdin, err: "" };
  let text = "";
  let err = "";
  for (const file of files) {
    if (file === "-") {
      text += io.stdin;
      continue;
    }
    try {
      const full = resolve(file, io);
      const buffer = fs.readFileSync(full);
      if (buffer.includes(0)) {
        err += "lsh: " + file + ": 二进制文件，已跳过\n";
        continue;
      }
      text += buffer.toString("utf8");
    } catch (error) {
      err += "lsh: " + file + ": " + ((error as NodeJS.ErrnoException).code ?? "读取失败") + "\n";
    }
  }
  return { text, err };
}

function splitLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/* ───────────────────────── 文件命令 ───────────────────────── */

const ls: Builtin = (args, io) => {
  const all = args.some((arg) => /^-[a-zA-Z]*a/.test(arg));
  const long = args.some((arg) => /^-[a-zA-Z]*l/.test(arg));
  const reverse = args.some((arg) => /^-[a-zA-Z]*r/.test(arg));
  const targets = args.filter((arg) => !arg.startsWith("-"));
  const list = targets.length ? targets : ["."];
  let out = "";
  for (const target of list) {
    const full = resolve(target, io);
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(full, { withFileTypes: true });
    } catch {
      // 不是目录：直接当作单个文件输出
      try {
        fs.statSync(full);
        out += target + "\n";
        continue;
      } catch {
        return bad("ls: 无法访问 " + target + "\n", 2);
      }
    }
    const filtered = entries.filter((entry) => all || !entry.name.startsWith("."));
    const rows = (reverse ? filtered.reverse() : filtered).sort((a, b) => a.name.localeCompare(b.name));
    if (long) {
      for (const entry of rows) {
        let size = 0;
        try {
          size = fs.statSync(path.join(full, entry.name)).size;
        } catch {
          size = 0;
        }
        out += (entry.isDirectory() ? "d" : "-") + "rw- " + String(size).padStart(10) + "  " + entry.name + (entry.isDirectory() ? "/" : "") + "\n";
      }
      continue;
    }
    out += rows.map((entry) => entry.name + (entry.isDirectory() ? "/" : "")).join("  ") + (rows.length ? "\n" : "");
  }
  return ok(out);
};

const cat: Builtin = (args, io) => {
  const files = args.filter((arg) => !arg.startsWith("-"));
  const numbered = args.some((arg) => /^-[a-zA-Z]*n/.test(arg));
  const { text, err } = readInput(files, io);
  if (!numbered) return { out: text, err, code: err ? 1 : 0 };
  return { out: splitLines(text).map((line, index) => String(index + 1).padStart(6) + "  " + line).join("\n") + "\n", err, code: err ? 1 : 0 };
};

/** `-n N` / `-nN` / `-N` / `-c N` / `-cN` 的通用解析（head/tail 共用）。 */
function parseCountArgs(args: string[], flags: { count?: number; bytes?: number; files: string[]; follow?: boolean }): void {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    const short = /^-([nc])(\d+)?$/.exec(arg);
    if (short) {
      const value = short[2] !== undefined ? Number(short[2]) : Number(args[i + 1]);
      if (short[2] === undefined) i += 1;
      if (Number.isFinite(value)) {
        if (short[1] === "c") flags.bytes = value;
        else flags.count = value;
      }
      continue;
    }
    if (/^-\d+$/.test(arg)) {
      flags.count = Number(arg.slice(1));
      continue;
    }
    if (arg === "-f") {
      flags.follow = true;
      continue;
    }
    // -q / -v / --silent 之类无参开关：不能当成文件名
    if (arg.startsWith("-")) continue;
    flags.files.push(arg);
  }
}

const head: Builtin = (args, io) => {
  const flags: { count?: number; bytes?: number; files: string[] } = { files: [] };
  parseCountArgs(args, flags);
  const { text, err } = readInput(flags.files, io);
  if (flags.bytes !== undefined) {
    // -c N：按字节截取（多字节字符可能被截断，与 GNU head 行为一致）
    return { out: Buffer.from(text, "utf8").subarray(0, flags.bytes).toString("utf8"), err, code: err ? 1 : 0 };
  }
  const count = flags.count ?? 10;
  return { out: splitLines(text).slice(0, count).join("\n") + (text ? "\n" : ""), err, code: err ? 1 : 0 };
};

const tail: Builtin = (args, io) => {
  const flags: { count?: number; bytes?: number; files: string[]; follow?: boolean } = { files: [] };
  parseCountArgs(args, flags);
  const { text, err } = readInput(flags.files, io);
  if (flags.bytes !== undefined) {
    const buffer = Buffer.from(text, "utf8");
    return { out: buffer.subarray(Math.max(0, buffer.length - flags.bytes)).toString("utf8"), err, code: err ? 1 : 0 };
  }
  const body = splitLines(text).slice(-(flags.count ?? 10)).join("\n");
  void flags.follow;
  return { out: body + (text ? "\n" : ""), err, code: err ? 1 : 0 };
};

const wc: Builtin = (args, io) => {
  const files = args.filter((arg) => !arg.startsWith("-"));
  const onlyLines = args.some((arg) => /^-[a-zA-Z]*l/.test(arg));
  const { text, err } = readInput(files, io);
  const lines = splitLines(text).length;
  const words = text.split(/\s+/).filter(Boolean).length;
  const bytes = Buffer.byteLength(text, "utf8");
  const label = files.length ? " " + files.join(" ") : "";
  if (onlyLines) return { out: String(lines).padStart(8) + label + "\n", err, code: err ? 1 : 0 };
  return { out: [lines, words, bytes].map((value) => String(value).padStart(8)).join("") + label + "\n", err, code: err ? 1 : 0 };
};

const mkdir: Builtin = (args, io) => {
  const parents = args.some((arg) => /^-[a-zA-Z]*p/.test(arg));
  const targets = args.filter((arg) => !arg.startsWith("-"));
  let err = "";
  let code = 0;
  for (const target of targets) {
    try {
      fs.mkdirSync(resolve(target, io), { recursive: parents });
    } catch (error) {
      const e = error as NodeJS.ErrnoException;
      err += "mkdir: " + target + ": " + (e.code === "ENOENT" ? "父目录不存在（需要 -p）" : e.code ?? "失败") + "\n";
      code = 1;
    }
  }
  return { err, code };
};

const rm: Builtin = (args, io) => {
  const recursive = args.some((arg) => /^-[a-zA-Z]*[rR]/.test(arg));
  const targets = args.filter((arg) => !arg.startsWith("-"));
  if (targets.length === 0) return bad("rm: 需要目标\n", 2);
  let err = "";
  let code = 0;
  for (const target of targets) {
    const full = resolve(target, io);
    const relative = path.relative(full, io.state.cwd);
    if (full === io.state.cwd || (relative && !relative.startsWith(".."))) {
      err += "rm: 拒绝删除当前工作目录或其祖先：" + target + "\n";
      code = 1;
      continue;
    }
    try {
      fs.rmSync(full, { recursive });
    } catch (error) {
      const e = error as NodeJS.ErrnoException;
      err += "rm: " + target + ": " + (e.code === "EISDIR" || e.code === "EPERM" ? "是目录（需要 -r）" : e.code ?? "失败") + "\n";
      code = 1;
    }
  }
  return { err, code };
};

const cpMv = (move: boolean): Builtin => (args, io) => {
  const name = move ? "mv" : "cp";
  const targets = args.filter((arg) => !arg.startsWith("-"));
  if (targets.length < 2) return bad(name + ": 需要源和目标\n", 2);
  const dest = resolve(targets[targets.length - 1], io);
  const sources = targets.slice(0, -1);
  let destIsDir = false;
  try {
    destIsDir = fs.statSync(dest).isDirectory();
  } catch {
    destIsDir = false;
  }
  if (sources.length > 1 && !destIsDir) return bad(name + ": 目标必须是已存在的目录\n", 2);
  let err = "";
  let code = 0;
  for (const source of sources) {
    const from = resolve(source, io);
    const to = destIsDir ? path.join(dest, path.basename(from)) : dest;
    try {
      if (move) fs.renameSync(from, to);
      else fs.cpSync(from, to, { recursive: true });
    } catch (error) {
      err += name + ": " + source + ": " + ((error as NodeJS.ErrnoException).code ?? "失败") + "\n";
      code = 1;
    }
  }
  return { err, code };
};

const touch: Builtin = (args, io) => {
  const targets = args.filter((arg) => !arg.startsWith("-"));
  let err = "";
  let code = 0;
  for (const target of targets) {
    const full = resolve(target, io);
    try {
      if (fs.existsSync(full)) {
        const now = new Date();
        fs.utimesSync(full, now, now);
      } else fs.writeFileSync(full, "");
    } catch (error) {
      err += "touch: " + target + ": " + ((error as NodeJS.ErrnoException).code ?? "失败") + "\n";
      code = 1;
    }
  }
  return { err, code };
};

const basename: Builtin = (args) => {
  const target = args[0] ?? "";
  const suffix = args[1];
  let base = path.basename(target);
  if (suffix && base.endsWith(suffix)) base = base.slice(0, -suffix.length);
  return ok(base + "\n");
};

const dirname: Builtin = (args) => ok((args[0] ? path.dirname(args[0]) : ".") + "\n");

const realpath: Builtin = (args, io) => {
  try {
    return ok(fs.realpathSync(resolve(args[0] ?? ".", io)) + "\n");
  } catch {
    return bad("realpath: 路径不存在\n", 1);
  }
};

const stat: Builtin = (args, io) => {
  const target = args.filter((arg) => !arg.startsWith("-"))[0];
  if (!target) return bad("stat: 需要文件\n", 2);
  try {
    const s = fs.statSync(resolve(target, io));
    return ok(
      [
        "  文件: " + target,
        "  大小: " + s.size + "	块: " + Math.ceil(s.size / 512),
        "  类型: " + (s.isDirectory() ? "目录" : "普通文件"),
        "修改时间: " + s.mtime.toISOString(),
        "",
      ].join("\n"),
    );
  } catch (error) {
    return bad("stat: " + target + ": " + ((error as NodeJS.ErrnoException).code ?? "失败") + "\n", 1);
  }
};

/**
 * 哈希与编码类命令（sha256sum / md5sum / sha1sum / base64）。
 *
 * 为什么必须内建：Windows 上 `sha256sum` / `base64` 属于 Git Bash 附带的工具，
 * 用户机器上不一定有；而校验文件、给接口算签名是脚本里的常见步骤。
 * 用 node:crypto 实现，零外部依赖，行为与 GNU 版对齐（`hash  filename`，stdin 用 `-`）。
 */
function hashSum(algorithm: string) {
  return ((args: string[], io: BuiltinIo) => {
    const binary = args.includes("-b");
    const files = args.filter((arg) => !arg.startsWith("-"));
    const targets = files.length ? files : ["-"];
    const out: string[] = [];
    for (const target of targets) {
      let data: Buffer;
      let label = target;
      if (target === "-") {
        data = Buffer.from(io.stdin, "utf8");
        label = "-";
      } else {
        try {
          data = fs.readFileSync(resolve(target, io));
        } catch (error) {
          return bad(`${algorithm}: ${target}: ${(error as NodeJS.ErrnoException).code ?? "读取失败"}\n`, 1);
        }
      }
      const digest = crypto.createHash(algorithm).update(data).digest("hex");
      // GNU 默认 `hash  name`（两个空格）；-b 时是 `hash *name`
      out.push(digest + (binary ? " *" : "  ") + label);
    }
    return ok(out.join("\n") + "\n");
  }) as Builtin;
}

/**
 * base64：默认编码，`-d` 解码。
 *
 * 换行策略对齐 GNU：编码结果每 76 字符折行（短输入就是一行），解码忽略空白。
 */
const base64: Builtin = (args, io) => {
  const decode = args.includes("-d") || args.includes("--decode");
  const files = args.filter((arg) => !arg.startsWith("-"));
  const targets = files.length ? files : ["-"];
  const out: string[] = [];
  for (const target of targets) {
    let data: Buffer;
    if (target === "-") data = Buffer.from(io.stdin, "utf8");
    else {
      try {
        data = fs.readFileSync(resolve(target, io));
      } catch (error) {
        return bad(`base64: ${target}: ${(error as NodeJS.ErrnoException).code ?? "读取失败"}\n`, 1);
      }
    }
    if (decode) {
      try {
        out.push(Buffer.from(data.toString("utf8").replace(/\s+/g, ""), "base64").toString("utf8"));
      } catch {
        return bad("base64: 输入不是合法的 base64\n", 1);
      }
    } else {
      out.push(data.toString("base64").replace(/(.{76})/g, "$1\n").replace(/\n$/, ""));
    }
  }
  return ok(out.join("\n") + "\n");
};

export const FILE_COMMANDS: Record<string, Builtin> = {
  ls,
  cat,
  head,
  tail,
  wc,
  mkdir,
  rmdir: (args, io) => {
    let err = "";
    for (const target of args.filter((arg) => !arg.startsWith("-"))) {
      try {
        fs.rmdirSync(resolve(target, io));
      } catch (error) {
        err += "rmdir: " + target + ": " + ((error as NodeJS.ErrnoException).code ?? "失败") + "\n";
      }
    }
    return { err, code: err ? 1 : 0 };
  },
  rm,
  cp: cpMv(false),
  mv: cpMv(true),
  touch,
  basename,
  dirname,
  realpath,
  stat,
};

/* ───────────────────────── 文本命令 ───────────────────────── */

const grep: Builtin = (args, io) => {
  let pattern = "";
  const files: string[] = [];
  let ignoreCase = false;
  let invert = false;
  let showLine = false;
  let countOnly = false;
  let listOnly = false;
  let recursive = false;
  let fixed = false;
  /**
   * `-q` 静默模式：匹配到就返回 0，**不输出任何内容**。
   *
   * 为什么必须支持：`grep -q` 是 shell 脚本里最常见的「判存在」写法
   * （`if echo x | grep -q foo; then ...`）。不支持时匹配行会被打到 stdout，
   * 于是 `echo $$ | grep -qE '^[0-9]+$'` 会多输出一行 PID —— 看上去像 shell 把变量重复展开了，
   * 实际是 grep 没静默（探针 special-dollar / special-random / util-env 全栽在这里）。
   */
  let quiet = false;
  for (const arg of args) {
    if (arg === "--") continue;
    if (arg.startsWith("-") && arg.length > 1) {
      if (arg.includes("i")) ignoreCase = true;
      if (arg.includes("v")) invert = true;
      if (arg.includes("n")) showLine = true;
      if (arg.includes("c")) countOnly = true;
      if (arg.includes("l")) listOnly = true;
      if (arg.includes("q")) quiet = true;
      if (arg.includes("r") || arg.includes("R")) recursive = true;
      if (arg.includes("F")) fixed = true;
      continue;
    }
    if (!pattern) {
      pattern = arg;
      continue;
    }
    files.push(arg);
  }
  if (!pattern) return bad("grep: 需要模式\n", 2);
  const regex = fixed ? new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), ignoreCase ? "i" : "") : new RegExp(pattern, ignoreCase ? "i" : "");

  const walk = (target: string, display: string, acc: string[]): void => {
    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      acc.push("grep: " + display + ": 无法访问\n");
      return;
    }
    if (stat.isDirectory()) {
      if (!recursive) {
        acc.push("grep: " + display + ": 是目录（递归需要 -r）\n");
        return;
      }
      let entries: string[] = [];
      try {
        entries = fs.readdirSync(target);
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry === "node_modules" || entry === ".git") continue;
        walk(path.join(target, entry), path.join(display, entry), acc);
      }
      return;
    }
    let text = "";
    try {
      text = fs.readFileSync(target, "utf8");
    } catch {
      acc.push("grep: " + display + ": 读取失败\n");
      return;
    }
    const lines = splitLines(text);
    let matched = 0;
    lines.forEach((line, index) => {
      const hit = regex.test(line);
      if (hit === invert) return;
      matched += 1;
      if (listOnly || countOnly) return;
      const prefix = files.length > 1 || recursive ? display + ":" : "";
      acc.push(prefix + (showLine ? String(index + 1) + ":" : "") + line + "\n");
    });
    if (listOnly && matched > 0) acc.push(display + "\n");
    else if (countOnly) acc.push((files.length > 1 || recursive ? display + ":" : "") + matched + "\n");
  };

  const targets = files.length ? files : ["-"];
  const acc: string[] = [];
  let code = 1;
  for (const target of targets) {
    if (target === "-") {
      const lines = splitLines(io.stdin);
      lines.forEach((line, index) => {
        const hit = regex.test(line);
        if (hit === invert) return;
        code = 0;
        // -q：只置退出码，一行都不输出
        if (!quiet) acc.push((showLine ? String(index + 1) + ":" : "") + line + "\n");
      });
      continue;
    }
    const before = acc.length;
    walk(resolve(target, io), target, acc);
    if (acc.length > before && !acc.slice(before).some((line) => line.startsWith("grep: "))) code = 0;
  }
  return { out: quiet ? "" : acc.join(""), code };
};

const sed: Builtin = (args, io) => {
  const scripts: string[] = [];
  const files: string[] = [];
  let quiet = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "-n") {
      quiet = true;
      continue;
    }
    if (arg === "-e" && args[i + 1]) {
      scripts.push(args[i + 1]);
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    if (scripts.length === 0 && /^[0-9$/,{}!sdpq=]|^s/.test(arg)) {
      scripts.push(arg);
      continue;
    }
    files.push(arg);
  }
  if (scripts.length === 0) return bad("sed: 需要脚本\n", 2);
  const { text, err } = readInput(files, io);
  let lines = splitLines(text);
  let deleted = new Set<number>();
  const printedExtra: string[] = [];
  for (const script of scripts) {
    // s/pattern/replacement/[gi]
    const subst = /^s(.)(.*?)\1(.*?)\1([gi]*)$/.exec(script);
    if (subst) {
      const [, , pattern, replacement, flags] = subst;
      const regex = new RegExp(pattern, flags.includes("g") ? "gi" : "i");
      lines = lines.map((line) => line.replace(regex, replacement.replace(/&/g, "$&")));
      continue;
    }
    // 行范围删除/打印：1,3d / 2p / $d
    const range = /^(\d+|\$)?(?:,(\d+|\$))?([dp])$/.exec(script);
    if (range) {
      const from = range[1] === "$" ? lines.length : Number(range[1] ?? 1);
      const to = range[2] === "$" ? lines.length : Number(range[2] ?? range[1] ?? 1);
      for (let line = from; line <= to; line += 1) {
        if (line >= 1 && line <= lines.length) {
          if (range[3] === "d") deleted.add(line);
          else printedExtra.push(lines[line - 1]);
        }
      }
      continue;
    }
    // 默认：把裸字符串当 s 的省略形式不支持，直接忽略（不阻断脚本）
  }
  const kept = lines.filter((_line, index) => !deleted.has(index + 1));
  const body = quiet ? printedExtra.join("\n") : [...kept, ...printedExtra].join("\n");
  return { out: (body ? body : "") + (kept.length || printedExtra.length ? "\n" : ""), err, code: err ? 1 : 0 };
};

const awk: Builtin = (args, io) => {
  let fieldSep = /\s+/;
  const files: string[] = [];
  let program = "";
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "-F" && args[i + 1]) {
      fieldSep = new RegExp(args[i + 1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      i += 1;
      continue;
    }
    if (arg.startsWith("-F") && arg.length > 2) {
      fieldSep = new RegExp(arg.slice(2).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      continue;
    }
    if (arg.startsWith("-")) continue;
    if (!program) {
      program = arg;
      continue;
    }
    files.push(arg);
  }
  if (!program) return bad("awk: 需要程序\n", 2);
  const { text, err } = readInput(files, io);
  const lines = splitLines(text);
  const out: string[] = [];
  // 只支持 `{print ...}` 与前置模式（$n、NR、NF、字符串常量）
  const bodyMatch = /\{([\s\S]*)\}/.exec(program);
  const condition = program.slice(0, bodyMatch?.index ?? program.length).trim();
  const body = bodyMatch ? bodyMatch[1] : program;
  const statements = body.split(";").map((item) => item.trim()).filter(Boolean);
  lines.forEach((line, index) => {
    const fields = line.split(fieldSep).filter((field) => field !== "");
    const vars: Record<string, string> = {
      NR: String(index + 1),
      NF: String(fields.length),
      FS: fieldSep.source,
      "0": line,
    };
    if (condition) {
      // 只支持最常见的三种模式，**不用 eval**（那会把用户输入当代码执行）：
      //   · /正则/   · 裸字符串（子串匹配）   · $N 与数字的比较（== != < <= > >=）
      const asRegex = /^\/(.*)\/([a-z]*)$/.exec(condition);
      if (asRegex) {
        let hit = false;
        try {
          hit = new RegExp(asRegex[1], asRegex[2]).test(line);
        } catch {
          hit = line.includes(asRegex[1]);
        }
        if (!hit) return;
      } else {
        const compare = /^\s*(\$\d+|NR|NF)\s*(==|!=|<=|>=|<|>)\s*(\$\d+|NR|NF|-?\d+)\s*$/.exec(condition);
        if (compare) {
          const valueOf = (token: string): number => {
            if (token === "NR") return index + 1;
            if (token === "NF") return fields.length;
            if (/^\$\d+$/.test(token)) return Number(fields[Number(token.slice(1)) - 1] ?? 0);
            return Number(token);
          };
          const left = valueOf(compare[1]);
          const right = valueOf(compare[3]);
          const okCompare =
            compare[2] === "==" ? left === right
            : compare[2] === "!=" ? left !== right
            : compare[2] === "<" ? left < right
            : compare[2] === "<=" ? left <= right
            : compare[2] === ">" ? left > right
            : left >= right;
          if (!okCompare) return;
        } else if (!line.includes(condition)) return;
      }
    }
    for (const statement of statements) {
      const printMatch = /^print\s+(.*)$/.exec(statement);
      if (!printMatch) continue;
      const parts = printMatch[1].split(",").map((item) => item.trim());
      out.push(
        parts
          .map((part) => {
            if (part === "") return "";
            const field = /^\$([0-9]+)$/.exec(part);
            if (field) return fields[Number(field[1]) - 1] ?? "";
            if (vars[part] !== undefined) return vars[part];
            const literal = /^"(.*)"$/.exec(part) ?? /^'(.*)'$/.exec(part);
            if (literal) return literal[1];
            return part;
          })
          .join(" "),
      );
    }
  });
  return { out: out.join("\n") + (out.length ? "\n" : ""), err, code: err ? 1 : 0 };
};

const find: Builtin = (args, io) => {
  const roots: string[] = [];
  let namePattern: string | null = null;
  let typeFilter: "f" | "d" | null = null;
  let maxDepth = Number.POSITIVE_INFINITY;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "-name" && args[i + 1]) {
      namePattern = args[i + 1];
      i += 1;
      continue;
    }
    if (arg === "-type" && args[i + 1]) {
      typeFilter = args[i + 1] === "d" ? "d" : "f";
      i += 1;
      continue;
    }
    if (arg === "-maxdepth" && args[i + 1]) {
      maxDepth = Number(args[i + 1]) || maxDepth;
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) continue;
    roots.push(arg);
  }
  if (roots.length === 0) roots.push(".");
  const regex = namePattern
    ? new RegExp("^" + namePattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i")
    : null;
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      const full = path.join(dir, entry.name);
      const shown = path.join(shownRoot(dir), entry.name);
      const matchesName = !regex || regex.test(entry.name);
      const matchesType = !typeFilter || (typeFilter === "d" ? entry.isDirectory() : entry.isFile());
      if (matchesName && matchesType) out.push(shown);
      if (entry.isDirectory()) walk(full, depth + 1);
    }
  };
  let currentRoot = "";
  const shownRoot = (dir: string): string => dir.replace(currentRoot, roots[0] ?? ".");
  for (const root of roots) {
    const full = resolve(root, io);
    currentRoot = full;
    walk(full, 1);
  }
  return ok(out.join("\n") + (out.length ? "\n" : ""));
};

/**
 * `xargs`：把 stdin 的条目作为参数追加到命令后面。
 *
 * 旧实现把 `-n1` 当成命令名的一部分（`printf 'a\nb\n' | xargs -n1 echo` 输出 `-n1 echo a b`）：
 * 只认 `-n <数字>` 的空格写法，不认 `-n1` 连写；也不认 `-0`/`--null`、`-d`、`-t`。
 * 脚本里 `-n1`/`-I{}` 是最常见的两种，必须支持连写。
 */
const xargs: Builtin = async (args, io) => {
  const rest = [...args];
  let perLine = 0;
  let replaceToken = "";
  let nullDelimited = false;
  const command: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    // -n1 / -n 1 / --max-args=1
    const batched = /^--?n(?:=|(\d+))?(\d*)$/.exec(arg.replace(/^-n$/, "-n"));
    if (arg === "-n" || arg === "--max-args") {
      perLine = Number(rest[i + 1]) || 0;
      i += 1;
      continue;
    }
    if (/^-[a-zA-Z]*n\d+$/.test(arg) || /^--max-args=\d+$/.test(arg)) {
      const value = /^--max-args=(\d+)$/.exec(arg)?.[1] ?? arg.replace(/^-[a-zA-Z]*n/, "");
      perLine = Number(value) || 0;
      continue;
    }
    void batched;
    // -I{} / -I {} / --replace
    if (arg === "-I") {
      replaceToken = rest[i + 1] ?? "{}";
      i += 1;
      continue;
    }
    if (arg.startsWith("-I") && arg.length > 2) {
      replaceToken = arg.slice(2);
      continue;
    }
    if (arg === "-0" || arg === "--null") {
      nullDelimited = true;
      continue;
    }
    if (arg === "-t" || arg === "--verbose") continue;
    if (arg === "-r" || arg === "--no-run-if-empty") continue;
    command.push(arg);
  }
  const items = nullDelimited
    ? io.stdin.split("\0").filter(Boolean)
    : io.stdin.split(/\s+/).filter(Boolean);
  if (items.length === 0) return ok();
  const base = command.length ? command : ["echo"];
  const batches: string[][] = [];
  if (replaceToken) {
    for (const item of items) batches.push(base.map((token) => token.split(replaceToken).join(item)));
  } else if (perLine > 0) {
    for (let i = 0; i < items.length; i += perLine) batches.push([...base, ...items.slice(i, i + perLine)]);
  } else batches.push([...base, ...items]);
  /**
   * 真的执行拼出来的命令（xargs 的本职）。
   * 没有执行器（例如纯单测里直接调用内建）才退化为打印，并在文案上说明，不假装成功。
   */
  if (io.run) {
    let out = "";
    let code = 0;
    for (const batch of batches) {
      const result = await io.run(batch);
      out += result.out;
      if (result.code !== 0) code = result.code;
    }
    return { out, code };
  }
  return ok(batches.map((batch) => batch.join(" ")).join("\n") + "\n");
};

const sort: Builtin = (args, io) => {
  const files = args.filter((arg) => !arg.startsWith("-"));
  const numeric = args.some((arg) => /^-[a-zA-Z]*n/.test(arg));
  const reverse = args.some((arg) => /^-[a-zA-Z]*r/.test(arg));
  const unique = args.some((arg) => /^-[a-zA-Z]*u/.test(arg));
  const { text, err } = readInput(files, io);
  let lines = splitLines(text);
  lines.sort((a, b) => (numeric ? Number(a) - Number(b) : a.localeCompare(b)));
  if (reverse) lines.reverse();
  if (unique) lines = lines.filter((line, index) => index === 0 || line !== lines[index - 1]);
  return { out: lines.join("\n") + (lines.length ? "\n" : ""), err, code: err ? 1 : 0 };
};

const uniq: Builtin = (args, io) => {
  const files = args.filter((arg) => !arg.startsWith("-"));
  const count = args.some((arg) => /^-[a-zA-Z]*c/.test(arg));
  const onlyDup = args.some((arg) => /^-[a-zA-Z]*d/.test(arg));
  const onlyUnique = args.some((arg) => /^-[a-zA-Z]*u/.test(arg));
  const { text, err } = readInput(files, io);
  const lines = splitLines(text);
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    let repeat = 1;
    while (index + repeat < lines.length && lines[index + repeat] === lines[index]) repeat += 1;
    const line = lines[index];
    const keep = onlyDup ? repeat > 1 : onlyUnique ? repeat === 1 : true;
    if (keep) out.push((count ? String(repeat).padStart(7) + "  " : "") + line);
    index += repeat;
  }
  return { out: out.join("\n") + (out.length ? "\n" : ""), err, code: err ? 1 : 0 };
};

const cut: Builtin = (args, io) => {
  let delimiter = "\t";
  let fieldsText = "";
  let charsText = "";
  const files: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if ((arg === "-d" || arg.startsWith("-d")) && i + 1 <= args.length) {
      delimiter = arg.length > 2 ? arg.slice(2) : (args[++i] ?? "\t");
      continue;
    }
    if ((arg === "-f" || arg.startsWith("-f")) && i + 1 <= args.length) {
      fieldsText = arg.length > 2 ? arg.slice(2) : (args[++i] ?? "");
      continue;
    }
    if ((arg === "-c" || arg.startsWith("-c")) && i + 1 <= args.length) {
      charsText = arg.length > 2 ? arg.slice(2) : (args[++i] ?? "");
      continue;
    }
    if (!arg.startsWith("-")) files.push(arg);
  }
  const parseSpec = (spec: string): number[] => {
    const out: number[] = [];
    for (const part of spec.split(",")) {
      const range = /^(\d+)-(\d+)?$/.exec(part);
      if (range) {
        const from = Number(range[1]);
        const to = range[2] ? Number(range[2]) : from;
        for (let value = from; value <= to; value += 1) out.push(value);
        continue;
      }
      if (/^\d+$/.test(part)) out.push(Number(part));
    }
    return out;
  };
  const { text, err } = readInput(files, io);
  const lines = splitLines(text);
  let out: string[];
  if (charsText) {
    const indices = parseSpec(charsText).map((value) => value - 1);
    out = lines.map((line) => indices.map((index) => line[index] ?? "").join(""));
  } else {
    const indices = parseSpec(fieldsText || "1").map((value) => value - 1);
    out = lines.map((line) => indices.map((index) => line.split(delimiter)[index] ?? "").join(delimiter));
  }
  return { out: out.join("\n") + (out.length ? "\n" : ""), err, code: err ? 1 : 0 };
};

/**
 * `tr` 的字符集展开。
 *
 * 三类输入都要认，否则 tr 在脚本里基本不可用（探针 util-tr-class / util-sort-u / util-head-n）：
 *   · C 风格转义：`\n` `\t` `\\` —— `tr '\n' ' '` 是最常见的「把换行变空格」写法，
 *     不解析就会去找字面上的反斜杠和 n；
 *   · POSIX 字符类：`[:lower:]` → a-z、`[:upper:]` → A-Z、`[:digit:]` / `[:space:]` / `[:alpha:]`；
 *   · 区间：`a-z`（已有的逐字符判断保留，但要先处理上面两类，否则 `a-z` 里混类会错位）。
 */
const TR_CLASSES: Record<string, string> = {
  lower: "abcdefghijklmnopqrstuvwxyz",
  upper: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  digit: "0123456789",
  alpha: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ",
  alnum: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
  space: " \t\n\r\v\f",
  blank: " \t",
  punct: "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~",
};

function expandTrSet(set: string): string {
  let out = "";
  let i = 0;
  while (i < set.length) {
    // POSIX 字符类 [:lower:]
    const classMatch = /^\[:(\w+):\]/.exec(set.slice(i));
    if (classMatch) {
      const name = classMatch[1]!;
      out += TR_CLASSES[name] ?? classMatch[0];
      i += classMatch[0].length;
      continue;
    }
    // C 风格转义
    if (set[i] === "\\" && i + 1 < set.length) {
      const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "0": "\0", a: "\x07", b: "\b", f: "\f", v: "\v" };
      out += map[set[i + 1]!] ?? set[i + 1]!;
      i += 2;
      continue;
    }
    // 区间 a-z
    if (set[i + 1] === "-" && set[i + 2] && i + 2 < set.length) {
      const from = set.charCodeAt(i);
      const to = set.charCodeAt(i + 2);
      for (let code = from; code <= to; code += 1) out += String.fromCharCode(code);
      i += 3;
      continue;
    }
    out += set[i];
    i += 1;
  }
  return out;
}

const tr: Builtin = (args, io) => {
  const deleteMode = args.includes("-d");
  const squeeze = args.includes("-s");
  const sets = args.filter((arg) => !arg.startsWith("-"));
  if (sets.length === 0) return bad("tr: 需要字符集\n", 2);
  const set1 = expandTrSet(sets[0]!);
  let text = io.stdin;
  if (deleteMode) {
    text = [...text].filter((ch) => !set1.includes(ch)).join("");
    return ok(text);
  }
  const set2 = sets[1] ? expandTrSet(sets[1]) : set1;
  const map = new Map<string, string>();
  for (let i = 0; i < set1.length; i += 1) map.set(set1[i]!, set2[Math.min(i, set2.length - 1)]!);
  const converted = [...text].map((ch) => map.get(ch) ?? ch).join("");
  // -s：把相邻重复的 set2 字符压成一个（`tr -s ' '` 收缩连续空格）
  if (squeeze) {
    const squeezeSet = new Set([...set2]);
    let out = "";
    for (const ch of converted) {
      if (out && squeezeSet.has(ch) && out[out.length - 1] === ch) continue;
      out += ch;
    }
    return ok(out);
  }
  return ok(converted);
};

const seq: Builtin = (args) => {
  const numbers = args.filter((arg) => !arg.startsWith("-")).map(Number);
  const [first, second, third] = numbers;
  let start = 1;
  let step = 1;
  let end = 1;
  if (numbers.length === 1) end = first;
  else if (numbers.length === 2) {
    start = first;
    end = second;
  } else {
    start = first;
    step = second || 1;
    end = third;
  }
  const out: string[] = [];
  if (step > 0) for (let value = start; value <= end; value += step) out.push(String(value));
  else for (let value = start; value >= end; value += step) out.push(String(value));
  return ok(out.join("\n") + (out.length ? "\n" : ""));
};

const tee: Builtin = (args, io) => {
  const files = args.filter((arg) => !arg.startsWith("-"));
  const append = args.includes("-a");
  for (const file of files) {
    try {
      const full = resolve(file, io);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, io.stdin, { flag: append ? "a" : "w" });
    } catch (error) {
      return bad("tee: " + file + ": " + ((error as NodeJS.ErrnoException).code ?? "失败") + "\n", 1);
    }
  }
  return ok(io.stdin);
};

export const TEXT_COMMANDS: Record<string, Builtin> = {
  grep,
  sed,
  awk,
  find,
  xargs,
  sort,
  uniq,
  cut,
  tr,
  seq,
  tee,
  sha256sum: hashSum("sha256"),
  sha1sum: hashSum("sha1"),
  sha512sum: hashSum("sha512"),
  md5sum: hashSum("md5"),
  base64,
  nl: (args, io) => {
    const files = args.filter((arg) => !arg.startsWith("-"));
    const { text, err } = readInput(files, io);
    return { out: splitLines(text).map((line, index) => String(index + 1).padStart(6) + "  " + line).join("\n") + "\n", err, code: err ? 1 : 0 };
  },
  tac: (args, io) => {
    const files = args.filter((arg) => !arg.startsWith("-"));
    const { text, err } = readInput(files, io);
    return { out: splitLines(text).reverse().join("\n") + (text ? "\n" : ""), err, code: err ? 1 : 0 };
  },
  rev: (args, io) => {
    const files = args.filter((arg) => !arg.startsWith("-"));
    const { text, err } = readInput(files, io);
    return { out: splitLines(text).map((line) => [...line].reverse().join("")).join("\n") + (text ? "\n" : ""), err, code: err ? 1 : 0 };
  },
  mktemp: (args) => {
    const template = args.find((arg) => !arg.startsWith("-")) ?? "tmp.XXXXXX";
    const random = Math.random().toString(36).slice(2, 8);
    const file = template.includes("XXXXXX") ? template.replace("XXXXXX", random) : template + random;
    return ok(path.isAbsolute(file) ? file : path.join(process.cwd(), file) + "\n");
  },
};
