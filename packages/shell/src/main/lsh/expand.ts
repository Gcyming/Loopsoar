/**
 * 词法后的展开阶段：变量 / 参数 / 算术 / 命令替换 / 花括号 / 波浪号 / 通配 / 分词。
 *
 * 这一层决定「一个词最终变成几个参数」，脚本里绝大多数「看起来没生效」都出在这里。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** 展开期间需要的全部上下文（由 exec 的 expandContextFor 构造）。 */
export interface ExpandContext {
  cwd: string;
  /** 变量表；数组按 `name[下标]` 平铺存放，`LSH_DECL:a:name` 标记「是数组」。 */
  env: Record<string, string>;
  /** `$?` */
  lastCode: number;
  /** `$$` */
  pid: number;
  /** `$1` `$@` `$#` */
  positional?: string[];
  /** `$( )` 与反引号的执行器；缺省表示「不执行命令替换」。 */
  runSubstitution?: (script: string) => Promise<string>;
  /** `$LINENO` */
  lineNo?: number;
  /** `$!`：最近一个后台作业 */
  lastBgPid?: number;
  /**
   * 是否允许路径通配展开。
   * 赋值右侧（`x=a*`）与 `[[ ]]` 的模式位必须传 false，否则 `a*` 会先被展开成文件名。
   */
  glob?: boolean;
}

/**
 * `set -u` / `set -o pipefail` 命中时的运行时错误。
 *
 * 与 LshSyntaxError 分开：那是「脚本写错了」（退出码 2），这是「脚本能解析但运行条件不满足」
 * （bash 用 127/1）。Agent 读到分类就能判断该改语法还是改逻辑。
 */
export class LshRuntimeError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 127) {
    super(message);
    this.name = "LshRuntimeError";
    this.exitCode = exitCode;
  }
}

/**
 * shell 选项（`set -u` / `set -o pipefail`）的存放位置。
 *
 * 为什么放 env 而不是 ShellState：ShellState 定义在 exec.ts，而展开阶段只拿得到
 * ExpandContext.env。用 LSH_ 前缀的保留键既不用改 exec 的类型，又能随 copyState 的
 * {...env} 一起进入子 shell（与 bash 的选项继承一致）。`set` 内建负责写，这里负责读。
 */
const OPTION_KEYS = { nounset: "LSH_OPT_NOUNSET", pipefail: "LSH_OPT_PIPEFAIL" } as const;

export type ShellOptionName = keyof typeof OPTION_KEYS;

export function shellOption(env: Record<string, string>, name: ShellOptionName): boolean {
  return env[OPTION_KEYS[name]] === "1";
}

export function setShellOption(env: Record<string, string>, name: ShellOptionName, enabled: boolean): void {
  if (enabled) env[OPTION_KEYS[name]] = "1";
  else delete env[OPTION_KEYS[name]];
}

/** $? / $$ / $# / $@ / $* / $0 / $! 这些特殊参数。 */
function specialParam(name: string, ctx: ExpandContext): string | null {
  switch (name) {
    case "?":
      return String(ctx.lastCode);
    case "$":
      return String(ctx.pid);
    case "#":
      return String(ctx.positional?.length ?? 0);
    case "0":
      return "lsh";
    case "@":
    case "*":
      return (ctx.positional ?? []).join(" ");
    case "!":
      return ctx.lastBgPid === undefined ? "" : String(ctx.lastBgPid);
    case "-":
      return "";
    default:
      return null;
  }
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*/;

/** 每次读取都重新求值的动态变量（与普通 env 变量区分）。 */
const DYNAMIC_VARS: Record<string, (ctx: ExpandContext) => string> = {
  RANDOM: () => String(Math.floor(Math.random() * 32768)),
  LINENO: (ctx) => String(ctx.lineNo ?? 1),
};

/** 读变量：特殊参数 → 动态变量 → 位置参数 → env。 */
export function getVar(name: string, ctx: ExpandContext): string | undefined {
  const special = specialParam(name, ctx);
  if (special !== null) return special;
  const dynamic = DYNAMIC_VARS[name];
  if (dynamic) return dynamic(ctx);
  if (/^[0-9]+$/.test(name)) return ctx.positional?.[Number(name) - 1];
  return ctx.env[name];
}

/** `set -u` 下的未定义变量检查：命中就抛可读错误（exitCode 127，与 bash 一致）。 */
function requireSet(name: string, value: string | undefined, ctx: ExpandContext): string {
  if (value === undefined && shellOption(ctx.env, "nounset")) {
    throw new LshRuntimeError(`lsh: ${name}: 未绑定的变量`, 127);
  }
  return value ?? "";
}

/** 路径通配专用：`*` 不跨 `/`（文件名段内匹配）。 */
function globToRegExp(pattern: string): RegExp {
  let out = "^";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      out += "[^/]*";
      continue;
    }
    if (ch === "?") {
      out += "[^/]";
      continue;
    }
    if (ch === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end > 0) {
        out += "[" + pattern.slice(i + 1, end).replace(/^!/, "^") + "]";
        i = end;
        continue;
      }
    }
    out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(out + "$");
}

/**
 * 模式 → 正则源码（**跨 `/`** 的 `*`）。
 *
 * 与 globToRegExp 分开是必须的：`[[ abc == a* ]]`、`case` 模式、前后缀剥离里的 `*`
 * 都按「任意字符（含斜杠）」匹配；只有路径通配才受 `/` 限制。
 * 早先两者共用，于是从 `path/to/x` 剥前缀会得到 `to/x` 而不是 `x`。
 */
function patternSource(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      out += "[\\s\\S]*";
      continue;
    }
    if (ch === "?") {
      out += "[\\s\\S]";
      continue;
    }
    if (ch === "[") {
      const end = pattern.indexOf("]", i + 1);
      if (end > 0) {
        out += "[" + pattern.slice(i + 1, end).replace(/^!/, "^") + "]";
        i = end;
        continue;
      }
    }
    if (ch === "\\" && i + 1 < pattern.length) {
      out += pattern[i + 1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      i += 1;
      continue;
    }
    out += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return out;
}

