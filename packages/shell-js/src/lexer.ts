/**
 * 词法分析：把一行 shell 文本切成 token（带引号语义，而不是「先切再猜」）。
 *
 * 为什么不用正则 split：引号与转义决定了「空格是不是分隔符」，
 * 先按空格切再拼回去，永远会输在 'a b'、"a\"b"、$'\\n' 这些地方。
 * 这里一遍扫完，同时产出三种信息：字面片段、是否 quoted、以及重定向目标。
 */

export type Operator = ";" | "&&" | "||" | "|" | "&" | "\n";

export type RedirectOp = ">" | ">>" | "<" | "2>" | "2>>" | "&>";

/** 词内片段：quoted 的片段不做 glob/字段拆分，unquoted 的才展开。 */
export interface WordPart {
  text: string;
  quoted: boolean;
  /** 单引号内不展开变量；双引号内展开但不做 glob。 */
  expand: boolean;
}

export interface Word {
  kind: "word";
  parts: WordPart[];
  /** 原文（诊断/错误提示用）。 */
  raw: string;
}

export interface Redirect {
  kind: "redirect";
  op: RedirectOp;
  target: Word;
  /** 原文里的 fd（2> 的 2），默认 1。 */
  fd: number;
}

export interface OpToken {
  kind: "op";
  op: Operator;
}

export type Token = Word | Redirect | OpToken;

export class ShellSyntaxError extends Error {
  constructor(
    message: string,
    public readonly line: string,
    public readonly position: number,
  ) {
    super(message);
    this.name = "ShellSyntaxError";
  }
}

const OPERATORS: Operator[] = ["&&", "||", ";", "|", "&", "\n"];

/**
 * 从 index（指向 "$(" 的 "$" ）开始扫描命令替换，返回结束位置与完整文本。
 *
 * 为什么要自己数括号：$(echo $(date)) 这种嵌套在真 shell 里很常见，
 * 简单 indexOf(")") 会在第一个右括号截断，把 "$(date)" 之外的东西漏到命令行上。
 * 同时要跳过引号内的括号——$(echo "a)b") 里的 ")" 不是结束符。
 */
function scanCommandSub(line: string, start: number, kind: "dollar" | "backtick"): { end: number; text: string } | null {
  if (kind === "dollar") {
    if (line[start] !== "$" || line[start + 1] !== "(") return null;
    let depth = 1;
    let index = start + 2;
    let quote: string | null = null;
    while (index < line.length) {
      const ch = line[index]!;
      if (quote) {
        if (ch === "\\" && quote === '"') {
          index += 2;
          continue;
        }
        if (ch === quote) quote = null;
        index += 1;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        index += 1;
        continue;
      }
      if (ch === "\\") {
        index += 2;
        continue;
      }
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) return { end: index + 1, text: line.slice(start, index + 1) };
      }
      index += 1;
    }
    return null;
  }
  // 反引号：没有嵌套，找到下一个反引号即可
  const close = line.indexOf("\x60", start + 1);
  if (close < 0) return null;
  return { end: close + 1, text: line.slice(start, close + 1) };
}

function isBlank(ch: string): boolean {
  return ch === " " || ch === "\t";
}

function isWordBreak(ch: string): boolean {
  return isBlank(ch) || ch === ";" || ch === "|" || ch === "&" || ch === "<" || ch === ">" || ch === "\n";
}

/**
 * 切分一行。未闭合引号、末尾悬空重定向都会抛 ShellSyntaxError（带位置），
 * 由调用方转成可读提示——shell 不该因为一个引号没闭合就整条会话崩掉。
 */
