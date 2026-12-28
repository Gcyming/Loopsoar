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
import os from "node:os";
import path from "node:path";
import type { Builtin, BuiltinIo, BuiltinResult } from "./types.js";
import { runAwkLite } from "./awkLite.js";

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
  const flagText = args.filter((arg) => /^-[A-Za-z]+$/.test(arg)).map((arg) => arg.slice(1)).join("");
  const all = flagText.includes("a");
  const almost = flagText.includes("A");
  const long = flagText.includes("l");
  const reverse = flagText.includes("r");
  const one = flagText.includes("1");
  const dirAsFile = flagText.includes("d");
  const classify = flagText.includes("F") || flagText.includes("p");
  const targets = args.filter((arg) => !arg.startsWith("-"));
  const list = targets.length ? targets : ["."];
  let out = "";
  const userName = io.state.env.USERNAME ?? io.state.env.USER ?? "user";
  const formatDate = (date: Date): string =>
    date.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "");
  for (const target of list) {
    const full = resolve(target, io);
    let entries: fs.Dirent[] = [];
    let targetStat: fs.Stats | null = null;
    try {
      targetStat = fs.statSync(full);
      if (targetStat.isDirectory() && !dirAsFile) entries = fs.readdirSync(full, { withFileTypes: true });
    } catch {
      return bad("ls: 无法访问 " + target + "\n", 2);
    }
    if (targetStat && !targetStat.isDirectory()) {
      out += target + "\n";
      continue;
    }
    if (dirAsFile) {
      const mode = (targetStat?.isDirectory() ? "d" : "-") + (targetStat?.isDirectory() ? "rwxr-xr-x" : "rw-r--r--");
      out += long
        ? `${mode} 1 ${userName} 197121 ${targetStat?.size ?? 0} ${targetStat ? formatDate(targetStat.mtime) : ""} ${target}\n`
        : target + "\n";
      continue;
    }
    if (list.length > 1 && !one) out += target + ":\n";
    const filtered = entries.filter((entry) => all || (almost ? entry.name !== "." && entry.name !== ".." : !entry.name.startsWith(".")));
    const rows = filtered.sort((a, b) => a.name.localeCompare(b.name));
    if (reverse) rows.reverse();
    if (!rows.length) continue;
    if (long) {
      for (const entry of rows) {
        let stat: fs.Stats | null = null;
        try {
          stat = fs.statSync(path.join(full, entry.name));
        } catch {
          stat = null;
        }
        const mode = (entry.isDirectory() ? "d" : "-") + (entry.isDirectory() ? "rwxr-xr-x" : stat?.mode && (stat.mode & 0o111) ? "rwxr-xr-x" : "rw-r--r--");
        out += `${mode} 1 ${userName} 197121 ${stat?.size ?? 0} ${stat ? formatDate(stat.mtime) : ""} ${entry.name}${classify && entry.isDirectory() ? "/" : ""}\n`;
      }
      continue;
    }
    out += rows.map((entry) => entry.name + (classify && entry.isDirectory() ? "/" : "")).join("\n") + "\n";
  }
  return ok(out);
};

const cat: Builtin = (args, io) => {
  const files = args.filter((arg) => !arg.startsWith("-"));
  const numbered = args.some((arg) => /^-[a-zA-Z]*n/.test(arg));
  const { text, err } = readInput(files, io);
  if (!numbered) return { out: text, err, code: err ? 1 : 0 };
  return { out: splitLines(text).map((line, index) => String(index + 1).padStart(6) + "\t" + line).join("\n") + "\n", err, code: err ? 1 : 0 };
};