/** `[[ abc == a* ]]` 与 `case` 的模式匹配（纯字符串，不碰文件系统）。 */
export function matchGlob(text: string, pattern: string): boolean {
  return new RegExp("^" + patternSource(pattern) + "$").test(text);
}

/**
 * 路径通配展开（`*.ts`、`src/**\/*.js`）。
 *
 * 返回 null 表示「没有匹配」——调用方据此保留原词（bash 的行为：匹配不到就原样传）。
 */
export function expandGlob(pattern: string, cwd: string): string[] | null {
  if (!/[*?[]/.test(pattern)) return null;
  const normalized = pattern.replace(/\\/g, "/");
  const isAbsolute = path.isAbsolute(normalized) || /^[A-Za-z]:\//.test(normalized);
  const base = isAbsolute ? path.dirname(normalized) : cwd;
  const relative = isAbsolute ? path.basename(normalized) : normalized;
  const segments = relative.split("/").filter((segment) => segment.length > 0);
  // 大目录跳过：展开 node_modules 既慢又不是用户想要的结果
  const SKIP = new Set(["node_modules", ".git"]);
  const results: string[] = [];

  const walk = (dir: string, depth: number): void => {
    if (depth > segments.length) return;
    const segment = segments[depth];
    if (segment === "**") {
      walk(dir, depth + 1);
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || SKIP.has(entry.name)) continue;
        walk(path.join(dir, entry.name), depth);
      }
      return;
    }
    if (segment === undefined) {
      results.push(dir);
      return;
    }
    const isLast = depth === segments.length - 1;
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      return;
    }
    const regex = globToRegExp(segment);
    for (const name of entries) {
      if (SKIP.has(name) && !/[*?]/.test(segment)) continue;
      if (!regex.test(name)) continue;
      const full = path.join(dir, name);
      if (isLast) {
        results.push(full);
        continue;
      }
      let isDir = false;
      try {
        isDir = fs.statSync(full).isDirectory();
      } catch {
        isDir = false;
      }
      if (isDir) walk(full, depth + 1);
    }
  };

  walk(base, 0);
  if (results.length === 0) return null;
  return results.sort().map((full) => {
    if (isAbsolute) return full;
    return (path.relative(cwd, full) || ".").split(path.sep).join("/");
  });
}

/**
 * 把算术表达式里的「非数字操作数」先展开：`$( )` / `${ }` / 嵌套 `$(( ))`。
 *
 * 必须在求值前做：算术文法只认数字与运算符，`$(( $(echo 3) + 4 ))` 若不先求命令替换，
 * `$` 会被当成非法字符直接算出 0。
 */