export function tokenize(line: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  let pendingRedirect: { op: RedirectOp; fd: number } | null = null;

  const pushWord = (word: Word): void => {
    if (pendingRedirect) {
      tokens.push({ kind: "redirect", op: pendingRedirect.op, target: word, fd: pendingRedirect.fd });
      pendingRedirect = null;
      return;
    }
    tokens.push(word);
  };

  while (index < line.length) {
    const ch = line[index]!;

    if (isBlank(ch)) {
      index += 1;
      continue;
    }

    // &> 必须在操作符扫描之前判定：否则 "&" 会先被当成后台操作符吃掉，
    // "&>" 就永远解析不到了（这是一个真实的词法顺序陷阱）。
    if (ch === "&" && line[index + 1] === ">") {
      if (pendingRedirect) throw new ShellSyntaxError("重定向缺少目标文件", line, index);
      pendingRedirect = { op: "&>", fd: 1 };
      index += 2;
      continue;
    }

    // 操作符（长的优先：&& 先于 &）
    let matchedOp: Operator | null = null;
    for (const op of OPERATORS) {
      if (line.startsWith(op, index)) {
        matchedOp = op;
        break;
      }
    }
    if (matchedOp) {
      if (pendingRedirect) throw new ShellSyntaxError("重定向缺少目标文件", line, index);
      tokens.push({ kind: "op", op: matchedOp });
      index += matchedOp.length;
      continue;
    }

    // 重定向：> >> < 2> 2>> &>
    if (ch === ">" || ch === "<") {
      if (pendingRedirect) throw new ShellSyntaxError("重定向缺少目标文件", line, index);
      let op: RedirectOp;
      let width = 1;
      if (line.startsWith(">>", index)) {
        op = ">>";
        width = 2;
      } else {
        op = ch as RedirectOp;
      }
      pendingRedirect = { op, fd: ch === "<" ? 0 : 1 };
      index += width;
      continue;
    }

    // 数字前缀 + > / >>，例如 2> 2>> 1>
    if (ch >= "0" && ch <= "9") {
      const two = line.slice(index, index + 2);
      if (two === "2>" || line.slice(index, index + 3) === "2>>") {
        const isAppend = line.slice(index, index + 3) === "2>>";
        if (pendingRedirect) throw new ShellSyntaxError("重定向缺少目标文件", line, index);
        pendingRedirect = { op: isAppend ? "2>>" : "2>", fd: 2 };
        index += isAppend ? 3 : 2;
        continue;
      }
    }

    // 词：逐片段累积（单引号段 / 双引号段 / 裸字）
    const parts: WordPart[] = [];
    const start = index;
    let raw = "";
    while (index < line.length) {
      const c = line[index]!;
      if (isWordBreak(c)) break;
      if (c === "'") {
        const close = line.indexOf("'", index + 1);
        if (close < 0) throw new ShellSyntaxError("单引号没有闭合", line, index);
        const body = line.slice(index + 1, close);
        parts.push({ text: body, quoted: true, expand: false });
        raw += "'" + body + "'";
        index = close + 1;
        continue;
      }
      if (c === '"') {
        let cursor = index + 1;
        let body = "";
        while (cursor < line.length && line[cursor] !== '"') {
          if (line[cursor] === "\\" && cursor + 1 < line.length) {
            const next = line[cursor + 1]!;
            // 双引号内只有这几个字符有转义意义（POSIX）
            if (next === '"' || next === "\\" || next === "$" || next === "`") {
              body += next;
              cursor += 2;
              continue;
            }
            body += line[cursor];
            body += next;
            cursor += 2;
            continue;
          }
          if (line[cursor] === "$" && line[cursor + 1] === "(") {
            const sub = scanCommandSub(line, cursor, "dollar");
            if (sub) {
              body += sub.text;
              cursor = sub.end;
              continue;
            }
          }
          if (line[cursor] === "\x60") {
            const sub = scanCommandSub(line, cursor, "backtick");
            if (sub) {
              body += sub.text;
              cursor = sub.end;
              continue;
            }
          }
          body += line[cursor];
          cursor += 1;
        }
        if (cursor >= line.length) throw new ShellSyntaxError("双引号没有闭合", line, index);
        parts.push({ text: body, quoted: true, expand: true });
        raw += '"' + body + '"';
        index = cursor + 1;
        continue;
      }
      if (c === "\\") {
        if (index + 1 < line.length) {
          const next = line[index + 1]!;
          parts.push({ text: next, quoted: true, expand: false });
          raw += "\\" + next;
          index += 2;
          continue;
        }
        index += 1;
        continue;
      }
      // 裸字：连续吃到下一个断点；遇到 $( / 反引号要先整段吞掉（里面的空格不是分隔符）
      let body = "";
      while (index < line.length && !isWordBreak(line[index]!)) {
        if (line[index] === "$" && line[index + 1] === "(") {
          const sub = scanCommandSub(line, index, "dollar");
          if (sub) {
            body += sub.text;
            index = sub.end;
            continue;
          }
        }
        if (line[index] === "\x60") {
          const sub = scanCommandSub(line, index, "backtick");
          if (sub) {
            body += sub.text;
            index = sub.end;
            continue;
          }
        }
        body += line[index];
        index += 1;
      }
      if (body.length > 0) {
        parts.push({ text: body, quoted: false, expand: true });
        raw += body;
      }
    }
    if (parts.length === 0) continue;
    pushWord({ kind: "word", parts, raw: raw || parts.map((p) => p.text).join("") });
  }

  if (pendingRedirect) throw new ShellSyntaxError("重定向缺少目标文件", line, line.length);
  return tokens;
}

/** 词的「原文」：去掉引号后的样子，用于错误提示（不用于执行）。 */
export function wordText(word: Word): string {
  return word.parts.map((part) => part.text).join("");
}

/** 单引号/反斜杠保护的片段：不做 glob 的判据。 */
export function hasQuotedPart(word: Word): boolean {
  return word.parts.some((part) => part.quoted);
}
