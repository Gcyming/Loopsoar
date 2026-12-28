/**
 * printf 内建：支持格式复用、常用转换、宽度/精度、%b/%q 与 -v 写回。
 *
 * 这里不依赖外部 coreutils：没有 Git Bash 的 Windows 也能得到可预测的
 * Bash/GNU 风格输出。未知转换按字面保留，不能假装成功而吞掉格式串。
 */
import type { BuiltinIo, BuiltinResult } from "./types.js";

interface EscapeResult {
  text: string;
  stop: boolean;
}

function decodeEscapes(input: string, argumentMode = false): EscapeResult {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    const next = input[++i];
    if (next === undefined) {
      out += "\\";
      break;
    }
    if (next === "c") return { text: out, stop: true };
    if (next === "x") {
      const match = /^[0-9A-Fa-f]{1,2}/.exec(input.slice(i + 1));
      if (match) {
        out += String.fromCharCode(parseInt(match[0], 16));
        i += match[0].length;
        continue;
      }
    }
    if (next === "u" || next === "U") {
      const count = next === "u" ? 4 : 8;
      const match = new RegExp(`^[0-9A-Fa-f]{1,${count}}`).exec(input.slice(i + 1));
      if (match) {
        out += String.fromCodePoint(parseInt(match[0], 16));
        i += match[0].length;
        continue;
      }
    }
    if (/[0-7]/.test(next)) {
      const match = /^[0-7]{1,3}/.exec(input.slice(i));
      if (match) {
        out += String.fromCharCode(parseInt(match[0], 8));
        i += match[0].length - 1;
        continue;
      }
    }
    const mapped: Record<string, string> = {
      a: "\x07",
      b: "\b",
      e: "\x1b",
      E: "\x1b",
      f: "\f",
      n: "\n",
      r: "\r",
      t: "\t",
      v: "\v",
      "\\": "\\",
      "'": "'",
      '"': '"',
    };
    if (mapped[next] !== undefined) {
      out += mapped[next];
      continue;
    }
    out += "\\" + next;
  }
  return { text: out, stop: false };
}

function toInteger(text: string): number {
  const value = text.trim();
  if (!value) return 0;
  if (/^[+-]?0[xX][0-9a-fA-F]+$/.test(value)) return Number.parseInt(value.replace(/[+-]/, ""), 16) * (value.startsWith("-") ? -1 : 1);
  if (/^[+-]?0[0-7]+$/.test(value)) return Number.parseInt(value.replace(/[+-]/, "").slice(1), 8) * (value.startsWith("-") ? -1 : 1);
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
}

function toBigInt(text: string): bigint {
  const value = text.trim();
  if (!value) return 0n;
  try {
    if (/^[+-]?0[xX][0-9a-fA-F]+$/.test(value)) return BigInt(value);
    if (/^[+-]?0[0-7]+$/.test(value)) {
      const negative = value.startsWith("-");
      const digits = value.replace(/^[+-]?0/, "");
      const parsed = BigInt("0o" + digits);
      return negative ? -parsed : parsed;
    }
    return BigInt(value);
  } catch {
    return BigInt(Math.trunc(Number(value) || 0));
  }
}

function shellQuote(value: string): string {
  if (!value) return "''";
  let out = "";
  for (const ch of value) {
    if (/[A-Za-z0-9_./:@%+,-]/.test(ch)) out += ch;
    else if (ch === "\n") out += "$'\\n'";
    else if (ch === "\t") out += "$'\\t'";
    else out += "\\" + ch;
  }
  return out;
}

function pad(value: string, width: number, left: boolean, zero: boolean, sign = ""): string {
  if (!width || value.length >= width) return sign + value;
  const fill = zero ? "0" : " ";
  const body = fill.repeat(width - value.length - sign.length);
  return left ? sign + value + " ".repeat(width - value.length - sign.length) : sign + body + value;
}

interface Conversion {
  flags: string;
  width?: number;
  precision?: number;
  kind: string;
  next: number;
}

function readConversion(format: string, start: number, argIndex: number): { spec?: Conversion; argIndex: number } {
  let i = start;
  let flags = "";
  while ("-+ #0'".includes(format[i] ?? "\0")) flags += format[i++];
  let width: number | undefined;
  if (format[i] === "*") {
    width = -1;
    i += 1;
  } else {
    const widthMatch = /^\d+/.exec(format.slice(i));
    if (widthMatch) {
      width = Number(widthMatch[0]);
      i += widthMatch[0].length;
    }
  }
  let precision: number | undefined;
  if (format[i] === ".") {
    i += 1;
    if (format[i] === "*") {
      precision = -1;
      i += 1;
    } else {
      const precisionMatch = /^\d*/.exec(format.slice(i));
      precision = Number(precisionMatch?.[0] || "0");
      i += precisionMatch?.[0].length ?? 0;
    }
  }
  const kind = format[i];
  if (!kind || !/[%bqcsdiuoxXfeEgG]/.test(kind)) return { argIndex };
  return { spec: { flags, width, precision, kind, next: i + 1 }, argIndex };
}