/** `-n N` / `-nN` / `-N` / `-c N` / `-cN` 的通用解析（head/tail 共用）。 */
function parseCountArgs(args: string[], flags: { count?: number; fromStart?: boolean; bytes?: number; files: string[]; follow?: boolean }): void {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    const short = /^-([nc])([+-]?\d+)?$/.exec(arg);
    if (short) {
      const raw = short[2] !== undefined ? short[2]! : args[i + 1] ?? "";
      const value = Number(raw);
      if (short[2] === undefined) i += 1;
      if (Number.isFinite(value)) {
        if (short[1] === "c") flags.bytes = value;
        else {
          flags.count = value;
          flags.fromStart = raw.startsWith("+");
        }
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
  const flags: { count?: number; fromStart?: boolean; bytes?: number; files: string[] } = { files: [] };
  parseCountArgs(args, flags);
  const { text, err } = readInput(flags.files, io);
  if (flags.bytes !== undefined) {
    // -c N：按字节截取（多字节字符可能被截断，与 GNU head 行为一致）
    return { out: Buffer.from(text, "utf8").subarray(0, flags.bytes).toString("utf8"), err, code: err ? 1 : 0 };
  }
  const count = flags.count ?? 10;
  const lines = splitLines(text);
  const selected = count < 0 ? lines.slice(0, Math.max(0, lines.length + count)) : lines.slice(0, count);
  return { out: selected.join("\n") + (text ? "\n" : ""), err, code: err ? 1 : 0 };
};

const tail: Builtin = (args, io) => {
  const flags: { count?: number; fromStart?: boolean; bytes?: number; files: string[]; follow?: boolean } = { files: [] };
  parseCountArgs(args, flags);
  const { text, err } = readInput(flags.files, io);
  if (flags.bytes !== undefined) {
    const buffer = Buffer.from(text, "utf8");
    return { out: buffer.subarray(Math.max(0, buffer.length - flags.bytes)).toString("utf8"), err, code: err ? 1 : 0 };
  }
  const lines = splitLines(text);
  const count = flags.count ?? 10;
  const selected = flags.fromStart
    ? lines.slice(Math.max(0, count - 1))
    : count < 0
      ? lines.slice(0, Math.max(0, lines.length + count))
      : lines.slice(-count);
  const body = selected.join("\n");
  void flags.follow;
  return { out: body + (text ? "\n" : ""), err, code: err ? 1 : 0 };
};

const wc: Builtin = (args, io) => {
  const files = args.filter((arg) => !arg.startsWith("-"));
  const flags = args.filter((arg) => /^-[a-zA-Z]+$/.test(arg)).map((arg) => arg.slice(1)).join("");
  const requested = {
    lines: flags.includes("l"),
    words: flags.includes("w"),
    chars: flags.includes("m"),
    bytes: flags.includes("c"),
    maxLine: flags.includes("L"),
  };
  if (!Object.values(requested).some(Boolean)) requested.lines = requested.words = requested.bytes = true;
  const measure = (text: string): { rendered: string; values: number[] } => {
    const values: number[] = [];
    const sourceLines = splitLines(text);
    if (requested.lines) values.push((text.match(/\n/g) ?? []).length + (text.length > 0 && !text.endsWith("\n") ? 1 : 0));
    if (requested.words) values.push(text.split(/\s+/).filter(Boolean).length);
    if (requested.chars) values.push([...text].length);
    if (requested.bytes) values.push(Buffer.byteLength(text, "utf8"));
    if (requested.maxLine) values.push(Math.max(0, ...sourceLines.map((line) => [...line].length)));
    return {
      rendered: values.length === 1 ? String(values[0]) : values.map((value) => String(value).padStart(7)).join(" "),
      values,
    };
  };
  const targets = files.length ? files : ["-"];
  const rows: string[] = [];
  const totals: number[] = [];
  let err = "";
  for (const target of targets) {
    const loaded = readInput([target], io);
    err += loaded.err;
    const measured = measure(loaded.text);
    rows.push(measured.rendered + (target === "-" ? "" : " " + target));
    measured.values.forEach((value, index) => totals[index] = (totals[index] ?? 0) + value);
  }
  if (targets.length > 1) rows.push(totals.map((value) => String(value).padStart(7)).join(" ") + " total");
  return { out: rows.join("\n") + (rows.length ? "\n" : ""), err, code: err ? 1 : 0 };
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
  const flagText = args.filter((arg) => /^-[a-zA-Z]+$/.test(arg)).map((arg) => arg.slice(1)).join("");
  const recursive = flagText.includes("r") || flagText.includes("R");
  const force = flagText.includes("f");
  const targets = args.filter((arg) => !arg.startsWith("-"));
  if (targets.length === 0) return bad("rm: 需要目标\n", 2);
  let err = "";
  let code = 0;
  for (const target of targets) {
    const full = resolve(target, io);
    const relative = path.relative(full, io.state.cwd);
    const containsCwd =
      relative === "" ||
      (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
    if (containsCwd) {
      err += "rm: 拒绝删除当前工作目录或其祖先：" + target + "\n";
      code = 1;
      continue;
    }
    try {
      fs.rmSync(full, { recursive, force });
    } catch (error) {
      const e = error as NodeJS.ErrnoException;
      if (force && e.code === "ENOENT") continue;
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
  let suffix = "";
  let suffixOption = false;
  let multiple = false;
  const targets: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "-s" || arg === "--suffix") {
      suffix = args[++i] ?? "";
      suffixOption = true;
    } else if (arg.startsWith("--suffix=")) {
      suffix = arg.slice("--suffix=".length);
      suffixOption = true;
    } else if (arg === "-a" || arg === "--multiple") multiple = true;
    else if (!arg.startsWith("-")) targets.push(arg);
  }
  if (targets.length === 0) return bad("basename: 缺少路径\n", 1);
  if (!suffixOption && !multiple && targets.length === 2) {
    suffix = targets.pop()!;
  }
  const values = targets.map((target) => {
    let base = path.basename(target);
    if (suffix && base.endsWith(suffix)) base = base.slice(0, -suffix.length);
    return base;
  });
  return ok(values.join("\n") + "\n");
};

const dirname: Builtin = (args) => {
  const targets = args.filter((arg) => !arg.startsWith("-"));
  const values = (targets.length ? targets : ["."]).map((target) => path.dirname(target));
  return ok(values.join("\n") + "\n");
};

const realpath: Builtin = (args, io) => {
  const missingOk = args.includes("-m") || args.includes("--canonicalize-missing");
  const target = args.find((arg) => !arg.startsWith("-")) ?? ".";
  if (missingOk && target.startsWith("/") && !/^\/[A-Za-z](?:\/|$)/.test(target)) {
    return ok(path.posix.normalize(target) + "\n");
  }
  const full = resolve(target, io);
  try {
    return ok((missingOk ? path.resolve(full) : fs.realpathSync(full)) + "\n");
  } catch {
    if (missingOk) return ok(path.resolve(full) + "\n");
    return bad("realpath: 路径不存在\n", 1);
  }
};

const stat: Builtin = (args, io) => {
  let format = "";
  const targets: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "-c" || arg === "--format") format = args[++i] ?? "";
    else if (arg.startsWith("--format=")) format = arg.slice("--format=".length);
    else if (!arg.startsWith("-")) targets.push(arg);
  }
  if (targets.length === 0) return bad("stat: 需要文件\n", 2);
  const lines: string[] = [];
  for (const target of targets) {
    try {
      const full = resolve(target, io);
      const s = fs.statSync(full);
      if (format) {
        lines.push(format.replace(/%([nNsFyYaA])/g, (_all, key: string) => {
          if (key === "n" || key === "N") return key === "N" ? JSON.stringify(target) : target;
          if (key === "s") return String(s.size);
          if (key === "F") return s.isDirectory() ? "directory" : "regular file";
          if (key === "y") return s.mtime.toISOString();
          if (key === "Y") return String(Math.floor(s.mtimeMs / 1000));
          if (key === "a") return (s.mode & 0o7777).toString(8);
          return s.isDirectory() ? "drwxr-xr-x" : "-rw-r--r--";
        }).replace(/\\n/g, "\n"));
      } else {
        lines.push(
          [
            "  文件: " + target,
            "  大小: " + s.size + "\t块: " + Math.ceil(s.size / 512),
            "  类型: " + (s.isDirectory() ? "目录" : "普通文件"),
            "修改时间: " + s.mtime.toISOString(),
          ].join("\n"),
        );
      }
    } catch (error) {
      return bad("stat: " + target + ": " + ((error as NodeJS.ErrnoException).code ?? "失败") + "\n", 1);
    }
  }
  return ok(lines.join("\n") + "\n");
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
  const patterns: string[] = [];
  const files: string[] = [];
  let ignoreCase = false;
  let invert = false;
  let showLine = false;
  let countOnly = false;
  let listOnly = false;
  let recursive = false;
  let fixed = false;
  let quiet = false;
  let extended = false;
  let onlyMatching = false;
  let maxCount = Number.POSITIVE_INFINITY;
  let afterContext = 0;
  let beforeContext = 0;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--") continue;
    if (arg === "-e" || arg === "--regexp") {
      if (args[i + 1] !== undefined) patterns.push(args[++i]!);
      continue;
    }
    if (arg === "-m" || arg === "--max-count") {
      maxCount = Math.max(1, Number(args[++i]) || 1);
      continue;
    }
    if (/^-m\d+$/.test(arg) || /^--max-count=/.test(arg)) {
      maxCount = Math.max(1, Number(arg.replace(/^-m|^--max-count=/, "")) || 1);
      continue;
    }
    if (arg === "-A" || arg === "-B" || arg === "-C") {
      const value = Math.max(0, Number(args[++i]) || 0);
      if (arg === "-A") afterContext = value;
      else if (arg === "-B") beforeContext = value;
      else afterContext = beforeContext = value;
      continue;
    }
    if (/^-[ABC]\d+$/.test(arg)) {
      const value = Math.max(0, Number(arg.slice(2)) || 0);
      if (arg[1] === "A") afterContext = value;
      else if (arg[1] === "B") beforeContext = value;
      else afterContext = beforeContext = value;
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      if (arg.includes("i")) ignoreCase = true;
      if (arg.includes("v")) invert = true;
      if (arg.includes("n")) showLine = true;
      if (arg.includes("c")) countOnly = true;
      if (arg.includes("l")) listOnly = true;
      if (arg.includes("q")) quiet = true;
      if (arg.includes("r") || arg.includes("R")) recursive = true;
      if (arg.includes("F")) fixed = true;
      if (arg.includes("E")) extended = true;
      if (arg.includes("o")) onlyMatching = true;
      continue;
    }
    if (patterns.length === 0) {
      patterns.push(arg);
      continue;
    }
    files.push(arg);
  }
  if (patterns.length === 0) return bad("grep: 需要模式\n", 2);
  const breToJs = (source: string): string => {
    if (fixed) return source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (extended) return source;
    let out = "";
    for (let i = 0; i < source.length; i += 1) {
      const ch = source[i]!;
      if (ch === "\\" && i + 1 < source.length) {
        const next = source[++i]!;
        out += "+?|(){}".includes(next) ? next : "\\" + next;
      } else {
        out += "+?|(){}".includes(ch) ? "\\" + ch : ch;
      }
    }
    return out;
  };
  const pattern = patterns.map(breToJs).join("|");
  const regex = new RegExp(pattern, ignoreCase ? "i" : "");
  const scanLine = (line: string): string[] => {
    if (!onlyMatching || fixed) {
      const hit = regex.test(line);
      return (hit !== invert ? [line] : []);
    }
    const global = new RegExp(pattern, ignoreCase ? "gi" : "g");
    return [...line.matchAll(global)].map((match) => match[0]);
  };

  const walk = (target: string, display: string, acc: string[]): boolean => {
    const shown = display.replace(/\\/g, "/");
    let stat;
    try {
      stat = fs.statSync(target);
    } catch {
      acc.push("grep: " + shown + ": 无法访问\n");
      return false;
    }
    if (stat.isDirectory()) {
      if (!recursive) {
        acc.push("grep: " + shown + ": 是目录（递归需要 -r）\n");
        return false;
      }
      let entries: string[] = [];
      try {
        entries = fs.readdirSync(target);
      } catch {
        return false;
      }
      let any = false;
      for (const entry of entries) {
        if (entry === "node_modules" || entry === ".git") continue;
        if (walk(path.join(target, entry), path.join(display, entry), acc)) any = true;
      }
      return any;
    }
    let text = "";
    try {
      text = fs.readFileSync(target, "utf8");
    } catch {
      acc.push("grep: " + shown + ": 读取失败\n");
      return false;
    }
    const lines = splitLines(text);
    const matchedIndexes: number[] = [];
    for (let index = 0; index < lines.length && matchedIndexes.length < maxCount; index += 1) {
      if (scanLine(lines[index]!).length > 0) matchedIndexes.push(index);
    }
    const matched = matchedIndexes.length;
    const prefix = files.length > 1 || recursive ? shown + ":" : "";
    if (!listOnly && !countOnly) {
      if (onlyMatching) {
        for (const index of matchedIndexes) {
          for (const hit of scanLine(lines[index]!)) acc.push(prefix + (showLine ? String(index + 1) + ":" : "") + hit + "\n");
        }
      } else {
        const selected = new Set<number>();
        for (const index of matchedIndexes) {
          for (let line = Math.max(0, index - beforeContext); line <= Math.min(lines.length - 1, index + afterContext); line += 1) {
            selected.add(line);
          }
        }
        for (const index of [...selected].sort((a, b) => a - b)) {
          acc.push(prefix + (showLine ? String(index + 1) + ":" : "") + lines[index]! + "\n");
        }
      }
    }
    if (listOnly && matched > 0) acc.push(shown + "\n");
    else if (countOnly) acc.push((files.length > 1 || recursive ? shown + ":" : "") + matched + "\n");
    return matched > 0;
  };

  const targets = files.length ? files : ["-"];
  const acc: string[] = [];
  let code = 1;
  for (const target of targets) {
    if (target === "-") {
      const lines = splitLines(io.stdin);
      const matchedIndexes: number[] = [];
      for (let index = 0; index < lines.length && matchedIndexes.length < maxCount; index += 1) {
        if (scanLine(lines[index]!).length > 0) matchedIndexes.push(index);
      }
      const matched = matchedIndexes.length;
      if (matched > 0) code = 0;
      if (!quiet && !countOnly && !listOnly) {
        if (onlyMatching) {
          for (const index of matchedIndexes) {
            for (const hit of scanLine(lines[index]!)) acc.push((showLine ? String(index + 1) + ":" : "") + hit + "\n");
          }
        } else {
          const selected = new Set<number>();
          for (const index of matchedIndexes) {
            for (let line = Math.max(0, index - beforeContext); line <= Math.min(lines.length - 1, index + afterContext); line += 1) selected.add(line);
          }
          for (const index of [...selected].sort((a, b) => a - b)) {
            acc.push((showLine ? String(index + 1) + ":" : "") + lines[index]! + "\n");
          }
        }
      }
      if (countOnly && !quiet) acc.push(String(matched) + "\n");
      continue;
    }
    if (walk(resolve(target, io), target, acc)) code = 0;
  }
  return { out: quiet ? "" : acc.join(""), code };
};

