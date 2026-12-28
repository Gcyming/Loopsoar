/**
 * 轻量 AWK 解释器（不执行 eval）：覆盖脚本里最常见的 BEGIN/END、模式、字段、
 * 变量、算术/比较、字符串拼接和 print。目标是与真实 awk 的常用语义一致，
 * 同时保持完全确定、无动态代码执行。
 */

type Token =
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "ident"; value: string }
  | { kind: "field"; expr: string }
  | { kind: "op"; value: string }
  | { kind: "eof" };

interface Rule {
  kind: "begin" | "end" | "normal";
  pattern?: string;
  action?: string;
}

interface Runtime {
  vars: Record<string, string | number>;
  fields: string[];
  line: string;
  output: string[];
}

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let quote: string | null = null;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === delimiter && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function findClosingBrace(text: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "{") depth += 1;
    else if (ch === "}" && --depth === 0) return i;
  }
  return text.length - 1;
}

function parseRules(program: string): Rule[] {
  const rules: Rule[] = [];
  let i = 0;
  while (i < program.length) {
    while (i < program.length && /\s|;/.test(program[i]!)) i += 1;
    if (i >= program.length) break;
    const begin = /^BEGIN\b/.exec(program.slice(i));
    const end = /^END\b/.exec(program.slice(i));
    const kind = begin ? "begin" : end ? "end" : "normal";
    if (begin || end) i += (begin ?? end)![0].length;
    while (i < program.length && /\s/.test(program[i]!)) i += 1;
    const open = program.indexOf("{", i);
    const nextBreak = program.indexOf("\n", i);
    if (kind === "normal" && (open < 0 || (nextBreak >= 0 && nextBreak < open))) {
      const pattern = program.slice(i, nextBreak < 0 ? program.length : nextBreak).trim();
      if (pattern) rules.push({ kind, pattern });
      i = nextBreak < 0 ? program.length : nextBreak + 1;
      continue;
    }
    if (open < 0) break;
    const pattern = kind === "normal" ? program.slice(i, open).trim() : undefined;
    const close = findClosingBrace(program, open);
    rules.push({ kind, ...(pattern ? { pattern } : {}), action: program.slice(open + 1, close) });
    i = close + 1;
  }
  return rules;
}

function tokenizeExpression(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    if (/\s/.test(source[i]!)) {
      i += 1;
      continue;
    }
    if (source[i] === '"' || source[i] === "'") {
      const quote = source[i++]!;
      let value = "";
      while (i < source.length && source[i] !== quote) {
        if (source[i] === "\\" && i + 1 < source.length) {
          const next = source[++i]!;
          value += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
          i += 1;
          continue;
        }
        value += source[i++];
      }
      i += 1;
      tokens.push({ kind: "string", value });
      continue;
    }
    if (source[i] === "$") {
      i += 1;
      if (source[i] === "(") {
        let depth = 0;
        const start = i;
        while (i < source.length) {
          if (source[i] === "(") depth += 1;
          else if (source[i] === ")" && --depth === 0) {
            i += 1;
            break;
          }
          i += 1;
        }
        tokens.push({ kind: "field", expr: source.slice(start, i) });
      } else {
        const match = /^\d+/.exec(source.slice(i));
        const named = match ? null : /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i));
        const field = match?.[0] ?? named?.[0] ?? "0";
        i += field.length;
        tokens.push({ kind: "field", expr: field });
      }
      continue;
    }
    const number = /^\d+(?:\.\d+)?/.exec(source.slice(i));
    if (number) {
      tokens.push({ kind: "number", value: Number(number[0]) });
      i += number[0].length;
      continue;
    }
    const ident = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(i));
    if (ident) {
      tokens.push({ kind: "ident", value: ident[0] });
      i += ident[0].length;
      continue;
    }
    const two = source.slice(i, i + 2);
    if (["==", "!=", "<=", ">=", "&&", "||", "++", "--", "+=", "-=", "*=", "/=", "%="].includes(two)) {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    tokens.push({ kind: "op", value: source[i]! });
    i += 1;
  }
  tokens.push({ kind: "eof" });
  return tokens;
}

function textOf(runtime: Runtime, value: string | number): string {
  return typeof value === "number" ? String(value) : value;
}