async function resolveArithmeticOperands(expr: string, ctx: ExpandContext): Promise<string> {
  if (!expr.includes("$")) return expr;
  let out = "";
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    // 嵌套算术 $(( ))
    if (ch === "$" && expr[i + 1] === "(" && expr[i + 2] === "(") {
      const end = findClosing(expr, i + 1, "(", ")");
      const inner = expr.slice(i + 3, Math.max(i + 3, end - 2));
      out += String(evalArithmetic(await resolveArithmeticOperands(inner, ctx), ctx));
      i = end;
      continue;
    }
    // 命令替换 $( )
    if (ch === "$" && expr[i + 1] === "(") {
      const end = findClosing(expr, i + 1, "(", ")");
      const script = expr.slice(i + 2, end - 1);
      out += ctx.runSubstitution ? (await ctx.runSubstitution(script)).replace(/\n+$/, "") : "";
      i = end;
      continue;
    }
    // 参数 ${ }
    if (ch === "$" && expr[i + 1] === "{") {
      const end = findClosing(expr, i + 1, "{", "}");
      out += expandParameter(expr.slice(i + 2, end - 1), ctx);
      i = end;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 把文本里所有 `$(( ))` 求值替换（heredoc 与双引号内都可能出现）。 */
async function expandArithmeticIn(text: string, ctx: ExpandContext): Promise<string> {
  if (!text.includes("$((")) return text;
  let out = "";
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("$((", i);
    if (start < 0) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, start);
    let depth = 0;
    let j = start + 1;
    let end = -1;
    for (; j < text.length; j += 1) {
      if (text[j] === "(") depth += 1;
      else if (text[j] === ")") {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end < 0) {
      out += text.slice(start);
      break;
    }
    const expr = text.slice(start + 3, end - 1);
    out += String(evalArithmetic(await resolveArithmeticOperands(expr, ctx), ctx));
    i = end + 1;
  }
  return out;
}

/** 花括号展开：`a{b,c}d` → `abd acd`；`{1..3}` → `1 2 3`。 */
export function braceExpand(word: string): string[] {
  const open = word.indexOf("{");
  if (open < 0) return [word];
  let depth = 0;
  let close = -1;
  for (let i = open; i < word.length; i += 1) {
    if (word[i] === "{") depth += 1;
    else if (word[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        close = i;
        break;
      }
    }
  }
  if (close < 0) return [word];
  const prefix = word.slice(0, open);
  const inner = word.slice(open + 1, close);
  const suffix = word.slice(close + 1);
  const range = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(?:\.\.(-?\d+))?$/.exec(inner);
  if (range) {
    const from = range[1];
    const to = range[2];
    const step = Math.abs(Number(range[3] ?? 1)) || 1;
    const out: string[] = [];
    if (/\d/.test(from) && /\d/.test(to)) {
      const start = Number(from);
      const end = Number(to);
      const dir = start <= end ? 1 : -1;
      for (let value = start; dir > 0 ? value <= end : value >= end; value += step * dir) out.push(String(value));
    } else {
      const start = from.charCodeAt(0);
      const end = to.charCodeAt(0);
      const dir = start <= end ? 1 : -1;
      for (let code = start; dir > 0 ? code <= end : code >= end; code += step * dir) out.push(String.fromCharCode(code));
    }
    return out.length ? out.flatMap((item) => braceExpand(prefix + item + suffix)) : [word];
  }
  const parts = inner.split(",");
  if (parts.length < 2) return [word];
  return parts.flatMap((part) => braceExpand(prefix + part + suffix));
}

/**
 * `$((...))` 算术求值（递归下降，按 bash 的 C 语言优先级）。
 *
 * 一元 + - ! ~ ++ -- → ** → * / % → + - → << >> → 比较 → 相等 → & → ^ → |
 *   → && → || → ?: → 赋值 = += -= *= /= %= <<= >>= &= ^= |=
 *
 * 三个容易写错的地方：
 *   · `&&`/`||`/`?:` 必须短路（`$((0 && 1/0))` 是 0，不能先算右边）；
 *   · 赋值/自增要写回 ctx.env，否则 `((i++))` 只是算了个寂寞；
 *   · `**` 右结合且比一元负号高：`-2**2` 在 bash 里是 -4。
 */
export function evalArithmetic(expr: string, ctx: ExpandContext): number {
  const source = expr;
  let index = 0;
  const peek = (offset = 0): string => source[index + offset] ?? "";
  const skip = (): void => {
    while (/\s/.test(peek())) index += 1;
  };
  /** 读一个变量/位置参数的值；非数字则递归当表达式再算（bash 允许 `a="1+2"`）。 */
  const valueOf = (name: string): number => {
    const raw = getVar(name, ctx);
    if (raw === undefined) return 0;
    const text = raw.trim();
    if (/^-?\d+$/.test(text)) return Number(text);
    try {
      return evalArithmetic(text, ctx);
    } catch {
      return 0;
    }
  };
  const assignTo = (name: string, value: number): number => {
    ctx.env[name] = String(value);
    return value;
  };
  const readName = (): string | null => {
    skip();
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index));
    if (!match) return null;
    index += match[0].length;
    return match[0];
  };
  const parseAssign = (): number => {
    const start = index;
    const name = readName();
    if (name) {
      skip();
      const ops: [string, (a: number, b: number) => number][] = [
        ["<<=", (a, b) => a << b],
        [">>=", (a, b) => a >> b],
        ["+=", (a, b) => a + b],
        ["-=", (a, b) => a - b],
        ["*=", (a, b) => a * b],
        ["/=", (a, b) => (b === 0 ? 0 : Math.trunc(a / b))],
        ["%=", (a, b) => (b === 0 ? 0 : a % b)],
        ["&=", (a, b) => a & b],
        ["^=", (a, b) => a ^ b],
        ["|=", (a, b) => a | b],
      ];
      for (const [op, fn] of ops) {
        // `!=` / `==` 不是赋值：必须以「不是 op= 的更长形式」为前提
        if (source.startsWith(op, index) && !source.startsWith(op + "=", index)) {
          index += op.length;
          return assignTo(name, fn(valueOf(name), parseAssign()));
        }
      }
      if (peek() === "=" && peek(1) !== "=") {
        index += 1;
        return assignTo(name, parseAssign());
      }
      index = start;
    }
    return parseTernary();
  };
  const parseTernary = (): number => {
    const cond = parseLogicalOr();
    skip();
    if (peek() !== "?") return cond;
    index += 1;
    const whenTrue = parseAssign();
    skip();
    if (peek() === ":") index += 1;
    const whenFalse = parseAssign();
    return cond !== 0 ? whenTrue : whenFalse;
  };
  const parseLogicalOr = (): number => {
    let value = parseLogicalAnd();
    for (;;) {
      skip();
      if (!source.startsWith("||", index)) return value;
      index += 2;
      const right = parseLogicalAnd();
      value = value !== 0 || right !== 0 ? 1 : 0;
    }
  };
  const parseLogicalAnd = (): number => {
    let value = parseBitOr();
    for (;;) {
      skip();
      if (!source.startsWith("&&", index)) return value;
      index += 2;
      const right = parseBitOr();
      value = value !== 0 && right !== 0 ? 1 : 0;
    }
  };
  const parseBitOr = (): number => {
    let value = parseBitXor();
    for (;;) {
      skip();
      if (peek() !== "|" || peek(1) === "|") return value;
      index += 1;
      value |= parseBitXor();
    }
  };
  const parseBitXor = (): number => {
    let value = parseBitAnd();
    for (;;) {
      skip();
      if (peek() !== "^") return value;
      index += 1;
      value ^= parseBitAnd();
    }
  };
  const parseBitAnd = (): number => {
    let value = parseEquality();
    for (;;) {
      skip();
      if (peek() !== "&" || peek(1) === "&") return value;
      index += 1;
      value &= parseEquality();
    }
  };
  const parseEquality = (): number => {
    let value = parseRelational();
    for (;;) {
      skip();
      if (source.startsWith("==", index)) {
        index += 2;
        value = value === parseRelational() ? 1 : 0;
        continue;
      }
      if (source.startsWith("!=", index)) {
        index += 2;
        value = value !== parseRelational() ? 1 : 0;
        continue;
      }
      return value;
    }
  };
  const parseRelational = (): number => {
    let value = parseShift();
    for (;;) {
      skip();
      if (source.startsWith("<=", index)) {
        index += 2;
        value = value <= parseShift() ? 1 : 0;
        continue;
      }
      if (source.startsWith(">=", index)) {
        index += 2;
        value = value >= parseShift() ? 1 : 0;
        continue;
      }
      if (peek() === "<") {
        index += 1;
        value = value < parseShift() ? 1 : 0;
        continue;
      }
      if (peek() === ">") {
        index += 1;
        value = value > parseShift() ? 1 : 0;
        continue;
      }
      return value;
    }
  };
  const parseShift = (): number => {
    let value = parseAdd();
    for (;;) {
      skip();
      if (source.startsWith("<<", index)) {
        index += 2;
        value <<= parseAdd();
        continue;
      }
      if (source.startsWith(">>", index)) {
        index += 2;
        value >>= parseAdd();
        continue;
      }
      return value;
    }
  };
  const parseAdd = (): number => {
    let value = parseMul();
    for (;;) {
      skip();
      // `++` / `+=` 不是加法
      if (peek() === "+" && peek(1) !== "+" && peek(1) !== "=") {
        index += 1;
        value += parseMul();
        continue;
      }
      if (peek() === "-" && peek(1) !== "-" && peek(1) !== "=") {
        index += 1;
        value -= parseMul();
        continue;
      }
      return value;
    }
  };
  const parseMul = (): number => {
    let value = parseUnary();
    for (;;) {
      skip();
      // `**` 是幂，不是乘法
      if (peek() === "*" && peek(1) !== "*") {
        index += 1;
        value *= parseUnary();
        continue;
      }
      if (peek() === "/") {
        index += 1;
        const divisor = parseUnary();
        value = divisor === 0 ? 0 : Math.trunc(value / divisor);
        continue;
      }
      if (peek() === "%") {
        index += 1;
        const divisor = parseUnary();
        value = divisor === 0 ? 0 : value % divisor;
        continue;
      }
      return value;
    }
  };
  const parseUnary = (): number => {
    skip();
    if (source.startsWith("++", index) || source.startsWith("--", index)) {
      const delta = source.startsWith("++", index) ? 1 : -1;
      index += 2;
      const name = readName();
      if (name) return assignTo(name, valueOf(name) + delta);
      return delta > 0 ? parseUnary() : -parseUnary();
    }
    if (peek() === "!") {
      index += 1;
      return parseUnary() === 0 ? 1 : 0;
    }
    if (peek() === "~") {
      index += 1;
      return ~parseUnary();
    }
    if (peek() === "-") {
      index += 1;
      return -parseUnary();
    }
    if (peek() === "+") {
      index += 1;
      return parseUnary();
    }
    return parsePower();
  };
  const parsePower = (): number => {
    const base = parsePrimary();
    skip();
    if (source.startsWith("**", index)) {
      index += 2;
      // 右结合：2**3**2 = 2**(3**2)
      return base ** parseUnary();
    }
    return base;
  };
  const parsePrimary = (): number => {
    skip();
    if (peek() === "(") {
      index += 1;
      const value = parseAssign();
      skip();
      if (peek() === ")") index += 1;
      return value;
    }
    /**
     * 数字字面量：十六进制 / 八进制 / 十进制。
     *
     * `0[0-7]*` 必须排在十进制之前：`Number("010")` 在 JS 里是 10，
     * 而 bash 按八进制算成 8。这是实测差异（arith-octal）。
     */
    const number = /^(0[xX][0-9A-Fa-f]+|0[0-7]*|[1-9][0-9]*)/.exec(source.slice(index));
    if (number) {
      const text = number[0];
      index += text.length;
      if (/^0[xX]/.test(text)) return parseInt(text.slice(2), 16);
      if (text.length > 1 && text.startsWith("0")) return parseInt(text.slice(1), 8);
      return Number(text);
    }
    // 算术里的 $ 形式操作数：${name} / $1 / $# 等
    if (peek() === "$") {
      index += 1;
      if (peek() === "{") {
        const end = source.indexOf("}", index);
        const inner = source.slice(index + 1, end < 0 ? source.length : end);
        index = end < 0 ? source.length : end + 1;
        return valueOf(inner);
      }
      const positional = /^[0-9]+/.exec(source.slice(index));
      if (positional) {
        index += positional[0].length;
        return valueOf(positional[0]);
      }
      if (/^[#?$!@*-]/.test(source.slice(index))) {
        const special = source[index];
        index += 1;
        return valueOf(special);
      }
    }
    const name = readName();
    if (name) {
      skip();
      // 后缀自增/自减：先返回旧值再写回
      if (source.startsWith("++", index)) {
        index += 2;
        const previous = valueOf(name);
        assignTo(name, previous + 1);
        return previous;
      }
      if (source.startsWith("--", index)) {
        index += 2;
        const previous = valueOf(name);
        assignTo(name, previous - 1);
        return previous;
      }
      return valueOf(name);
    }
    index += 1;
    return 0;
  };
  return parseAssign();
}

