/**
 * 展开：把 Word 变成真正要执行的字符串列表。
 *
 * 顺序按 POSIX：波浪号 → 参数/命令替换 → 字段拆分 → 通配。
 * 三件事必须按这个顺序，顺序错了就会出现「带空格的文件名被拆成两个参数」
 * 或者「glob 结果又被二次拆词」这类经典 bug。
 *
 * 命令替换 $(...) 与反引号在这里做：词法层已经把整段吞成一个片段，
 * 展开时才真正去跑——因为执行它需要 cwd/env，那些只有会话知道。
 */
import fs from "node:fs";
import path from "node:path";
import type { Word, WordPart } from "./lexer.js";

export interface ExpandContext {
  env: Record<string, string>;
  /** 仅用于波浪号展开。 */
  home: string;
  /** glob 的基准目录（当前 cwd）。 */
  cwd: string;
  /** 关掉 glob（例如 echo -n "$x"，由调用方决定）。 */
  noGlob?: boolean;
  /** 命令替换 $(...) 的执行入口；未注入时按字面量保留（便于纯词法测试）。 */
  runSubshell?: (line: string) => string;
  /** $? 的取值。 */
  lastCode?: number;
  /** $! （最后一个后台任务 pid）。 */
  lastBgPid?: number;
}

const TILDE = "~";
const BACKTICK = String.fromCharCode(96);

/** 找匹配的右括号（跳过引号内的括号）；找不到返回 -1。 */
function matchParen(text: string, from: number): number {
  let depth = 1;
  let quote: string | null = null;
  for (let index = from; index < text.length; index += 1) {
    const ch = text[index]!;
    if (quote) {
      if (ch === "\\" && quote === "\"") {
        index += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === "\"") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** 找算术表达式结束的 ))，返回第一个 ) 的位置下标。 */
function matchArithmetic(text: string, from: number): number {
  for (let index = from; index < text.length - 1; index += 1) {
    if (text[index] === ")" && text[index + 1] === ")") return index;
  }
  return -1;
}

/** 算术求值：只支持 + - * / % ( ) 与整数、变量名（够写 $((i+1)) 就算达标）。 */
export function evalArithmetic(expr: string, ctx: ExpandContext): string {
  const source = substituteVariables(expr, ctx).trim();
  let index = 0;
  const skip = (): void => {
    while (index < source.length && /\\s/.test(source[index]!)) index += 1;
  };
  const parsePrimary = (): number => {
    skip();
    if (source[index] === "(") {
      index += 1;
      const value = parseAdd();
      skip();
      if (source[index] === ")") index += 1;
      return value;
    }
    if (source[index] === "-") {
      index += 1;
      return -parsePrimary();
    }
    const digits = /^[0-9]+/.exec(source.slice(index));
    if (digits) {
      index += digits[0].length;
      return Number.parseInt(digits[0], 10);
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index));
    if (name) {
      index += name[0].length;
      const value = Number.parseInt(ctx.env[name[0]] ?? "0", 10);
      return Number.isFinite(value) ? value : 0;
    }
    return 0;
  };
  const parseMul = (): number => {
    let value = parsePrimary();
    for (;;) {
      skip();
      const op = source[index];
      if (op !== "*" && op !== "/" && op !== "%") return value;
      index += 1;
      const right = parsePrimary();
      if (op === "*") value *= right;
      else if (op === "/") value = right === 0 ? 0 : Math.trunc(value / right);
      else value = right === 0 ? 0 : value % right;
    }
  };
  const parseAdd = (): number => {
    let value = parseMul();
    for (;;) {
      skip();
      const op = source[index];
      if (op !== "+" && op !== "-") return value;
      index += 1;
      const right = parseMul();
      value = op === "+" ? value + right : value - right;
    }
  };
  const result = parseAdd();
  return String(Number.isFinite(result) ? result : 0);
}

/**
 * 变量 / 命令替换 / 算术替换。
 *
 * 为什么把三种都塞进一个循环：它们的起始符都是 $，分三遍扫描会让 $(echo ${X})
 * 这种嵌套要来回跳；一遍扫过去、遇到什么处理什么，嵌套天然成立。
 */