function numberOf(runtime: Runtime, value: string | number): number {
  if (typeof value === "number") return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

class Expression {
  private index = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly runtime: Runtime,
  ) {}

  private peek(): Token {
    return this.tokens[this.index]!;
  }

  private at(value: string): boolean {
    const token = this.peek();
    return token.kind === "op" && token.value === value;
  }

  private eat(value: string): boolean {
    if (!this.at(value)) return false;
    this.index += 1;
    return true;
  }

  value(): string | number {
    return this.parseOr();
  }

  private startsPrimary(token: Token): boolean {
    return token.kind === "number" || token.kind === "string" || token.kind === "ident" || token.kind === "field" || (token.kind === "op" && ["(", "-", "+", "!"].includes(token.value));
  }

  private parseOr(): string | number {
    let left = this.parseAnd();
    while (this.eat("||")) left = numberOf(this.runtime, left) || numberOf(this.runtime, this.parseAnd()) ? 1 : 0;
    return left;
  }

  private parseAnd(): string | number {
    let left = this.parseCompare();
    while (this.eat("&&")) left = numberOf(this.runtime, left) && numberOf(this.runtime, this.parseCompare()) ? 1 : 0;
    return left;
  }

  private parseCompare(): string | number {
    let left = this.parseConcat();
    for (;;) {
      const token = this.peek();
      if (token.kind !== "op" || !["==", "!=", "<", "<=", ">", ">="].includes(token.value)) return left;
      this.index += 1;
      const right = this.parseConcat();
      const num = /^(==|!=|<=|>=|<|>)$/.test(token.value) && (typeof left === "number" || typeof right === "number");
      const a: string | number = num ? numberOf(this.runtime, left) : textOf(this.runtime, left);
      const b: string | number = num ? numberOf(this.runtime, right) : textOf(this.runtime, right);
      left = token.value === "==" ? (a === b ? 1 : 0)
        : token.value === "!=" ? (a !== b ? 1 : 0)
        : token.value === "<" ? (a < b ? 1 : 0)
        : token.value === "<=" ? (a <= b ? 1 : 0)
        : token.value === ">" ? (a > b ? 1 : 0)
        : (a >= b ? 1 : 0);
    }
  }

  private parseConcat(): string | number {
    let left = this.parseAdd();
    while (this.startsPrimary(this.peek())) {
      left = textOf(this.runtime, left) + textOf(this.runtime, this.parseAdd());
    }
    return left;
  }

  private parseAdd(): string | number {
    let left = this.parseMul();
    for (;;) {
      if (this.eat("+")) left = numberOf(this.runtime, left) + numberOf(this.runtime, this.parseMul());
      else if (this.eat("-")) left = numberOf(this.runtime, left) - numberOf(this.runtime, this.parseMul());
      else return left;
    }
  }

  private parseMul(): string | number {
    let left = this.parseUnary();
    for (;;) {
      if (this.eat("*")) left = numberOf(this.runtime, left) * numberOf(this.runtime, this.parseUnary());
      else if (this.eat("/")) {
        const divisor = numberOf(this.runtime, this.parseUnary());
        left = divisor === 0 ? 0 : numberOf(this.runtime, left) / divisor;
      } else if (this.eat("%")) {
        const divisor = numberOf(this.runtime, this.parseUnary());
        left = divisor === 0 ? 0 : numberOf(this.runtime, left) % divisor;
      } else return left;
    }
  }

  private parseUnary(): string | number {
    if (this.eat("-")) return -numberOf(this.runtime, this.parseUnary());
    if (this.eat("+")) return numberOf(this.runtime, this.parseUnary());
    if (this.eat("!")) return numberOf(this.runtime, this.parseUnary()) === 0 ? 1 : 0;
    return this.parsePrimary();
  }

  private parsePrimary(): string | number {
    const token = this.tokens[this.index++] ?? { kind: "eof" };
    if (token.kind === "number") return token.value;
    if (token.kind === "string") return token.value;
    if (token.kind === "field") {
      const index = Number(new Expression(tokenizeExpression(token.expr.replace(/[()]/g, "")), this.runtime).value());
      return index === 0 ? this.runtime.line : this.runtime.fields[index - 1] ?? "";
    }
    if (token.kind === "ident") {
      if (this.eat("(")) {
        const args: Array<string | number> = [];
        if (!this.eat(")")) {
          do {
            args.push(this.parseOr());
          } while (this.eat(","));
          this.eat(")");
        }
        if (token.value === "length") return args.length === 0 ? this.runtime.line.length : textOf(this.runtime, args[0]!).length;
        if (token.value === "toupper") return textOf(this.runtime, args[0] ?? "").toUpperCase();
        if (token.value === "tolower") return textOf(this.runtime, args[0] ?? "").toLowerCase();
        if (token.value === "substr") {
          const text = textOf(this.runtime, args[0] ?? "");
          const start = Math.max(0, numberOf(this.runtime, args[1] ?? 1) - 1);
          return args.length >= 3 ? text.slice(start, start + Math.max(0, numberOf(this.runtime, args[2]!))) : text.slice(start);
        }
        if (token.value === "index") {
          const at = textOf(this.runtime, args[0] ?? "").indexOf(textOf(this.runtime, args[1] ?? ""));
          return at < 0 ? 0 : at + 1;
        }
        return "";
      }
      return this.runtime.vars[token.value] ?? "";
    }
    if (token.kind === "op" && token.value === "(") {
      const value = this.parseOr();
      this.eat(")");
      return value;
    }
    return "";
  }
}