/**
 * `${f#pat}` / `##` / `%` / `%%` 的模式剥离。
 *
 * 必须逐长度做整段匹配：`##` 要最长匹配，而正则贪婪只在同一层内有效。
 */
function stripPattern(value: string, pattern: string, op: "#" | "##" | "%" | "%%"): string {
  const longest = op.length === 2;
  const anchored = new RegExp("^" + patternSource(pattern) + "$");
  if (op.startsWith("#")) {
    if (!longest) {
      for (let length = 0; length <= value.length; length += 1) {
        if (anchored.test(value.slice(0, length))) return value.slice(length);
      }
      return value;
    }
    for (let length = value.length; length >= 0; length -= 1) {
      if (anchored.test(value.slice(0, length))) return value.slice(length);
    }
    return value;
  }
  if (!longest) {
    for (let start = value.length; start >= 0; start -= 1) {
      if (anchored.test(value.slice(start))) return value.slice(0, start);
    }
    return value;
  }
  for (let start = 0; start <= value.length; start += 1) {
    if (anchored.test(value.slice(start))) return value.slice(0, start);
  }
  return value;
}

/* ────────────────────────── 数组（env 平铺存储） ────────────────────────── */

/**
 * 数组元素的存储键：`name[下标]`。
 *
 * 为什么不引入真数组类型：env 是 Record<string,string>，随 copyState 的 {...env}
 * 进入子 shell 与函数作用域；换类型会破坏这套「复制即隔离」语义。
 */
export function arrayElementKey(name: string, subscript: string): string {
  return name + "[" + subscript + "]";
}

