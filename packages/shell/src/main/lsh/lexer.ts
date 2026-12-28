/**
 * lsh 的词法器（v3）。
 *
 * v2 的三处硬伤（用户实测：兼容性异常低、转义基本不可用）：
 *   · 双引号里的反斜杠被无条件吞掉 → `echo "a\nb"` 变成 anb；
 *   · heredoc 有两套实现，词法阶段收集的那套被 `void pendingHeredocs` 丢弃；
 *   · 以「行」为单位切词，多行复合结构（for/if/while）在解析器里必然报缺 done。
 *
 * v3 只保留三条规则：
 *   1. **反斜杠原样留在词段里**，由展开阶段按引号上下文决定谁被转义（bash 语义的唯一来源）；
 *      词法器自己只用反斜杠做结构判断（不拆词、不闭合引号、续行）。
 *   2. **heredoc 只有一处实现**：正文在词法阶段一次性吃掉，挂在结束标记那个词上。
 *   3. **整个源码一次切完**：换行就是 newline token，多行结构由解析器负责。
 *
 * 设计原则不变：词法阶段不判语义。只有输入本身畸形（引号未闭合、heredoc 缺结束标记）
 * 才失败，并且标记 `incomplete`，让交互式会话知道「该继续等下一行」而不是报错。
 */

export type Quote = "none" | "single" | "double" | "ansi";

/** 词的一段：记住来源引号，展开阶段据此决定「能不能拆词/能不能展开」。 */
export interface WordSegment {
  text: string;
  quote: Quote;
  /** 这一段是否来自展开（命令替换/参数展开/算术）。 */
  expanded?: boolean;
}

/** 一个词（可由多段拼接）。 */
export interface Word {
  segments: WordSegment[];
}

export interface Heredoc {
  /** 结束标记（去掉引号后的原文）。 */
  delimiter: string;
  /** `<<-`：正文前导 tab 要剥掉。 */
  stripTabs: boolean;
  /** 标记被单/双引号包住时，正文不做展开。 */
  quoted: boolean;
  /** 正文（已按行拼接，含末尾换行）。 */
  body: string;
}

export type RedirectOp =
  | ">"
  | ">>"
  | "&>"
  | "&>>"
  | "2>"
  | "2>>"
  | "2>&1"
  | "1>&2"
  | ">&2"
  | ">&1"
  | "<"
  | "<<" // heredoc（正文挂在结束标记词的 heredoc 字段上）
  | "<<<" // here-string
  /**
   * 通用文件描述符重定向：
   *   · `fd>` / `fd>>` / `fd<`：fd 号写在 op 的 fd 字段里（`3>log`）；
   *   · `fd>&`：把本路输出复制到目标 fd（`echo x >&3`）；
   *   · `fd>&-`：关闭该 fd（`2>&-` 丢弃 stderr）。
   * 旧的 `2>` / `2>&1` 等具名 op 保留：契约测试与已有脚本依赖它们，不做破坏性迁移。
   */
  | "fd>"
  | "fd>>"
  | "fd<"
  | "fd>&"
  | "fd>&-";

export interface Redirect {
  op: RedirectOp;
  target: Word;
  heredoc?: Heredoc;
  /** 源 fd（`3>log` 是 3；`2>&1` 是 2）。缺省按 op 推断。 */
  fd?: number;
  /** 目标 fd（`2>&1` 是 1；`>&3` 是 3）。 */
  dup?: number;
}

export interface Token {
  kind: "word" | "op" | "newline";
  word?: Word;
  op?: string;
  /** `<<` / `<<-` 后面那个结束标记词上挂着的 heredoc（正文已收集）。 */
  heredoc?: Heredoc;
  /** 通用 fd 重定向的源 fd（`3>log` 的 3）。 */
  fd?: number;
  /** 通用 fd 重定向的目标 fd（`2>&1` 的 1）。 */
  dup?: number;
}

/** 错误分类：脚本语法 / 不支持的语法。安全拦截由守卫层（BLOCKED）负责，不在这里。 */
export type LshErrorCode = "LSH_SYNTAX" | "LSH_UNSUPPORTED";