export function substituteVariables(text: string, ctx: ExpandContext): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]!;
    if (ch === BACKTICK) {
      const close = text.indexOf(BACKTICK, index + 1);
      if (close > index && ctx.runSubshell) {
        out += ctx.runSubshell(text.slice(index + 1, close));
        index = close;
        continue;
      }
      out += ch;
      continue;
    }
    if (ch !== "$") {
      out += ch;
      continue;
    }
    // $((算术))
    if (text[index + 1] === "(" && text[index + 2] === "(") {
      const close = matchArithmetic(text, index + 3);
      if (close > 0) {
        out += evalArithmetic(text.slice(index + 3, close), ctx);
        index = close + 1;
        continue;
      }
    }
    // $(命令替换)
    if (text[index + 1] === "(") {
      const close = matchParen(text, index + 2);
      if (close > 0) {
        const inner = text.slice(index + 2, close);
        out += ctx.runSubshell ? ctx.runSubshell(inner) : "$(" + inner + ")";
        index = close;
        continue;
      }
    }
    // $? / $! / $$
    if (text[index + 1] === "?") {
      out += String(ctx.lastCode ?? 0);
      index += 1;
      continue;
    }
    if (text[index + 1] === "!") {
      out += String(ctx.lastBgPid ?? "");
      index += 1;
      continue;
    }
    if (text[index + 1] === "$") {
      out += String(process.pid);
      index += 1;
      continue;
    }
    if (text[index + 1] === "{") {
      const close = text.indexOf("}", index + 2);
      if (close < 0) {
        out += ch;
        continue;
      }
      const inner = text.slice(index + 2, close);
      const sep = inner.indexOf(":-");
      const name = sep >= 0 ? inner.slice(0, sep) : inner;
      const fallback = sep >= 0 ? inner.slice(sep + 2) : undefined;
      const value = ctx.env[name];
      out += value !== undefined ? value : fallback ?? "";
      index = close;
      continue;
    }
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(index + 1));
    if (!match) {
      out += ch;
      continue;
    }
    out += ctx.env[match[0]] ?? "";
    index += match[0].length;
  }
  return out;
}

/** 波浪号只在一段词的开头展开，且必须是未加引号的片段。 */
function expandTilde(text: string, ctx: ExpandContext): string {
  if (!text.startsWith(TILDE)) return text;
  const rest = text.slice(1);
  if (rest === "" || rest.startsWith("/") || rest.startsWith("\\")) return ctx.home + rest;
  return text;
}

/** glob：只在含 * ? [ 且该词没有任何 quoted 片段时做。 */
function glob(word: string, ctx: ExpandContext): string[] | null {
  if (!/[*?[]/.test(word)) return null;
  if (word.includes("/") && word.split("/").slice(0, -1).some((seg) => seg.includes("*"))) {
    // 目录级 glob 递归展开成本高、语义也容易错，这里只支持「最后一段含通配」
    return null;
  }
  const dir = path.dirname(word);
  const pattern = path.basename(word);
  const base = path.resolve(ctx.cwd, dir);
  let entries: string[];
  try {
    entries = fs.readdirSync(base);
  } catch {
    return null;
  }
  const regex = globToRegex(pattern);
  const matched = entries.filter((name) => regex.test(name)).sort();
  if (matched.length === 0) return null;
  return matched.map((name) => (dir === "." ? name : path.join(dir, name)));
}

function globToRegex(pattern: string): RegExp {
  let out = "^";
  for (const ch of pattern) {
    if (ch === "*") out += "[^/]*";
    else if (ch === "?") out += "[^/]";
    else if (ch === "[") out += "[";
    else if ("\\^$.|+(){}".includes(ch)) out += "\\" + ch;
    else out += ch;
  }
  return new RegExp(out + "$");
}

/**
 * Word → argv。
 * 规则：quoted 片段不拆词、不 glob；unquoted 片段按 IFS（空格/tab）拆；
 * 整词有引号时即使是空串也保留一个空参数（echo "" 要能输出空行）。
 */
export function expandWord(word: Word, ctx: ExpandContext): string[] {
  const anyQuoted = word.parts.some((part) => part.quoted);
  let text = "";
  for (const [index, part] of word.parts.entries()) {
    let value = part.text;
    if (part.expand) value = substituteVariables(value, ctx);
    if (index === 0 && !part.quoted) value = expandTilde(value, ctx);
    text += value;
  }
  if (anyQuoted) return [text];
  if (text === "") return [];
  const fields = text.split(/[ \t]+/).filter((field) => field !== "");
  const out: string[] = [];
  for (const field of fields) {
    if (ctx.noGlob || anyQuoted) {
      out.push(field);
      continue;
    }
    const hits = glob(field, ctx);
    if (hits) out.push(...hits);
    else out.push(field);
  }
  return out;
}

/** 一组词 → argv（保持顺序，丢掉展开为空的词）。 */
export function expandWords(words: Word[], ctx: ExpandContext): string[] {
  const argv: string[] = [];
  for (const word of words) argv.push(...expandWord(word, ctx));
  return argv;
}

function variable(parts: WordPart[], start: number, ctx: ExpandContext): { value: string; next: number } {
  const text = parts[start]!.text;
  if (text.startsWith("$")) {
    if (text[1] === "{") {
      const close = text.indexOf("}", 2);
      if (close < 0) return { value: text, next: start };
      const inner = text.slice(2, close);
      const [name, fallback] = inner.split(":-");
      const value = ctx.env[name ?? ""] ?? (fallback ?? "");
      return { value, next: start };
    }
    return { value: text, next: start };
  }
  return { value: text, next: start };
}

export { glob, globToRegex, variable };