/** 该名字是否已经有数组元素（或显式声明为数组）。 */
export function isArrayName(env: Record<string, string>, name: string): boolean {
  const prefix = name + "[";
  return env["LSH_DECL:a:" + name] === "1" || Object.keys(env).some((key) => key.startsWith(prefix) && key.endsWith("]"));
}

/** 数字下标的元素值列表（按下标升序；裸变量 `a` 等价于 `a[0]`）。 */
export function arrayValues(env: Record<string, string>, name: string): string[] {
  const entries: { index: number; value: string }[] = [];
  const prefix = name + "[";
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith(prefix) || !key.endsWith("]")) continue;
    const sub = key.slice(prefix.length, -1);
    if (!/^[0-9]+$/.test(sub)) continue;
    entries.push({ index: Number(sub), value });
  }
  entries.sort((a, b) => a.index - b.index);
  const values = entries.map((entry) => entry.value);
  const scalar = env[name];
  if (values.length === 0) return scalar === undefined ? [] : [scalar];
  // `a=x; a[1]=y` 这种混写：裸值就是 a[0]
  if (scalar !== undefined && !entries.some((entry) => entry.index === 0)) values.unshift(scalar);
  return values;
}

/** 关联数组的键列表。 */
export function assocKeys(env: Record<string, string>, name: string): string[] {
  const prefix = name + "[";
  return Object.keys(env)
    .filter((key) => key.startsWith(prefix) && key.endsWith("]"))
    .map((key) => key.slice(prefix.length, -1));
}

export function arrayLength(env: Record<string, string>, name: string): number {
  return isAssocArray(env, name) ? assocKeys(env, name).length : arrayValues(env, name).length;
}

export function isAssocArray(env: Record<string, string>, name: string): boolean {
  return env["LSH_DECL:A:" + name] === "1";
}

export function assignElement(env: Record<string, string>, name: string, subscript: string, value: string): void {
  // `a[0]=x` 同时更新裸变量：`echo $a` 与 `echo ${a[0]}` 在 bash 里是同一个位置
  if (subscript === "" || subscript === "0") env[name] = value;
  if (subscript !== "") env[arrayElementKey(name, subscript)] = value;
}

export function assignArray(env: Record<string, string>, name: string, values: string[]): void {
  const prefix = name + "[";
  for (const key of Object.keys(env)) {
    if (key.startsWith(prefix) && key.endsWith("]")) delete env[key];
  }
  values.forEach((value, index) => {
    env[arrayElementKey(name, String(index))] = value;
  });
  if (values.length > 0) env[name] = values[0];
  else delete env[name];
}

export function appendArray(env: Record<string, string>, name: string, values: string[]): void {
  const current = arrayValues(env, name);
  assignArray(env, name, [...current, ...values]);
}

/** `"${a[*]}"` 的连接符：IFS 首字符（缺省空格）。 */
function ifsJoiner(ctx: ExpandContext): string {
  const ifs = ctx.env.IFS;
  return ifs === undefined || ifs.length === 0 ? " " : ifs[0];
}

/**
 * 参数展开 `${...}`：下标、长度、默认值、剥离、替换、大小写、子串、间接。
 *
 * 这些不是锦上添花：`${VAR:-default}` 是脚本里最常见的兜底写法。
 */