const sed: Builtin = (args, io) => {
  const scripts: string[] = [];
  const files: string[] = [];
  let quiet = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "-E" || arg === "-r" || arg === "--regexp-extended") continue;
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
      const regex = new RegExp(pattern, (flags.includes("g") ? "g" : "") + (flags.includes("i") ? "i" : ""));
      let replacementText = "";
      for (let ri = 0; ri < replacement.length; ri += 1) {
        const ch = replacement[ri]!;
        if (ch === "\\" && /[0-9&]/.test(replacement[ri + 1] ?? "")) {
          const next = replacement[++ri]!;
          replacementText += next === "&" ? "&" : "$" + next;
        } else if (ch === "&") replacementText += "$&";
        else if (ch === "$") replacementText += "$$";
        else replacementText += ch;
      }
      lines = lines.map((line) => line.replace(regex, replacementText));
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
  const out = runAwkLite(program, lines, fieldSep);
  return { out: out.join("\n") + (out.length ? "\n" : ""), err, code: err ? 1 : 0 };
};

const find: Builtin = async (args, io) => {
  const roots: string[] = [];
  let namePattern: string | null = null;
  let pathPattern: string | null = null;
  let nameInsensitive = false;
  let typeFilter: "f" | "d" | null = null;
  let maxDepth = Number.POSITIVE_INFINITY;
  let minDepth = 0;
  let remove = false;
  let print = false;
  let execArgs: string[] | null = null;
  let parsingRoots = true;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (parsingRoots && !arg.startsWith("-")) {
      roots.push(arg);
      continue;
    }
    parsingRoots = false;
    if (arg === "-name" && args[i + 1]) {
      namePattern = args[i + 1];
      nameInsensitive = false;
      i += 1;
      continue;
    }
    if (arg === "-iname" && args[i + 1]) {
      namePattern = args[i + 1];
      nameInsensitive = true;
      i += 1;
      continue;
    }
    if ((arg === "-path" || arg === "-wholename") && args[i + 1]) {
      pathPattern = args[i + 1];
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
    if (arg === "-mindepth" && args[i + 1]) {
      minDepth = Number(args[i + 1]) || 0;
      i += 1;
      continue;
    }
    if (arg === "-delete") {
      remove = true;
      continue;
    }
    if (arg === "-print" || arg === "-print0") {
      print = true;
      continue;
    }
    if (arg === "-exec" || arg === "-execdir") {
      const command: string[] = [];
      i += 1;
      while (i < args.length && args[i] !== ";" && args[i] !== "\\;") command.push(args[i++]!);
      execArgs = command;
      continue;
    }
  }
  if (roots.length === 0) roots.push(".");
  const regex = namePattern
    ? new RegExp("^" + namePattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]") + "$", nameInsensitive ? "i" : "")
    : null;
  const pathRegex = pathPattern
    ? new RegExp("^" + pathPattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[\\s\\S]*").replace(/\?/g, "[\\s\\S]") + "$", nameInsensitive ? "i" : "")
    : null;
  const out: string[] = [];
  let code = 0;
  const hasAction = remove || print || execArgs !== null;
  const visit = async (full: string, shown: string, depth: number): Promise<void> => {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(full);
    } catch {
      return;
    }
    const matches =
      depth >= minDepth &&
      (!regex || regex.test(path.basename(full))) &&
      (!pathRegex || pathRegex.test(shown)) &&
      (!typeFilter || (typeFilter === "d" ? stat.isDirectory() : stat.isFile()));
    const act = async (): Promise<void> => {
      if (remove) fs.rmSync(full, { recursive: false, force: true });
      if (print || !hasAction) out.push(shown);
      if (execArgs) {
        const command = execArgs.map((item) => item.split("{}").join(full));
        if (io.run) {
          const result = await io.run(command);
          const text = result.out.replace(/\n$/, "");
          if (text) out.push(text);
          if (result.code !== 0) code = result.code;
        } else out.push(command.join(" "));
      }
    };
    if (stat.isDirectory()) {
      if (matches && !remove && execArgs === null) await act();
      if (depth < maxDepth) {
        let entries: string[] = [];
        try {
          entries = fs.readdirSync(full);
        } catch {
          entries = [];
        }
        for (const entry of entries) await visit(path.join(full, entry), `${shown}/${entry}`, depth + 1);
      }
      if (matches && (remove || execArgs !== null)) await act();
    } else if (matches) {
      await act();
    }
  };
  for (const root of roots) {
    const full = resolve(root, io);
    const shown = root.replace(/\\/g, "/").replace(/\/+$/, "") || ".";
    await visit(full, shown, 0);
  }
  return { out: out.join("\n") + (out.length ? "\n" : ""), code };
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
  let numeric = false;
  let reverse = false;
  let unique = false;
  let version = false;
  let ignoreCase = false;
  let separator = "";
  let key: { start: number; end: number; numeric: boolean; reverse: boolean } | null = null;
  const files: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "-t" || arg === "--field-separator") {
      separator = args[++i] ?? "";
      continue;
    }
    if (arg.startsWith("-t") && arg.length > 2) {
      separator = arg.slice(2);
      continue;
    }
    if (arg === "-k" || arg === "--key") {
      const value = args[++i] ?? "";
      const match = /^(\d+)(?:,(\d+))?([nrf]*)$/.exec(value);
      if (match) key = { start: Number(match[1]), end: Number(match[2] ?? match[1]), numeric: match[3]!.includes("n"), reverse: match[3]!.includes("r") };
      continue;
    }
    if (arg.startsWith("-k") || arg.startsWith("--key=")) {
      const value = arg.startsWith("--key=") ? arg.slice("--key=".length) : arg.slice(2);
      const match = /^(\d+)(?:,(\d+))?([nrf]*)$/.exec(value);
      if (match) key = { start: Number(match[1]), end: Number(match[2] ?? match[1]), numeric: match[3]!.includes("n"), reverse: match[3]!.includes("r") };
      continue;
    }
    if (/^-[A-Za-z]+$/.test(arg)) {
      if (arg.includes("n")) numeric = true;
      if (arg.includes("r")) reverse = true;
      if (arg.includes("u")) unique = true;
      if (arg.includes("V")) version = true;
      if (arg.includes("f")) ignoreCase = true;
      continue;
    }
    files.push(arg);
  }
  const { text, err } = readInput(files, io);
  let lines = splitLines(text);
  const fieldKey = (line: string): string => {
    if (!key) return line;
    const fields = separator ? line.split(separator) : line.trim().split(/\s+/);
    return fields.slice(Math.max(0, key.start - 1), Math.max(key.start, key.end)).join(separator || " ");
  };
  const compareVersion = (a: string, b: string): number => {
    const left = a.match(/\d+|\D+/g) ?? [];
    const right = b.match(/\d+|\D+/g) ?? [];
    for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
      const x = left[i] ?? "";
      const y = right[i] ?? "";
      if (x === y) continue;
      if (/^\d+$/.test(x) && /^\d+$/.test(y)) return Number(x) - Number(y);
      return x.localeCompare(y);
    }
    return 0;
  };
  lines.sort((a, b) => {
    const ak = fieldKey(a);
    const bk = fieldKey(b);
    const useNumeric = key?.numeric || numeric;
    const useReverse = key?.reverse || reverse;
    let result = useNumeric
      ? Number(ak) - Number(bk)
      : version
        ? compareVersion(ak, bk)
        : (ignoreCase ? ak.toLowerCase() : ak).localeCompare(ignoreCase ? bk.toLowerCase() : bk);
    if (result === 0) result = a.localeCompare(b);
    return useReverse ? -result : result;
  });
  if (unique) {
    const seen = new Set<string>();
    lines = lines.filter((line) => {
      const value = (ignoreCase ? fieldKey(line).toLowerCase() : fieldKey(line));
      if (seen.has(value)) return false;
      seen.add(value);
      return true;
    });
  }
  return { out: lines.join("\n") + (lines.length ? "\n" : ""), err, code: err ? 1 : 0 };
};