function evaluateExpression(source: string, runtime: Runtime): string | number {
  return new Expression(tokenizeExpression(source), runtime).value();
}

function truthy(value: string | number): boolean {
  return typeof value === "number" ? value !== 0 : value.length > 0 && value !== "0";
}

function splitFields(line: string, fs: string): string[] {
  if (fs === " ") return line.trim().split(/\s+/).filter(Boolean);
  return line.split(fs);
}

function executeAction(action: string, runtime: Runtime): void {
  const statements = action
    .split(/[;\n]/)
    .map((item) => item.trim())
    .filter(Boolean);
  for (const statement of statements) {
    if (statement === "next") continue;
    const printMatch = /^print(?:\s+(.*))?$/.exec(statement);
    if (printMatch) {
      const expression = printMatch[1]?.trim() ?? "$0";
      const parts = splitTopLevel(expression, ",").map((part) => textOf(runtime, evaluateExpression(part, runtime)));
      const ofs = textOf(runtime, runtime.vars.OFS ?? " ");
      runtime.output.push(parts.join(ofs));
      continue;
    }
    const update = /^([A-Za-z_][A-Za-z0-9_]*)\s*(\+\+|--|\+=|-=|\*=|\/=|\+?=)\s*(.*)$/.exec(statement);
    if (update) {
      const name = update[1]!;
      const op = update[2]!;
      const old = runtime.vars[name] ?? 0;
      if (op === "++") runtime.vars[name] = numberOf(runtime, old) + 1;
      else if (op === "--") runtime.vars[name] = numberOf(runtime, old) - 1;
      else {
        const right = evaluateExpression(update[3] ?? "", runtime);
        if (op === "=") runtime.vars[name] = right;
        else if (op === "+=") runtime.vars[name] = numberOf(runtime, old) + numberOf(runtime, right);
        else if (op === "-=") runtime.vars[name] = numberOf(runtime, old) - numberOf(runtime, right);
        else if (op === "*=") runtime.vars[name] = numberOf(runtime, old) * numberOf(runtime, right);
        else if (op === "/=") runtime.vars[name] = numberOf(runtime, right) === 0 ? 0 : numberOf(runtime, old) / numberOf(runtime, right);
      }
    }
  }
}

function testPattern(pattern: string | undefined, runtime: Runtime): boolean {
  if (!pattern) return true;
  const regex = /^\/(.*)\/([a-z]*)$/.exec(pattern);
  if (regex) {
    try {
      return new RegExp(regex[1]!, regex[2]).test(runtime.line);
    } catch {
      return runtime.line.includes(regex[1]!);
    }
  }
  return truthy(evaluateExpression(pattern, runtime));
}

/** 执行 AWK 程序；返回逐行输出。 */
export function runAwkLite(program: string, lines: string[], initialFs = /\s+/): string[] {
  const fs = initialFs.source === "\\s+" ? " " : initialFs.source.replace(/\\/g, (ch, offset, text) => (text[offset - 1] === "\\" ? ch : ch));
  const runtime: Runtime = {
    vars: { FS: fs === "\\s+" ? " " : fs, OFS: " ", NR: 0, NF: 0 },
    fields: [],
    line: "",
    output: [],
  };
  const rules = parseRules(program);
  for (const rule of rules.filter((item) => item.kind === "begin")) executeAction(rule.action ?? "", runtime);
  for (let index = 0; index < lines.length; index += 1) {
    runtime.line = lines[index]!;
    runtime.vars.NR = index + 1;
    const separator = textOf(runtime, runtime.vars.FS ?? " ");
    runtime.fields = splitFields(runtime.line, separator);
    runtime.vars.NF = runtime.fields.length;
    for (const rule of rules.filter((item) => item.kind === "normal")) {
      if (!testPattern(rule.pattern, runtime)) continue;
      if (rule.action !== undefined) executeAction(rule.action, runtime);
      else runtime.output.push(runtime.line);
    }
  }
  for (const rule of rules.filter((item) => item.kind === "end")) executeAction(rule.action ?? "", runtime);
  return runtime.output;
}
