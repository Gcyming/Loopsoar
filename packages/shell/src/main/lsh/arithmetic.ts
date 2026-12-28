/**
 * Bash 算术表达式求值（递归下降，不使用 eval）。
 *
 * 单独成模块：语法展开与数字求值各有清晰边界，也满足模块体量预算。
 */
import type { ExpandContext } from "./expand.js";

function arithmeticVar(name: string, ctx: ExpandContext): string | undefined {
  if (/^[0-9]+$/.test(name)) return ctx.positional?.[Number(name) - 1];
  if (name === "?") return String(ctx.lastCode);
  if (name === "$") return String(ctx.pid);
  if (name === "#") return String(ctx.positional?.length ?? 0);
  if (name === "@" || name === "*") return (ctx.positional ?? []).join(" ");
  return ctx.env[name];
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
  let evaluate = true;
  const peek = (offset = 0): string => source[index + offset] ?? "";
  const skip = (): void => {
    while (/\s/.test(peek())) index += 1;
  };
  /** 读一个变量/位置参数的值；非数字则递归当表达式再算（bash 允许 `a="1+2"`）。 */
  const valueOf = (name: string): number => {
    const raw = arithmeticVar(name, ctx);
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
    if (evaluate) ctx.env[name] = String(value);
    return value;
  };
  const quiet = <T>(fn: () => T): T => {
    const previous = evaluate;
    evaluate = false;
    try {
      return fn();
    } finally {
      evaluate = previous;
    }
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
  const parseComma = (): number => {
    let value = parseAssign();
    for (;;) {
      skip();
      if (peek() !== ",") return value;
      index += 1;
      value = parseAssign();
    }
  };
  const parseTernary = (): number => {
    const cond = parseLogicalOr();
    skip();
    if (peek() !== "?") return cond;
    index += 1;
    if (cond !== 0) {
      const whenTrue = parseAssign();
      skip();
      if (peek() === ":") index += 1;
      quiet(() => parseAssign());
      return whenTrue;
    }
    quiet(() => parseAssign());
    skip();
    if (peek() === ":") index += 1;
    return parseAssign();
  };
  const parseLogicalOr = (): number => {
    let value = parseLogicalAnd();
    for (;;) {
      skip();
      if (!source.startsWith("||", index)) return value;
      index += 2;
      if (value !== 0) {
        quiet(() => parseLogicalAnd());
        value = 1;
      } else {
        value = parseLogicalAnd() !== 0 ? 1 : 0;
      }
    }
  };
  const parseLogicalAnd = (): number => {
    let value = parseBitOr();
    for (;;) {
      skip();
      if (!source.startsWith("&&", index)) return value;
      index += 2;
      if (value === 0) {
        quiet(() => parseBitOr());
        value = 0;
      } else {
        value = parseBitOr() !== 0 ? 1 : 0;
      }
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
      const value = parseComma();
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
    const based = /^([1-9]|[12][0-9]|3[0-6])#([0-9A-Za-z@_]+)/.exec(source.slice(index));
    if (based) {
      const radix = Number(based[1]);
      const digits = based[2]!;
      let value = 0;
      for (const ch of digits) {
        const code = ch >= "0" && ch <= "9" ? ch.charCodeAt(0) - 48
          : ch >= "A" && ch <= "Z" ? ch.charCodeAt(0) - 55
          : ch >= "a" && ch <= "z" ? ch.charCodeAt(0) - 87
          : ch === "@" ? 62
          : ch === "_" ? 63
          : -1;
        if (code < 0 || code >= radix) break;
        value = value * radix + code;
      }
      index += based[0].length;
      return value;
    }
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
  return parseComma();
}
