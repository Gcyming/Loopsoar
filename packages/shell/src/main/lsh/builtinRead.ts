/**
 * read 内建：从共享字符游标消费输入，支持常用 Bash 选项。
 *
 * 关键不是“多几个开关”，而是不能预先把一行切完再交给 read：`-d :` 与 `-n 3`
 * 需要跨行/按字符消费，且 `while read` 必须推进同一份游标。
 */
import { assignArray } from "./expand.js";
import type { BuiltinIo, BuiltinResult } from "./types.js";
import type { StdinCursor } from "./exec.js";

interface ReadOptions {
  raw: boolean;
  delimiter: string;
  count?: number;
  exactCount?: boolean;
  arrayName?: string;
  prompt?: string;
  timeout?: number;
  fd?: number;
  names: string[];
}

function parseOptions(args: string[]): ReadOptions {
  const options: ReadOptions = { raw: false, delimiter: "\n", names: [] };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--") {
      options.names.push(...args.slice(i + 1));
      break;
    }
    if (!arg.startsWith("-") || arg === "-") {
      options.names.push(arg);
      continue;
    }
    if (arg === "-r") options.raw = true;
    else if (arg === "-s") {
      // 非 TTY 本身不会回显输入。
    } else if (arg === "-d" || arg === "-n" || arg === "-N" || arg === "-a" || arg === "-p" || arg === "-t" || arg === "-u" || arg === "-i") {
      const value = args[++i] ?? "";
      if (arg === "-d") options.delimiter = value;
      else if (arg === "-n") options.count = Math.max(1, Number(value) || 1);
      else if (arg === "-N") {
        options.count = Math.max(1, Number(value) || 1);
        options.exactCount = true;
      } else if (arg === "-a") options.arrayName = value;
      else if (arg === "-p") options.prompt = value;
      else if (arg === "-t") options.timeout = Number(value);
      else if (arg === "-u") options.fd = Number(value);
    } else if (/^-d./.test(arg)) options.delimiter = arg.slice(2);
    else if (/^-n\d+$/.test(arg)) options.count = Number(arg.slice(2));
    else if (/^-N\d+$/.test(arg)) {
      options.count = Number(arg.slice(2));
      options.exactCount = true;
    } else if (/^-a./.test(arg)) options.arrayName = arg.slice(2);
    else if (/^-u\d+$/.test(arg)) options.fd = Number(arg.slice(2));
  }
  return options;
}

function ifsWhitespace(ifs: string): boolean {
  return ifs.includes(" ") || ifs.includes("\t") || ifs.includes("\n");
}

function trimIfsWhitespace(text: string, ifs: string, edge: "both" | "start" | "end"): string {
  const isSpace = (ch: string) => " \t\n".includes(ch) && ifs.includes(ch);
  let start = 0;
  let end = text.length;
  if (edge !== "end") while (start < end && isSpace(text[start]!)) start += 1;
  if (edge !== "start") while (end > start && isSpace(text[end - 1]!)) end -= 1;
  return text.slice(start, end);
}

function splitAll(text: string, ifs: string): string[] {
  if (!ifs) return text ? [text] : [];
  const fields: string[] = [];
  let i = 0;
  while (i < text.length && " \t\n".includes(text[i]!) && ifs.includes(text[i]!)) i += 1;
  while (i < text.length) {
    const start = i;
    while (i < text.length && !ifs.includes(text[i]!)) i += 1;
    fields.push(text.slice(start, i));
    if (i >= text.length) break;
    while (i < text.length && " \t\n".includes(text[i]!) && ifs.includes(text[i]!)) i += 1;
    if (i < text.length && ifs.includes(text[i]!) && !" \t\n".includes(text[i]!)) i += 1;
  }
  return fields;
}

function assignFields(line: string, names: string[], ifs: string, state: BuiltinIo["state"]): void {
  if (names.length === 0) {
    state.env.REPLY = line;
    return;
  }
  if (!ifs) {
    for (let i = 0; i < names.length; i += 1) state.env[names[i]!] = i === 0 ? line : "";
    return;
  }
  let rest = trimIfsWhitespace(line, ifs, "start");
  for (let nameIndex = 0; nameIndex < names.length; nameIndex += 1) {
    const isLast = nameIndex === names.length - 1;
    if (isLast) {
      state.env[names[nameIndex]!] = trimIfsWhitespace(rest, ifs, "end");
      return;
    }
    let end = 0;
    while (end < rest.length && !ifs.includes(rest[end]!)) end += 1;
    state.env[names[nameIndex]!] = rest.slice(0, end);
    rest = rest.slice(end);
    while (rest.length > 0 && " \t\n".includes(rest[0]!) && ifs.includes(rest[0]!)) rest = rest.slice(1);
    if (rest.length > 0 && ifs.includes(rest[0]!) && !" \t\n".includes(rest[0]!)) rest = rest.slice(1);
    while (rest.length > 0 && " \t\n".includes(rest[0]!) && ifs.includes(rest[0]!)) rest = rest.slice(1);
  }
}

/** 读内建入口。 */
export function runRead(args: string[], io: BuiltinIo): BuiltinResult {
  const options = parseOptions(args);
  if (options.fd !== undefined && options.fd !== 0) return { code: 1 };
  if (options.prompt) io.out.write(options.prompt);
  const cursor: StdinCursor = io.stdinCursor ?? { text: io.stdin, pos: 0 };
  const start = cursor.pos;
  const delimiter = options.delimiter === "" ? "\0" : [...options.delimiter][0] ?? "\n";
  let raw = "";
  let hitDelimiter = false;
  let eof = false;

  while (cursor.pos < cursor.text.length) {
    const ch = cursor.text[cursor.pos++]!;
    if (options.count !== undefined && raw.length >= options.count) {
      cursor.pos -= 1;
      break;
    }
    if (!options.exactCount && ch === delimiter) {
      hitDelimiter = true;
      break;
    }
    if (!options.raw && ch === "\\") {
      if (cursor.pos >= cursor.text.length) break;
      const next = cursor.text[cursor.pos++]!;
      if (next === "\n") continue;
      raw += next;
    } else {
      raw += ch;
    }
    if (options.count !== undefined && raw.length >= options.count) break;
  }
  if (cursor.pos >= cursor.text.length && raw.length === 0) eof = true;
  if (options.timeout !== undefined && options.timeout >= 0 && eof) return { code: 142 };
  if (io.stdinCursor) io.stdinCursor.pos = cursor.pos;

  const ifs = io.state.env.IFS === undefined ? " \t\n" : io.state.env.IFS;
  if (options.arrayName) {
    const values = splitAll(trimIfsWhitespace(raw, ifs, "both"), ifs);
    assignArray(io.state.env, options.arrayName, values);
    io.state.env["LSH_DECL:a:" + options.arrayName] = "1";
  } else {
    assignFields(raw, options.names, ifs, io.state);
  }
  return { code: !options.exactCount && !hitDelimiter && options.count === undefined && cursor.pos >= cursor.text.length && start === cursor.pos ? 1 : eof ? 1 : 0 };
}
