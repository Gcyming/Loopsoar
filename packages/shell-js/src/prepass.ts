/**
 * 命令替换预处理：在**解析之前**把 $(...) 与反引号替换成它们的输出。
 *
 * 为什么必须在解析前做：展开（expand）是同步的纯函数，而执行是异步的。
 * 如果留到 expand 里，就得把一个 Promise 塞进同步函数——那是没法正确实现的。
 * 真 shell 也是这么分的：先做命令替换（可能 spawn），再分词。
 *
 * 关键细节：单引号内不替换（'$(date)' 必须是字面量），双引号内替换。
 * 这个区别是 POSIX 规定的，也是脚本里最容易踩的坑。
 */

const BACKTICK = String.fromCharCode(96);

export interface PrepassOptions {
  /** 执行一段 shell 源码并返回它的 stdout。 */
  run: (source: string) => Promise<string>;
  /** 嵌套深度上限（防止 $(a$(b$(c))) 炸栈）。 */
  maxDepth?: number;
}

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

/**
 * 把命令替换的结果包成「一个词」：不带引号时如果含空格，需要加单引号，
 * 否则替换结果会被再拆成多个参数（POSIX 的字段拆分语义）。
 */
function quoteResult(value: string): string {
  if (value.length === 0) return "''";
  if (!/[\s'"\\$`*?[\]()<>|&;]/.test(value)) return value;
  return "'" + value.split("'").join("'\\''") + "'";
}

export async function expandCommandSubstitution(line: string, opts: PrepassOptions): Promise<string> {
  const maxDepth = opts.maxDepth ?? 8;
  let depth = 0;

  const walk = async (source: string): Promise<string> => {
    depth += 1;
    if (depth > maxDepth) throw new Error("命令替换嵌套过深（上限 " + maxDepth + " 层）");
    let out = "";
    let index = 0;
    let quote: string | null = null;
    while (index < source.length) {
      const ch = source[index]!;
      // 单引号：整段原样搬运（里面的 $ 与反引号都是字面量）
      if (ch === "'" && quote === null) {
        const close = source.indexOf("'", index + 1);
        if (close < 0) {
          out += source.slice(index);
          break;
        }
        out += source.slice(index, close + 1);
        index = close + 1;
        continue;
      }
      if (ch === "\"" && quote === null) {
        quote = "\"";
        out += ch;
        index += 1;
        continue;
      }
      if (ch === "\"" && quote === "\"") {
        quote = null;
        out += ch;
        index += 1;
        continue;
      }
      // 转义：跳过下一个字符（"\$(x)" 是字面量）
      if (ch === "\\" && index + 1 < source.length) {
        out += source.slice(index, index + 2);
        index += 2;
        continue;
      }
      if (ch === "$" && source[index + 1] === "(" && source[index + 2] !== "(") {
        const close = matchParen(source, index + 2);
        if (close < 0) {
          out += ch;
          index += 1;
          continue;
        }
        const inner = source.slice(index + 2, close);
        const nested = await walk(inner);
        const captured = await opts.run(nested);
        out += quoteResult(captured.replace(/\n+$/, ""));
        index = close + 1;
        continue;
      }
      if (ch === BACKTICK) {
        const close = source.indexOf(BACKTICK, index + 1);
        if (close < 0) {
          out += ch;
          index += 1;
          continue;
        }
        const inner = source.slice(index + 1, close);
        const nested = await walk(inner);
        const captured = await opts.run(nested);
        out += quoteResult(captured.replace(/\n+$/, ""));
        index = close + 1;
        continue;
      }
      out += ch;
      index += 1;
    }
    depth -= 1;
    return out;
  };

  return walk(line);
}