function expandParameter(raw: string, ctx: ExpandContext): string {
  let body = raw;
  let indirect = false;
  if (body.startsWith("!")) {
    indirect = true;
    body = body.slice(1);
  }
  // 下标：`a[1]` / `m[k]` / `a[@]`（下标里的变量也要展开）
  let subscript: string | undefined;
  const bracket = /^([A-Za-z_][A-Za-z0-9_]*|[@*#?$!0-9-])\[([^\]]*)\]/.exec(body);
  if (bracket) {
    subscript = expandString(bracket[2], ctx);
    body = bracket[1] + body.slice(bracket[0].length);
  }
  // 长度：`${#name}` / `${#a[@]}`
  if (body.startsWith("#") && !body.startsWith("#}")) {
    const target = body.slice(1);
    const lengthBracket = /^([A-Za-z_][A-Za-z0-9_]*)\[([^\]]*)\]$/.exec(target);
    if (lengthBracket) {
      const sub = lengthBracket[2];
      if (sub === "@" || sub === "*") return String(arrayLength(ctx.env, lengthBracket[1]));
      return String((ctx.env[arrayElementKey(lengthBracket[1], expandString(sub, ctx))] ?? "").length);
    }
    return String((getVar(target, ctx) ?? "").length);
  }
  const nameMatch = NAME_RE.exec(body) ?? /^[0-9@*#?$!-]/.exec(body);
  const name = nameMatch ? nameMatch[0] : "";
  const rest = body.slice(name.length);
  const lookup = (): string | undefined => {
    if (subscript === undefined) return getVar(name, ctx);
    if (subscript === "@" || subscript === "*") {
      const values = arrayValues(ctx.env, name);
      return values.join(subscript === "*" ? ifsJoiner(ctx) : " ");
    }
    return ctx.env[arrayElementKey(name, subscript)] ?? (subscript === "0" ? getVar(name, ctx) : undefined);
  };
  const value = lookup();
  if (indirect) return getVar(value ?? "", ctx) ?? "";
  // 默认值族：:- := :? :+
  const ops: [string, boolean][] = [
    [":-", false],
    [":=", false],
    [":?", false],
    [":+", false],
  ];
  for (const [op] of ops) {
    if (!rest.startsWith(op)) continue;
    const fallback = expandString(rest.slice(op.length), ctx);
    const isEmpty = value === undefined || value === "";
    if (op === ":-") return isEmpty ? fallback : (value as string);
    if (op === ":=") {
      if (isEmpty) ctx.env[name] = fallback;
      return isEmpty ? fallback : (value as string);
    }
    if (op === ":?") {
      if (isEmpty) throw new LshRuntimeError(fallback || name + ": 参数未设置", 1);
      return value as string;
    }
    return isEmpty ? "" : fallback;
  }
  // 前后缀剥离：## # %% %
  const strips: ("##" | "#" | "%%" | "%")[] = ["##", "#", "%%", "%"];
  for (const op of strips) {
    if (rest.startsWith(op)) return stripPattern(value ?? "", expandString(rest.slice(op.length), ctx), op);
  }
  // 替换：/from/to 与 //from/to
  if (rest.startsWith("//") || rest.startsWith("/")) {
    const global = rest.startsWith("//");
    const spec = rest.slice(global ? 2 : 1);
    const slash = spec.indexOf("/");
    const from = expandString(slash >= 0 ? spec.slice(0, slash) : spec, ctx);
    const to = slash >= 0 ? expandString(spec.slice(slash + 1), ctx) : "";
    if (!from) return value ?? "";
    const body2 = patternSource(from);
    return (value ?? "").replace(new RegExp(body2, global ? "g" : ""), to);
  }
  // 大小写转换：^^ ,, ^ ,
  const caseOps: [string, (text: string) => string][] = [
    ["^^", (text) => text.toUpperCase()],
    [",,", (text) => text.toLowerCase()],
    ["^", (text) => (text ? text[0].toUpperCase() + text.slice(1) : text)],
    [",", (text) => (text ? text[0].toLowerCase() + text.slice(1) : text)],
  ];
  for (const [op, transform] of caseOps) {
    if (rest === op) return transform(value ?? "");
    // 带字符集的形态：`${x^^[a-c]}`
    if (rest.startsWith(op + "[")) {
      const pattern = expandString(rest.slice(op.length), ctx);
      const anchored = new RegExp("^" + patternSource(pattern) + "$");
      return [...(value ?? "")].map((ch) => (anchored.test(ch) ? transform(ch) : ch)).join("");
    }
  }
  // 子串：${x:offset} / ${x:offset:length}
  if (rest.startsWith(":")) {
    const spec = rest.slice(1).split(":");
    const offset = Number(spec[0] ?? 0) || 0;
    const length = spec[1] !== undefined ? Number(spec[1]) : undefined;
    const text = value ?? "";
    const start = offset < 0 ? Math.max(0, text.length + offset) : offset;
    return length === undefined ? text.slice(start) : text.slice(start, start + length);
  }
  return requireSet(subscript === undefined ? name : name + "[" + subscript + "]", value, ctx);
}

/** ANSI-C 引用 `$'...'` 的转义解码。 */
function decodeAnsi(text: string): string {
  return text.replace(/\\(x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|[0abfnrtv\\'"e])/g, (_m, code: string) => {
    if (code.startsWith("x") || code.startsWith("u")) return String.fromCharCode(parseInt(code.slice(1), 16));
    const map: Record<string, string> = {
      a: "\x07",
      b: "\b",
      f: "\f",
      n: "\n",
      r: "\r",
      t: "\t",
      v: "\v",
      "\\": "\\",
      "'": "'",
      '"': '"',
      e: "\x1b",
    };
    return map[code] ?? code;
  });
}

/**
 * 字符串级展开（不拆词）：参数、算术、命令替换。
 *
 * 反斜杠按「双引号 / heredoc」规则处理：只有 \$ \` \" \\ 与换行被转义，
 * 其余 `\x` 保留反斜杠（bash 语义）。早期版本无条件吞掉反斜杠，
 * 于是 `echo "a\nb"` 变成了 `anb`。
 */
export function expandString(text: string, ctx: ExpandContext): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      const next = text[i + 1];
      if (next === "$" || next === "`" || next === '"' || next === "\\") {
        out += next;
        i += 2;
        continue;
      }
      if (next === "\n") {
        i += 2;
        continue;
      }
      out += "\\";
      i += 1;
      continue;
    }
    if (ch !== "$") {
      out += ch;
      i += 1;
      continue;
    }
    if (text[i + 1] === "{") {
      const end = findClosing(text, i + 1, "{", "}");
      const inner = text.slice(i + 2, end - 1);
      out += expandParameter(inner, ctx);
      i = end;
      continue;
    }
    const special = text[i + 1];
    if (special >= "0" && special <= "9") {
      const match = /^[0-9]+/.exec(text.slice(i + 1));
      const name = match ? match[0] : special;
      out += getVar(name, ctx) ?? "";
      i += 1 + name.length;
      continue;
    }
    if (special === "?" || special === "$" || special === "#" || special === "@" || special === "*" || special === "!") {
      out += specialParam(special, ctx) ?? "";
      i += 2;
      continue;
    }
    const match = NAME_RE.exec(text.slice(i + 1));
    if (match) {
      out += requireSet(match[0], getVar(match[0], ctx), ctx);
      i += 1 + match[0].length;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 该词是否允许路径通配（任一段未加引号即可）。 */
function globAllowed(word: Word): boolean {
  return word.segments.some((segment) => segment.quote === "none");
}

/** `~` 与 `~/x` 展开成家目录。 */
function expandTilde(text: string): string {
  if (text === "~") return os.homedir();
  if (text.startsWith("~/")) return os.homedir() + text.slice(1);
  if (text.startsWith("~")) {
    const slash = text.indexOf("/");
    const user = slash < 0 ? text.slice(1) : text.slice(1, slash);
    if (user === os.userInfo().username) return os.homedir() + (slash < 0 ? "" : text.slice(slash));
  }
  return text;
}

/**
 * 找到与 `open` 配对的 `close` 位置（返回**收尾之后**的下标）。
 *
 * 必须自己数括号而不是 indexOf：`$(echo $(date))`、`${a:-$(b)}`、
 * `$(echo ")")` 都会让朴素实现在第一个右括号处截断。
 * 单引号内的括号不算嵌套（bash 语义）。
 */
function findClosing(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      i = end < 0 ? text.length : end;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

/** 从 `$` 开始读出一段「可整体求值的替换体」，返回 [原文, 结束下标]。 */
function readDollar(text: string, i: number): [string, number] {
  const n1 = text[i + 1];
  if (n1 === "(") {
    if (text[i + 2] === "(") {
      const end = findClosing(text, i + 2, "(", ")");
      const end2 = text[end] === ")" ? end + 1 : end;
      return [text.slice(i, end2), end2];
    }
    const end = findClosing(text, i + 1, "(", ")");
    return [text.slice(i, end), end];
  }
  if (n1 === "{") {
    const end = findClosing(text, i + 1, "{", "}");
    return [text.slice(i, end), end];
  }
  const match = /^\$([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[@*#?$!-])/.exec(text.slice(i));
  if (match) return [match[0], i + match[0].length];
  return ["$", i + 1];
}

/** 求值一段 `$...`（先试算术，再试命令替换，最后按普通展开）。 */
async function evalDollar(raw: string, ctx: ExpandContext): Promise<string> {
  const arithmetic = await expandArithmeticIn(raw, ctx);
  if (arithmetic !== raw) return arithmetic;
  if (raw.startsWith("$(") && ctx.runSubstitution) {
    const script = raw.slice(2, -1);
    return (await ctx.runSubstitution(script)).replace(/\n+$/, "");
  }
  return expandString(raw, ctx);
}

/** 展开结果的一「片」：是否参与 IFS 分词。 */
interface Piece {
  text: string;
  split: boolean;
  /** 前一个位置参数结束：`"$@"` 需要在这里强制断词。 */
  fieldBreak?: boolean;
}

/** 按引号语义展开一段词文本，产出若干片（保留「是否分词」信息）。 */
async function expandSegments(text: string, quote: Quote, ctx: ExpandContext): Promise<Piece[]> {
  // 单引号：全原样；ANSI-C：解码转义，同样不展开、不分词
  if (quote === "single") return [{ text, split: false }];
  if (quote === "ansi") return [{ text: decodeAnsi(text), split: false }];
  const double = quote === "double";
  const pieces: Piece[] = [];
  let literal = "";
  const flush = (): void => {
    if (literal) pieces.push({ text: literal, split: false });
    literal = "";
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\\") {
      const next = text[i + 1];
      if (next === undefined) {
        literal += "\\";
        i += 1;
        continue;
      }
      if (double) {
        // 双引号内只转义 $ ` " \ 与换行，其余保留反斜杠（bash 语义）
        if (next === "\n") {
          i += 2;
          continue;
        }
        if (next === "$" || next === "`" || next === '"' || next === "\\") {
          literal += next;
          i += 2;
          continue;
        }
        literal += "\\" + next;
        i += 2;
        continue;
      }
      if (next === "\n") {
        i += 2;
        continue;
      }
      literal += next;
      i += 2;
      continue;
    }
    // "$@"：每个位置参数单独成词
    if (ch === "$" && text[i + 1] === "@" && double) {
      flush();
      const positional = ctx.positional ?? [];
      positional.forEach((value, index) => {
        pieces.push({ text: value, split: false, ...(index > 0 ? { fieldBreak: true } : {}) });
      });
      i += 2;
      continue;
    }
    if (ch === "$") {
      const [raw, end] = readDollar(text, i);
      flush();
      pieces.push({ text: await evalDollar(raw, ctx), split: !double });
      i = end;
      continue;
    }
    // 反引号命令替换
    if (ch === "`") {
      let j = i + 1;
      while (j < text.length && text[j] !== "`") {
        if (text[j] === "\\") j += 1;
        j += 1;
      }
      const script = text.slice(i + 1, j);
      flush();
      const value = ctx.runSubstitution ? (await ctx.runSubstitution(script)).replace(/\n+$/, "") : "";
      pieces.push({ text: value, split: !double });
      i = Math.min(j + 1, text.length);
      continue;
    }
    literal += ch;
    i += 1;
  }
  flush();
  return pieces;
}

/**
 * 把若干片按 IFS 组装成字段（field splitting）。
 *
 * 为什么必须单独一步：`$( )` 的结果要按空白切开（`for x in $(echo a b)` 是两轮），
 * 而 `"$( )"` 的结果是一整个词。早期没有这一步，命令替换的多词结果永远当一个参数。
 */
function assembleFields(pieces: Piece[], ifs: string): string[] {
  const fields: string[] = [];
  let current = "";
  let started = false;
  const complete = (force: boolean): void => {
    if (started || force) fields.push(current);
    current = "";
    started = false;
  };
  for (const piece of pieces) {
    if (piece.fieldBreak) {
      complete(true);
      current = piece.text;
      started = true;
      continue;
    }
    if (!piece.split) {
      current += piece.text;
      if (piece.text.length > 0) started = true;
      continue;
    }
    for (const ch of piece.text) {
      if (!ifs.includes(ch)) {
        current += ch;
        started = true;
        continue;
      }
      // IFS 空白是「可合并的分隔符」：连续空白不产生空字段
      if (ch === " " || ch === "\t" || ch === "\n") {
        if (started) complete(false);
        continue;
      }
      complete(true);
    }
  }
  if (started) fields.push(current);
  return fields;
}

/** 把一个词展开成 argv 里的若干参数（含分词、花括号、波浪号、通配）。 */
export async function expandWordArgs(word: Word, ctx: ExpandContext): Promise<string[]> {
  const pieces: Piece[] = [];
  for (const segment of word.segments) {
    pieces.push(...(await expandSegments(segment.text, segment.quote, ctx)));
  }
  const ifs = ctx.env.IFS ?? " \t\n";
  const fields = assembleFields(pieces, ifs.length > 0 ? ifs : " \t\n");
  const out: string[] = [];
  for (const field of fields) {
    const text = expandTilde(field);
    for (const candidate of braceExpand(text)) {
      // 赋值右侧 / `[[ ]]` 模式位不做路径通配（`x=a*` 不该被展开成文件名）
      if (ctx.glob === false || !globAllowed(word)) {
        out.push(candidate);
        continue;
      }
      out.push(...(expandGlob(candidate, ctx.cwd) ?? [candidate]));
    }
  }
  return out;
}

/** 赋值右侧的展开：**不分词**（`x=$(echo a b)` 得到一个值，不是两个）。 */
async function expandWordAssignment(word: Word, ctx: ExpandContext): Promise<string> {
  let out = "";
  for (const segment of word.segments) {
    const pieces = await expandSegments(segment.text, segment.quote, ctx);
    for (const piece of pieces) {
      if (piece.fieldBreak) out += " ";
      out += piece.text;
    }
  }
  return expandTilde(out);
}

/** 一条赋值语句的解析结果。 */
export interface ParsedAssignment {
  name: string;
  /** `a[1]=x` 的下标（已展开）。 */
  subscript?: string;
  /** `a+=x` / `a+=(x y)` */
  append: boolean;
  values: string[];
  /** 来自 `a=(x y z)`：即使只有一个元素也按数组处理。 */
  arrayLiteral?: boolean;
}

/**
 * 解析赋值语句（含数组字面量）。
 *
 * 为什么按整组词：`a=(x y z)` 在词法上是 4 个词（`a=(x`、`y`、`z)`），
 * 只有把整条命令的词一起看，才知道 `(` 到 `)` 之间都是元素。
 * 也必须只认命令名之前的赋值：`let a=2+3` 里的 `a=2+3` 是参数。
 */
export async function parseAssignment(
  words: Word[],
  ctx: ExpandContext,
): Promise<{ assignment: ParsedAssignment; consumed: number } | null> {
  const first = words[0];
  const head = first?.segments[0];
  if (!first || !head || head.quote !== "none") return null;
  const match = /^([A-Za-z_][A-Za-z0-9_]*)(?:\[([^\]]*)\])?(\+?)=/.exec(head.text);
  if (!match) return null;
  const name = match[1];
  const subscript = match[2] === undefined ? undefined : expandString(match[2], ctx);
  const append = match[3] === "+";
  const base = { name, ...(subscript === undefined ? {} : { subscript }), append };
  // 去掉 `NAME=` 前缀，剩余部分既可能是标量值，也可能是数组字面量的开头
  const restFirst: Word = { segments: [{ ...head, text: head.text.slice(match[0].length) }, ...first.segments.slice(1)] };
  const literalHead = restFirst.segments.map((segment) => segment.text).join("");
  if (!literalHead.startsWith("(")) {
    const value = await expandWordAssignment(restFirst, ctx);
    return { assignment: { ...base, values: [value] }, consumed: 1 };
  }
  // 数组字面量：收集到匹配的 `)`
  const items: string[] = [];
  let index = 0;
  let current: Word = {
    segments: [{ ...restFirst.segments[0], text: restFirst.segments[0].text.slice(1) }, ...restFirst.segments.slice(1)],
  };
  let closed = false;
  for (;;) {
    index += 1;
    const tailText = current.segments.map((segment) => segment.text).join("");
    const closeAt = tailText.lastIndexOf(")");
    if (closeAt >= 0) {
      const inner = tailText.slice(0, closeAt);
      if (inner.trim().length > 0) items.push(inner);
      closed = true;
      break;
    }
    items.push(...(await expandWordArgs(current, { ...ctx, glob: false })));
    if (index >= words.length) break;
    current = words[index];
  }
  const values: string[] = [];
  for (const item of items) {
    values.push(...(await expandWordArgs({ segments: [{ text: item, quote: "none" }] }, { ...ctx, glob: false })));
  }
  return { assignment: { ...base, values, arrayLiteral: true }, consumed: closed ? index : words.length };
}

/** 把解析好的赋值写进环境（标量 / 元素 / 数组 / 追加）。 */
export function applyAssignment(env: Record<string, string>, assignment: ParsedAssignment): void {
  const { name, subscript, append, values } = assignment;
  if (subscript !== undefined) {
    assignElement(env, name, subscript, values.join(" "));
    return;
  }
  if (append) {
    if (isArrayName(env, name)) appendArray(env, name, values);
    else env[name] = (env[name] ?? "") + values.join(" ");
    return;
  }
  if (values.length > 1 || assignment.arrayLiteral) {
    assignArray(env, name, values);
    return;
  }
  env[name] = values[0] ?? "";
}

/**
 * heredoc 正文展开（`<<EOF` 展开，`<<'EOF'` 原样）。
 *
 * 顺序：算术 → 命令替换（`$(` / 反引号逐段整体求值）→ 参数展开。
 * 分三步而不是一遍扫：命令替换的结果可能带 `$`，不该被二次展开。
 */
export async function expandHeredoc(body: string, ctx: ExpandContext): Promise<string> {
  if (!body) return body;
  let text = await expandArithmeticIn(body, ctx);
  if (ctx.runSubstitution && (text.includes("$(") || text.includes(String.fromCharCode(96)))) {
    const pieces: string[] = [];
    let i = 0;
    while (i < text.length) {
      const dollar = text.indexOf("$(", i);
      const tick = text.indexOf(String.fromCharCode(96), i);
      const candidates = [dollar, tick].filter((index) => index >= 0).sort((a, b) => a - b);
      const first = candidates[0];
      if (first === undefined) {
        pieces.push(text.slice(i));
        break;
      }
      pieces.push(text.slice(i, first));
      if (first === dollar) {
        const end = findClosing(text, first + 1, "(", ")");
        pieces.push((await ctx.runSubstitution(text.slice(first + 2, end - 1))).replace(/\n+$/, ""));
        i = end;
        continue;
      }
      const end = text.indexOf(String.fromCharCode(96), first + 1);
      pieces.push((await ctx.runSubstitution(text.slice(first + 1, end < 0 ? text.length : end))).replace(/\n+$/, ""));
      i = end < 0 ? text.length : end + 1;
    }
    text = pieces.join("");
  }
  return expandString(text, ctx);
}

/** 词的类型由 lexer 定义；这里只用到 segments 与 quote。 */
import type { Quote, Word } from "./lexer.js";