export class LshSyntaxError extends Error {
  readonly code: LshErrorCode;
  /**
   * 输入是否「还没写完」：交互式会话据此显示续行提示，而不是把半截脚本当成错误执行。
   * 只在文件末尾（EOF）遇到未闭合结构时为 true。
   */
  readonly incomplete: boolean;

  constructor(message: string, options: { code?: LshErrorCode; incomplete?: boolean } = {}) {
    super(message);
    this.name = "LshSyntaxError";
    this.code = options.code ?? "LSH_SYNTAX";
    this.incomplete = options.incomplete ?? false;
  }
}

/** 运算符按最长匹配排列（顺序即优先级）。 */
const OPERATORS = [
  "2>&1",
  "1>&2",
  ">&2",
  ">&1",
  "&>>",
  "<<<",
  "&&",
  "||",
  "|&",
  "&>",
  "2>>",
  "<<-",
  ";;&",
  ";;",
  ";&",
  "<<",
  ">>",
  "2>",
  ">|",
  ";",
  "|",
  "&",
  ">",
  "<",
  "(",
  ")",
  "{",
  "}",
];

const isSpace = (ch: string): boolean => ch === " " || ch === "\t" || ch === "\r";

/**
 * `(` `)` `{` `}` 只在「独立成词」时才算运算符。
 *
 * 否则 `echo {a,b}` 会被拆成 `{ ` + `a,b` + ` }`（花括号展开直接失效）。
 *
 * 但 `(` 必须比 `{` 更宽松：bash 里 `(` 是**元字符**，
 *   · `(echo inner)`（左括号后紧跟命令，中间没有空格）是合法子 shell；
 *   · 旧实现要求「后面也必须是边界」，于是 `$( (echo inner) )` 里的 `(echo` 被当成一个词，
 *     报「(echo: 命令未找到」——这正是用户探针 subshell-output 失败的原因。
 * 所以 `(` 只要**前面是边界**就算运算符，不管后面跟什么。
 */
function operatorAllowed(source: string, index: number, op: string): boolean {
  if (op !== "(" && op !== ")" && op !== "{" && op !== "}") return true;
  const before = index === 0 ? " " : source[index - 1];
  const after = index + op.length >= source.length ? " " : source[index + op.length];
  const boundary = (ch: string): boolean =>
    isSpace(ch) || ch === "\n" || ch === ";" || ch === "&" || ch === "|" || ch === "(" || ch === ")";
  const boundaryBefore = boundary(before);
  const boundaryAfter = boundary(after);
  // `a=()` has no inner word after `(`, so the usual `after === ")"` rule would
  // split it into `a=`, `(`, `)`. Keep the opener attached to the assignment;
  // the parser then consumes the matching `)` as the empty array literal.
  if (op === "(" && before === "=") return false;
  // 函数定义 f() 里 "(" 前面紧贴名字：after === ")" 时一律认成运算符。
  if (op === "(") return after === ")" || boundaryBefore;
  // f() 的右括号紧跟名字/左括号，必须认成运算符，否则整个函数定义会变成一个词
  if (op === ")") return boundaryBefore || before === "(" || /[A-Za-z0-9_]/.test(before);
  return boundaryBefore && boundaryAfter;
}

/**
 * 读一段 `$(...)` / `${...}` / `$((...))`，返回结束位置（含收尾括号之后）。
 *
 * 必须自己数括号而不是 `indexOf(")")`：`$(echo $(date))`、`$(a; b)`、`$(echo ")")`
 * 都会让朴素实现在第一个右括号处截断，而剩下的字符会变成语法垃圾。
 */
function readNested(source: string, start: number, open: string, close: string): number {
  let depth = 0;
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "'") {
      // 单引号内不计括号
      const end = source.indexOf("'", i + 1);
      i = end < 0 ? source.length : end + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < source.length && source[j] !== '"') {
        if (source[j] === "\\") j += 1;
        j += 1;
      }
      i = j + 1;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return source.length;
}

export interface LexResult {
  tokens: Token[];
}

/**
 * 切词：整个源码一次切完。
 *
 * heredoc 的正文在遇到声明它的那一行的换行时被整体消费（多行 heredoc 必须这样，
 * 否则正文会被当成命令执行）—— 这是唯一的一处 heredoc 实现。
 */