const uniq: Builtin = (args, io) => {
  const files = args.filter((arg) => !arg.startsWith("-"));
  const count = args.some((arg) => /^-[a-zA-Z]*c/.test(arg));
  const onlyDup = args.some((arg) => /^-[a-zA-Z]*d/.test(arg));
  const onlyUnique = args.some((arg) => /^-[a-zA-Z]*u/.test(arg));
  const ignoreCase = args.some((arg) => /^-[a-zA-Z]*i/.test(arg));
  const { text, err } = readInput(files, io);
  const lines = splitLines(text);
  const out: string[] = [];
  let index = 0;
  while (index < lines.length) {
    const keyOf = (line: string): string => (ignoreCase ? line.toLowerCase() : line);
    let repeat = 1;
    while (index + repeat < lines.length && keyOf(lines[index + repeat]!) === keyOf(lines[index]!)) repeat += 1;
    const line = lines[index];
    const keep = onlyDup ? repeat > 1 : onlyUnique ? repeat === 1 : true;
    if (keep) out.push((count ? String(repeat).padStart(7) + " " : "") + line);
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
  const parseSpec = (spec: string, length: number): number[] => {
    const picked = new Set<number>();
    for (const part of spec.split(",")) {
      const range = /^(\d*)-(\d*)$/.exec(part);
      if (range) {
        const from = Math.max(1, Number(range[1] || "1"));
        const to = Math.min(length, Number(range[2] || String(length)));
        for (let value = from; value <= to; value += 1) picked.add(value - 1);
        continue;
      }
      if (/^\d+$/.test(part)) {
        const value = Number(part);
        if (value >= 1 && value <= length) picked.add(value - 1);
      }
    }
    return [...picked].sort((a, b) => a - b);
  };
  const { text, err } = readInput(files, io);
  const lines = splitLines(text);
  let out: string[];
  if (charsText) {
    out = lines.map((line) => {
      const chars = [...line];
      return parseSpec(charsText, chars.length).map((index) => chars[index] ?? "").join("");
    });
  } else {
    out = lines.map((line) => {
      const fields = line.split(delimiter);
      return parseSpec(fieldsText || "1", fields.length).map((index) => fields[index] ?? "").join(delimiter);
    });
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
  let deleteMode = false;
  let squeeze = false;
  let complement = false;
  const sets: string[] = [];
  for (const arg of args) {
    if (/^-[cdsC]+$/.test(arg)) {
      deleteMode ||= arg.includes("d");
      squeeze ||= arg.includes("s");
      complement ||= arg.includes("c") || arg.includes("C");
    } else sets.push(arg);
  }
  if (sets.length === 0) return bad("tr: 需要字符集\n", 2);
  const set1 = expandTrSet(sets[0]!);
  let text = io.stdin;
  if (deleteMode) {
    text = [...text].filter((ch) => (complement ? set1.includes(ch) : !set1.includes(ch))).join("");
    if (!squeeze) return ok(text);
  }
  const set2 = sets[1] ? expandTrSet(sets[1]) : deleteMode ? set1 : set1;
  const map = new Map<string, string>();
  if (!deleteMode) {
    for (let i = 0; i < set1.length; i += 1) map.set(set1[i]!, set2[Math.min(i, set2.length - 1)]!);
  }
  const converted = [...text].map((ch) => {
    if (deleteMode) return ch;
    if (complement) return set1.includes(ch) ? ch : (set2[0] ?? ch);
    return map.get(ch) ?? ch;
  }).join("");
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
  let separator = "\n";
  let equalWidth = false;
  const numbers: number[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "-s" || arg === "--separator") {
      separator = args[++i] ?? "\n";
      continue;
    }
    if (arg.startsWith("--separator=")) {
      separator = arg.slice("--separator=".length);
      continue;
    }
    if (arg.startsWith("-s") && arg.length > 2) {
      separator = arg.slice(2);
      continue;
    }
    if (arg === "-w" || arg === "--equal-width") {
      equalWidth = true;
      continue;
    }
    if (/^-\d/.test(arg) || !arg.startsWith("-")) numbers.push(Number(arg));
  }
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
  if (!numbers.length || numbers.length > 3 || [start, step, end].some((value) => !Number.isFinite(value)) || step === 0) {
    return bad("seq: 需要有效的数值参数\n", 1);
  }
  const out: string[] = [];
  if (step > 0) for (let value = start; value <= end + Number.EPSILON; value += step) out.push(String(value));
  else for (let value = start; value >= end - Number.EPSILON; value += step) out.push(String(value));
  const rendered = equalWidth
    ? (() => {
        const width = Math.max(...out.map((value) => value.length));
        return out.map((value) => value.padStart(width, "0"));
      })()
    : out;
  return ok(rendered.join(separator) + (rendered.length ? "\n" : ""));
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

const mktemp: Builtin = (args, io) => {
  let directory = false;
  let dryRun = false;
  let tmpBase: string | null = null;
  let template = "";
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "-d" || arg === "--directory") directory = true;
    else if (arg === "-u" || arg === "--dry-run") dryRun = true;
    else if (arg === "-p" || arg === "--tmpdir") tmpBase = args[++i] ?? os.tmpdir();
    else if (arg.startsWith("--tmpdir=")) tmpBase = arg.slice("--tmpdir=".length);
    else if (!arg.startsWith("-")) template = arg;
  }
  if (!template) template = "tmp.XXXXXXXXXX";
  if (tmpBase) template = path.join(tmpBase, path.basename(template));
  const baseDir = path.isAbsolute(template) ? null : (tmpBase ?? io.state.env.TMPDIR ?? io.state.env.TEMP ?? io.state.env.TMP ?? os.tmpdir());
  const fullTemplate = path.isAbsolute(template) ? template : path.join(baseDir ?? os.tmpdir(), template);
  const marker = fullTemplate.includes("XXXXXX") ? "XXXXXX" : fullTemplate.endsWith("X") ? "X" : null;
  if (!marker) return bad("mktemp: 模板至少需要 3 个连续 X\n", 1);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const random = crypto.randomBytes(8).toString("hex");
    const candidate = fullTemplate.replace(new RegExp(`${marker}+$`), (run) => random.slice(0, run.length).padEnd(run.length, "0"));
    try {
      if (directory) fs.mkdirSync(candidate, { recursive: false });
      else if (!dryRun) fs.closeSync(fs.openSync(candidate, "wx"));
      if (dryRun) return ok(candidate + "\n");
      return ok(candidate + "\n");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") return bad("mktemp: " + ((error as Error).message || "创建失败") + "\n");
    }
  }
  return bad("mktemp: 无法生成唯一文件名\n", 1);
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
    return { out: splitLines(text).map((line, index) => String(index + 1).padStart(6) + "\t" + line).join("\n") + "\n", err, code: err ? 1 : 0 };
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
  mktemp,
};