/** 按 Bash/GNU 习惯执行 printf 格式；格式会被复用直到参数耗尽。 */
export function formatPrintf(format: string, args: string[]): string {
  let output = "";
  let argIndex = 0;
  let passes = 0;
  const hasConversions = /%(?!%)/.test(format);
  do {
    const passStart = argIndex;
    let i = 0;
    while (i < format.length) {
      if (format[i] === "\\") {
        const decoded = decodeEscapes(format.slice(i));
        output += decoded.text;
        if (decoded.stop) return output;
        i = format.length;
        break;
      }
      if (format[i] !== "%") {
        output += format[i++];
        continue;
      }
      if (format[i + 1] === "%") {
        output += "%";
        i += 2;
        continue;
      }
      const parsed = readConversion(format, i + 1, argIndex);
      if (!parsed.spec) {
        output += "%";
        i += 1;
        continue;
      }
      const spec = parsed.spec;
      i = spec.next;
      let width = spec.width;
      if (width === -1) {
        width = toInteger(args[argIndex++] ?? "0");
      }
      let precision = spec.precision;
      if (precision === -1) {
        precision = toInteger(args[argIndex++] ?? "0");
      }
      const value = args[argIndex++] ?? "";
      if (spec.kind === "b") {
        const decoded = decodeEscapes(value, true);
        output += pad(decoded.text, Math.abs(width ?? 0), (width ?? 0) < 0 || spec.flags.includes("-"), spec.flags.includes("0"));
        if (decoded.stop) return output;
        continue;
      }
      if (spec.kind === "q") {
        output += pad(shellQuote(value), Math.abs(width ?? 0), (width ?? 0) < 0 || spec.flags.includes("-"), false);
        continue;
      }
      if (spec.kind === "c") {
        output += pad([...value][0] ?? "", Math.abs(width ?? 0), (width ?? 0) < 0 || spec.flags.includes("-"), false);
        continue;
      }
      if (spec.kind === "s") {
        let text = precision === undefined ? value : value.slice(0, Math.max(0, precision));
        if (width) text = pad(text, Math.abs(width), width < 0 || spec.flags.includes("-"), spec.flags.includes("0"));
        output += text;
        continue;
      }

      const number = Number(value.trim() || "0");
      const numeric = Number.isFinite(number) ? number : 0;
      let sign = "";
      let rendered = "";
      if (spec.kind === "d" || spec.kind === "i") {
        const integer = toBigInt(value);
        sign = integer < 0n ? "-" : spec.flags.includes("+") ? "+" : spec.flags.includes(" ") ? " " : "";
        rendered = String(integer < 0n ? -integer : integer);
      } else if (spec.kind === "u" || spec.kind === "o" || spec.kind === "x" || spec.kind === "X") {
        const integer = BigInt.asUintN(64, toBigInt(value));
        rendered = spec.kind === "u" ? String(integer) : integer.toString(spec.kind === "o" ? 8 : 16);
        if (spec.kind === "X") rendered = rendered.toUpperCase();
        if (spec.flags.includes("#") && spec.kind === "o" && !rendered.startsWith("0")) rendered = "0" + rendered;
        if (spec.flags.includes("#") && (spec.kind === "x" || spec.kind === "X") && integer !== 0n) rendered = (spec.kind === "X" ? "0X" : "0x") + rendered;
      } else {
        const p = precision ?? 6;
        if (spec.kind === "f") rendered = numeric.toFixed(p);
        else if (spec.kind === "e" || spec.kind === "E") {
          rendered = numeric.toExponential(p)
            .replace("e", spec.kind === "E" ? "E" : "e")
            .replace(/e([+-])(\d)$/, "e$10$2");
        }
        else rendered = numeric.toPrecision(Math.max(1, p));
        if (numeric < 0) {
          sign = "-";
          rendered = rendered.replace(/^-/, "");
        } else if (spec.flags.includes("+")) sign = "+";
        else if (spec.flags.includes(" ")) sign = " ";
      }
      if (precision !== undefined && /[diuoxX]/.test(spec.kind)) {
        rendered = rendered.padStart(Math.max(0, precision), "0");
      }
      if (width) rendered = pad(rendered, Math.abs(width), width < 0 || spec.flags.includes("-"), spec.flags.includes("0") && !spec.flags.includes("-"), sign);
      else rendered = sign + rendered;
      output += rendered;
    }
    passes += 1;
    if (!hasConversions || argIndex >= args.length || argIndex === passStart) break;
  } while (passes < 10_000);
  return output;
}

/** `printf [-v var] format [args...]`。 */
export function runPrintf(args: string[], io: BuiltinIo): BuiltinResult {
  let target = "";
  let index = 0;
  if (args[0] === "-v") {
    target = args[1] ?? "";
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(target)) return { err: "printf: -v 需要合法变量名\n", code: 2 };
    index = 2;
  } else if (args[0] === "--") {
    index = 1;
  }
  if (!args[index]) return { err: "printf: 需要格式\n", code: 2 };
  const output = formatPrintf(args[index]!, args.slice(index + 1));
  if (target) {
    io.state.env[target] = output;
    return { code: 0 };
  }
  return { out: output, code: 0 };
}