export function tokenizeScript(source: string): LexResult {
  const tokens: Token[] = [];
  let i = 0;
  /** 本行声明的 heredoc：正文在行尾之后按声明顺序消费。 */
  let pendingHeredocs: { token: Token; heredoc: Heredoc }[] = [];
  /**
   * 是否在 `(( ... ))` 内部（算术命令 / 算术 for）。
   *
   * 为什么需要这个模式：算术表达式里 `i<3`、`i=0`、`i++` 会被普通词法规则切成
   * 重定向 / 赋值 / 自增，`;` 又是语句分隔符。进入模式后只在 `))` 与 `;` 处断开，
   * 其余原样作为词，解析器再把它们拼回完整表达式。
   */
  let inArith = false;

  /** 算术模式里读一个词：遇空白、`;`、`)` 结束；`$((...))` 整体跳过（内部可能含 `))`）。 */
  const readArithWord = (): string => {
    let text = "";
    while (i < source.length) {
      if (isSpace(source[i]!) || source[i] === "\n" || source[i] === ";") break;
      if (source.startsWith("))", i)) break;
      if (source.startsWith("$(", i)) {
        const end = readNested(source, i + 1, "(", ")");
        text += source.slice(i, end);
        i = end;
        continue;
      }
      text += source[i];
      i += 1;
    }
    return text;
  };

  const pushNewline = (): void => {
    tokens.push({ kind: "newline" });
    i += 1;
    if (pendingHeredocs.length === 0) return;
    const pending = pendingHeredocs;
    pendingHeredocs = [];
    for (const item of pending) {
      const lines: string[] = [];
      let closed = false;
      while (i < source.length) {
        const end = source.indexOf("\n", i);
        const rawLine = end < 0 ? source.slice(i) : source.slice(i, end);
        i = end < 0 ? source.length : end + 1;
        const line = rawLine.replace(/\r$/, "");
        const probe = item.heredoc.stripTabs ? line.replace(/^\t+/, "") : line;
        if (probe === item.heredoc.delimiter) {
          closed = true;
          break;
        }
        lines.push(probe);
      }
      if (!closed) {
        // 正文永远不完整：交互式会话应继续等输入，而不是把半截正文当命令执行
        throw new LshSyntaxError(`heredoc 缺少结束标记 ${item.heredoc.delimiter}`, { incomplete: true });
      }
      item.heredoc.body = lines.length > 0 ? lines.join("\n") + "\n" : "";
      item.token.heredoc = item.heredoc;
    }
  };

  while (i < source.length) {
    const ch = source[i]!;
    if (isSpace(ch)) {
      i += 1;
      continue;
    }
    if (ch === "\n") {
      pushNewline();
      continue;
    }
    // 注释：只在词首（两个 token 之间）生效；`a#b` 是文件名，由词内循环原样保留
    if (ch === "#") {
      while (i < source.length && source[i] !== "\n") i += 1;
      continue;
    }
    if (inArith) {
      if (source.startsWith("))", i)) {
        tokens.push({ kind: "op", op: "))" });
        i += 2;
        inArith = false;
        continue;
      }
      if (ch === ";") {
        tokens.push({ kind: "op", op: ";" });
        i += 1;
        continue;
      }
      const text = readArithWord();
      if (text) tokens.push({ kind: "word", word: { segments: [{ text, quote: "none" }] } });
      continue;
    }
    /**
     * `((`：算术命令或算术 for 的开头。
     *
     * 只在「命令位置」进入（行首或 `; && || | (` 之后）：`x=((1))` 这类赋值里的括号
     * 不是算术命令，误判会把后面的内容吃成表达式。
     */
    if (ch === "(" && source[i + 1] === "(") {
      const before = i === 0 ? " " : source[i - 1]!;
      if (isSpace(before) || before === "\n" || before === ";" || before === "&" || before === "|" || before === "(") {
        tokens.push({ kind: "op", op: "((" });
        i += 2;
        inArith = true;
        continue;
      }
    }
    /**
     * 通用 fd 重定向：`3>log`、`4>>log`、`3<in`、`2>&-`、`>&3`、`3>&1`。
     *
     * 为什么必须在 OPERATORS 之前匹配：`2>&-` 会被拆成 `2>` + `&` + `-`，
     * 于是解析器在 `2>` 后找不到目标就报「2> 后面缺少目标」——用户探针
     * redir-fd-close / redir-fd3 / builtin-exec-redirect 全挂在这里。
     */
    {
      const head = /^([0-9]*)(>>|>|<)?(&|$)/.exec(source.slice(i));
      const fdMatch = head && head[1] !== undefined && head[1] !== "" ? head[1] : null;
      const dupMatch = /^&(?:([0-9]+)|-)/.exec(source.slice(i));
      // 形式一：`N>&M` / `N>&-`（数字前缀可选：`>&3` 的 fd 是 1）
      const fdDup = /^([0-9]*)(>&)(-|[0-9]+)/.exec(source.slice(i));
      if (fdDup && (i === 0 || !/[A-Za-z0-9_]/.test(source[i - 1]!))) {
        const srcFd = fdDup[1] ? Number(fdDup[1]) : 1;
        const target = fdDup[3]!;
        if (target === "-") {
          tokens.push({ kind: "op", op: "fd>&-", fd: srcFd });
        } else {
          tokens.push({ kind: "op", op: "fd>&", fd: srcFd, dup: Number(target) });
        }
        i += fdDup[0].length;
        continue;
      }
      // 形式二：`N>file` / `N>>file` / `N<file`（N>=3 才是「新」fd，0/1/2 走原有具名 op）
      const fdFile = /^([0-9]+)(>>|>|<)/.exec(source.slice(i));
      if (fdFile && (i === 0 || !/[A-Za-z0-9_]/.test(source[i - 1]!))) {
        const fd = Number(fdFile[1]);
        if (fd >= 3) {
          const kind = fdFile[2] === ">>" ? "fd>>" : fdFile[2] === ">" ? "fd>" : "fd<";
          tokens.push({ kind: "op", op: kind, fd });
          i += fdFile[0].length;
          continue;
        }
      }
      void fdMatch;
      void dupMatch;
    }
    const op = OPERATORS.find((candidate) => source.startsWith(candidate, i) && operatorAllowed(source, i, candidate));
    if (op) {
      tokens.push({ kind: "op", op });
      i += op.length;
      continue;
    }

    // 一个词：多段引号拼接
    const segments: WordSegment[] = [];
    let literal = "";
    let quote: "none" | "single" | "double" = "none";
    let extglobDepth = 0;
    const flush = (): void => {
      if (literal) segments.push({ text: literal, quote });
      literal = "";
    };

    while (i < source.length) {
      const c = source[i]!;
      if (quote === "none" && (isSpace(c) || c === "\n")) break;
      if (quote === "none") {
        if (extglobDepth > 0) {
          if (c === "(") extglobDepth += 1;
          else if (c === ")") extglobDepth -= 1;
          literal += c;
          i += 1;
          continue;
        }
        if ("@+?!*".includes(c) && source[i + 1] === "(") {
          literal += c + "(";
          extglobDepth = 1;
          i += 2;
          continue;
        }
        const nextOp = OPERATORS.find((candidate) => source.startsWith(candidate, i) && operatorAllowed(source, i, candidate));
        if (nextOp) break;
      }
      if (quote === "single") {
        if (c === "'") {
          flush();
          quote = "none";
          i += 1;
          continue;
        }
        literal += c;
        i += 1;
        continue;
      }
      if (quote === "double") {
        if (c === '"') {
          flush();
          quote = "none";
          i += 1;
          continue;
        }
        if (c === "\\") {
          const next = source[i + 1];
          if (next === "\n") {
            i += 2;
            continue;
          }
          // 反斜杠原样保留：展开阶段按 bash 的双引号规则决定谁被转义
          if (next !== undefined) {
            literal += "\\" + next;
            i += 2;
            continue;
          }
          literal += "\\";
          i += 1;
          continue;
        }
      } else {
        // quote === none
        if (c === "'") {
          flush();
          quote = "single";
          i += 1;
          continue;
        }
        if (c === '"') {
          flush();
          quote = "double";
          i += 1;
          continue;
        }
        if (c === "\\") {
          const next = source[i + 1];
          if (next === "\n") {
            // 续行：吃掉换行
            i += 2;
            continue;
          }
          // 同样原样保留：`a\ b` 必须在分词时算一个词，但 `\n` 的 n 不能被吞
          if (next !== undefined) {
            literal += "\\" + next;
            i += 2;
            continue;
          }
          literal += "\\";
          i += 1;
          continue;
        }
      }

      // $ / ` 在 none 与 double 里都有效（double 里不参与分词，由段 quote 记录）
      if (c === "$") {
        const n1 = source[i + 1];
        if (n1 === "'" && quote === "none") {
          // $'...' ANSI-C 引用：内部原文保留（\n \t \x41 …），展开阶段解码
          let j = i + 2;
          while (j < source.length && source[j] !== "'") {
            if (source[j] === "\\") j += 1;
            j += 1;
          }
          flush();
          segments.push({ text: source.slice(i + 2, j), quote: "ansi" });
          i = Math.min(j + 1, source.length);
          continue;
        }
        if (n1 === '"' && quote === "none") {
          // $"..." 与 "..." 等价（不做本地化）
          i += 1;
          continue;
        }
        if (n1 === "(") {
          // $(( 算术 )) 还是 $( 命令替换
          if (source[i + 2] === "(") {
            const end = readNested(source, i + 2, "(", ")");
            const end2 = source[end] === ")" ? end + 1 : end;
            if (end2 >= source.length && source[end2 - 1] !== ")") throw new LshSyntaxError("算术展开 $(( 没有闭合", { incomplete: true });
            flush();
            segments.push({ text: source.slice(i, end2), quote, expanded: true });
            i = end2;
            continue;
          }
          const end = readNested(source, i + 1, "(", ")");
          if (end >= source.length && source[end - 1] !== ")") throw new LshSyntaxError("命令替换 $( 没有闭合", { incomplete: true });
          flush();
          segments.push({ text: source.slice(i, end), quote, expanded: true });
          i = end;
          continue;
        }
        if (n1 === "{") {
          const end = readNested(source, i + 1, "{", "}");
          if (end >= source.length && source[end - 1] !== "}") throw new LshSyntaxError("参数展开 ${ 没有闭合", { incomplete: true });
          flush();
          segments.push({ text: source.slice(i, end), quote, expanded: true });
          i = end;
          continue;
        }
      }
      if (c === "`") {
        // 反引号命令替换：`cmd`（内部反斜杠可转义 ` 与 \）；单引号分支已在上面 continue
        let j = i + 1;
        while (j < source.length && source[j] !== "`") {
          if (source[j] === "\\") j += 1;
          j += 1;
        }
        flush();
        segments.push({ text: source.slice(i, j + 1), quote, expanded: true });
        i = Math.min(j + 1, source.length);
        continue;
      }
      literal += c;
      i += 1;
    }

    if (quote !== "none") {
      throw new LshSyntaxError(quote === "single" ? "单引号没有闭合" : "双引号没有闭合", { incomplete: true });
    }
    flush();
    if (segments.length === 0) segments.push({ text: "", quote: "none" });
    const token: Token = { kind: "word", word: { segments } };
    tokens.push(token);

    // heredoc 声明：`<<DELIM` 的 DELIM 是紧跟的那个词，正文在行尾消费
    const prev = tokens[tokens.length - 2];
    if (prev?.kind === "op" && (prev.op === "<<" || prev.op === "<<-")) {
      const delimiter = segments.map((segment) => segment.text).join("");
      const quoted = segments.some((segment) => segment.quote !== "none");
      pendingHeredocs.push({ token, heredoc: { delimiter, stripTabs: prev.op === "<<-", quoted, body: "" } });
    }
  }

  if (pendingHeredocs.length > 0) {
    throw new LshSyntaxError("heredoc 缺少正文与结束标记", { incomplete: true });
  }
  if (inArith) throw new LshSyntaxError("算术命令 (( 没有闭合", { incomplete: true });
  return { tokens };
}
