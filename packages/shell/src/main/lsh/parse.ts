/**
 * lsh 的语法分析器（v3）。
 *
 * 支持的结构：
 *   · 列表      `a; b && c || d & e`（换行与 `;` 等价）
 *   · 管道      `a | b |& c`，可带 `!` 取反
 *   · 简单命令  赋值前缀 + 词 + 重定向（含 heredoc / here-string）
 *   · 子 shell  `( ... )`
 *   · 命令组    `{ ...; }`
 *   · 条件      `if ...; then ...; elif ...; else ...; fi`
 *   · 循环      `for x in a b; do ...; done`、`while/until ...; do ...; done`
 *   · 函数      `name() { ...; }` 与 `function name { ...; }`
 *   · 分支      `case x in a) ...;; b|c) ...;& esac`
 *   · 条件表达式 `[[ a == b* ]]`、算术命令 `(( i++ ))`
 *   · 算术 for   `for ((i=0; i<n; i++)); do ...; done`
 *
 * v3 的关键变化：**整个源码一次解析**。v2 由 exec.runScript 逐行喂进来，
 * 于是任何跨行结构（Agent 写的脚本天然带换行）都在第二行报「缺少 done」。
 * 换行在这里就是普通的语句分隔符，多行结构由文法自然吃掉。
 *
 * 不做的：`select`、`coproc`。遇到这些结构会报 LSH_UNSUPPORTED，而不是含糊的语法错误。
 */
import { LshSyntaxError, tokenizeScript, type Redirect, type Token, type Word } from "./lexer.js";

/** 词法类型对外再导出（其它模块只 import parse，不必知道文件怎么拆）。 */
export { LshSyntaxError } from "./lexer.js";
export type { Redirect, Word, WordSegment, Quote, RedirectOp, Heredoc } from "./lexer.js";

export interface SimpleCommand {
  kind: "simple";
  words: Word[];
  redirects: Redirect[];
}

export interface SubshellCommand {
  kind: "subshell";
  body: List;
}

export interface GroupCommand {
  kind: "group";
  body: List;
}

export interface IfCommand {
  kind: "if";
  clauses: { cond: List; body: List }[];
  elseBody?: List;
  /** 复合命令自身的重定向（`fi > log`）：作用于整个 if，不是内部某条命令。 */
  redirects?: Redirect[];
}

export interface ForCommand {
  kind: "for";
  name: string;
  words?: Word[];
  body: List;
  /** 算术 for：`for ((init; cond; step))`。三段都按原文字符串保存，执行时求值。 */
  arith?: { init: string; cond: string; step: string };
  redirects?: Redirect[];
}

/** `case x in p) ...;; esac`。 */
export interface CaseCommand {
  kind: "case";
  word: Word;
  arms: CaseArm[];
}

export interface CaseArm {
  /** `a|b)` 里的多个模式。 */
  patterns: Word[];
  body: List;
  /** `;;` 结束本 arm；`;&` 无条件落到下一 arm；`;;&` 继续测试后续模式。 */
  terminator: ";;" | ";&" | ";;&";
}

/** `[[ ... ]]` 条件表达式。 */
export interface CondCommand {
  kind: "cond";
  expr: CondExpr;
}

export type CondExpr =
  | { op: "and"; left: CondExpr; right: CondExpr }
  | { op: "or"; left: CondExpr; right: CondExpr }
  | { op: "not"; expr: CondExpr }
  | { op: "binary"; left: Word; operator: string; right: Word }
  | { op: "unary"; operator: string; operand: Word }
  | { op: "word"; word: Word };

/** `(( expr ))` 算术命令：退出码 = 表达式非零 ? 0 : 1。 */
export interface ArithCommand {
  kind: "arith";
  expr: string;
}

export interface WhileCommand {
  kind: "while";
  until: boolean;
  cond: List;
  body: List;
  redirects?: Redirect[];
}

export interface FuncCommand {
  kind: "func";
  name: string;
  body: Command;
}

export type Command =
  | SimpleCommand
  | SubshellCommand
  | GroupCommand
  | IfCommand
  | ForCommand
  | WhileCommand
  | FuncCommand
  | CaseCommand
  | CondCommand
  | ArithCommand;

export interface Pipeline {
  negate: boolean;
  commands: Command[];
}

export type Connector = ";" | "&&" | "||" | "&";

export interface AndOr {
  connector: Connector;
  pipeline: Pipeline;
}

export type List = AndOr[];

/** 词的字面量（只在文法判定时用：这里还不做展开）。 */
export function wordText(word: Word): string {
  return word.segments.map((segment) => segment.text).join("");
}

/** 词是否「完整地被引号包住」—— 决定关键字能否被识别（`"if"` 不是关键字）。 */
function isBareWord(word: Word): boolean {
  return word.segments.every((segment) => segment.quote === "none") && !word.segments.some((s) => s.expanded);
}

/** 明确不支持的结构：给出可区分的错误码，而不是让 Agent 以为是安全拦截。 */
const UNSUPPORTED_KEYWORDS = new Set(["select", "coproc"]);

class Parser {
  private index = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private next(): Token | undefined {
    return this.tokens[this.index++];
  }

  private skipNewlines(): void {
    while (this.peek()?.kind === "newline") this.index += 1;
  }

  private atOp(op: string): boolean {
    const token = this.peek();
    return token?.kind === "op" && token.op === op;
  }

  private atKeyword(...names: string[]): boolean {
    const token = this.peek();
    if (token?.kind !== "word" || !token.word) return false;
    if (!isBareWord(token.word)) return false;
    return names.includes(wordText(token.word));
  }

  private expectOp(op: string): void {
    this.skipNewlines();
    if (!this.atOp(op)) throw new LshSyntaxError(`缺少 ${op}`, { incomplete: !this.peek() });
    this.index += 1;
  }

  /** 顶层：解析整个列表，遇到终止关键字（then/do/done/fi…）就停。 */
  parseList(stopAt: string[] = []): List {
    const items: List = [];
    let connector: Connector = ";";
    for (;;) {
      this.skipNewlines();
      const token = this.peek();
      if (!token) break;
      if (token.kind === "op" && (token.op === ")" || token.op === "}" || token.op === ";;" || token.op === ";&" || token.op === ";;&")) break;
      if (this.atKeyword(...stopAt)) break;
      const pipeline = this.parsePipeline(stopAt);
      if (!pipeline) break;
      items.push({ connector, pipeline });
      const next = this.peek();
      if (next?.kind === "op" && (next.op === "&&" || next.op === "||" || next.op === "&" || next.op === ";")) {
        connector = next.op as Connector;
        this.index += 1;
        continue;
      }
      if (next?.kind === "newline") {
        // 换行就是 `;`：不消费，交给下一轮 skipNewlines
        connector = ";";
        continue;
      }
      break;
    }
    return items;
  }

  private parsePipeline(stopAt: string[]): Pipeline | null {
    let negate = false;
    if (this.atKeyword("!")) {
      negate = true;
      this.index += 1;
    }
    const commands: Command[] = [];
    for (;;) {
      const command = this.parseCommand(stopAt);
      if (!command) break;
      commands.push(command);
      const token = this.peek();
      if (token?.kind === "op" && (token.op === "|" || token.op === "|&")) {
        this.index += 1;
        this.skipNewlines();
        continue;
      }
      break;
    }
    if (commands.length === 0) return null;
    return { negate, commands };
  }

  private parseCommand(stopAt: string[]): Command | null {
    const token = this.peek();
    if (!token) return null;
    if (token.kind === "op" && token.op === "(") {
      this.index += 1;
      const body = this.parseList([")"]);
      this.expectOp(")");
      return this.attachTrailingRedirects({ kind: "subshell", body });
    }
    if (token.kind === "op" && token.op === "{") {
      this.index += 1;
      const body = this.parseList(["}"]);
      this.expectOp("}");
      return this.attachTrailingRedirects({ kind: "group", body });
    }
    if (token.kind === "word" && token.word) {
      const keyword = isBareWord(token.word) ? wordText(token.word) : "";
      if (keyword && UNSUPPORTED_KEYWORDS.has(keyword)) {
        throw new LshSyntaxError(`不支持的语法：${keyword}（请改用 if/test 或数组外的写法）`, { code: "LSH_UNSUPPORTED" });
      }
      // 函数定义：name ( ) 或 function name
      if (this.atKeyword("function")) {
        this.index += 1;
        const nameToken = this.next();
        if (nameToken?.kind !== "word" || !nameToken.word) throw new LshSyntaxError("function 缺少名字");
        if (this.atOp("(")) {
          this.index += 1;
          this.expectOp(")");
        }
        this.skipNewlines();
        const body = this.parseCommand(stopAt);
        if (!body) throw new LshSyntaxError("函数缺少函数体", { incomplete: true });
        return { kind: "func", name: wordText(nameToken.word), body };
      }
      if (keyword && this.tokens[this.index + 1]?.kind === "op" && this.tokens[this.index + 1]?.op === "(") {
        const after = this.tokens[this.index + 2];
        if (after?.kind === "op" && after.op === ")") {
          this.index += 3;
          this.skipNewlines();
          const body = this.parseCommand(stopAt);
          if (!body) throw new LshSyntaxError("函数缺少函数体", { incomplete: true });
          return { kind: "func", name: keyword, body };
        }
      }
      if (keyword === "if") return this.attachTrailingRedirects(this.parseIf());
      if (keyword === "for") return this.attachTrailingRedirects(this.parseFor());
      if (keyword === "while" || keyword === "until") return this.attachTrailingRedirects(this.parseWhile());
      if (keyword === "case") return this.attachTrailingRedirects(this.parseCase());
    }
    if (token.kind === "word" && token.word && isBareWord(token.word) && wordText(token.word) === "[[") {
      return this.parseCond();
    }
    if (token.kind === "op" && token.op === "((") {
      return this.parseArith();
    }
    if (token.kind === "op") return null;
    return this.parseSimple();
  }

  private parseIf(): IfCommand {
    this.index += 1; // if
    const clauses: { cond: List; body: List }[] = [];
    const cond = this.parseList(["then"]);
    this.expectKeyword("then");
    const body = this.parseList(["elif", "else", "fi"]);
    clauses.push({ cond, body });
    for (;;) {
      this.skipNewlines();
      if (this.atKeyword("elif")) {
        this.index += 1;
        const elifCond = this.parseList(["then"]);
        this.expectKeyword("then");
        const elifBody = this.parseList(["elif", "else", "fi"]);
        clauses.push({ cond: elifCond, body: elifBody });
        continue;
      }
      break;
    }
    let elseBody: List | undefined;
    this.skipNewlines();
    if (this.atKeyword("else")) {
      this.index += 1;
      elseBody = this.parseList(["fi"]);
    }
    this.expectKeyword("fi");
    return { kind: "if", clauses, ...(elseBody ? { elseBody } : {}) };
  }

  private parseFor(): ForCommand {
    this.index += 1; // for
    this.skipNewlines();
    // 算术 for：`for ((init; cond; step)); do ...; done`
    if (this.atOp("((")) return this.parseForArith();
    const nameToken = this.next();
    if (nameToken?.kind !== "word" || !nameToken.word) throw new LshSyntaxError("for 缺少变量名", { incomplete: !nameToken });
    let words: Word[] | undefined;
    if (this.atKeyword("in")) {
      this.index += 1;
      words = [];
      for (;;) {
        const token = this.peek();
        if (!token || token.kind !== "word" || !token.word) break;
        if (isBareWord(token.word) && wordText(token.word) === "do") break;
        words.push(token.word);
        this.index += 1;
      }
    }
    this.skipNewlines();
    if (this.atOp(";")) this.index += 1;
    this.skipNewlines();
    this.expectKeyword("do");
    const body = this.parseList(["done"]);
    this.expectKeyword("done");
    return { kind: "for", name: wordText(nameToken.word), ...(words ? { words } : {}), body };
  }

  /** 读 `(( ... ))` 里的三段（以 `;` 分隔）并返回原文。 */
  private readArithParts(): [string, string, string] {
    const parts: string[] = [""];
    for (;;) {
      const token = this.next();
      if (!token) throw new LshSyntaxError("算术表达式没有闭合", { incomplete: true });
      if (token.kind === "op" && token.op === "))") break;
      if (token.kind === "op" && token.op === ";") {
        parts.push("");
        continue;
      }
      const text = token.kind === "word" && token.word ? wordText(token.word) : (token.op ?? "");
      // 词之间要补空格：`i < 3` 被切成 i / < / 3，拼回去必须还原成可解析的表达式
      parts[parts.length - 1] = parts[parts.length - 1] ? parts[parts.length - 1] + " " + text : text;
    }
    return [parts[0] ?? "", parts[1] ?? "", parts[2] ?? ""];
  }

  private parseForArith(): ForCommand {
    this.index += 1; // ((
    const [init, cond, step] = this.readArithParts();
    this.skipNewlines();
    if (this.atOp(";")) this.index += 1;
    this.skipNewlines();
    this.expectKeyword("do");
    const body = this.parseList(["done"]);
    this.expectKeyword("done");
    return { kind: "for", name: "", body, arith: { init, cond, step } };
  }

  private parseArith(): ArithCommand {
    this.index += 1; // ((
    const [expr] = this.readArithParts();
    return { kind: "arith", expr };
  }

  /** `case 词 in 模式) 列表;; ... esac` */
  private parseCase(): CaseCommand {
    this.index += 1; // case
    this.skipNewlines();
    const wordToken = this.next();
    if (wordToken?.kind !== "word" || !wordToken.word) throw new LshSyntaxError("case 缺少要匹配的词", { incomplete: !wordToken });
    this.skipNewlines();
    this.expectKeyword("in");
    const arms: CaseArm[] = [];
    for (;;) {
      this.skipNewlines();
      if (this.atKeyword("esac")) break;
      // 模式列表：a|b|c)
      const patterns: Word[] = [];
      for (;;) {
        const token = this.next();
        if (!token) throw new LshSyntaxError("case 缺少 esac", { incomplete: true });
        if (token.kind === "word" && token.word) {
          /**
           * `*)` 这种写法里，词法器把 `)` 粘进了词（`)` 只在字母数字后才独立成运算符，
           * 而 `*` 不是）。所以这里要把结尾的 `)` 剥下来当模式列表的终止符。
           */
          const text = wordText(token.word);
          if (text.endsWith(")")) {
            const head = text.slice(0, -1);
            if (head) patterns.push({ segments: [{ text: head, quote: "none" }] });
            break;
          }
          patterns.push(token.word);
        } else if (token.kind === "op" && token.op === ")") break;
        else if (token.kind === "op" && token.op === "|") continue;
      }
      const body = this.parseList(["esac"]);
      const terminatorToken = this.peek();
      let terminator: CaseArm["terminator"] = ";;";
      if (terminatorToken?.kind === "op" && (terminatorToken.op === ";;" || terminatorToken.op === ";&" || terminatorToken.op === ";;&")) {
        terminator = terminatorToken.op;
        this.index += 1;
      }
      arms.push({ patterns, body, terminator });
      if (this.atKeyword("esac")) break;
    }
    this.expectKeyword("esac");
    return { kind: "case", word: wordToken.word, arms };
  }

  /**
   * `[[ ... ]]`：词之间不做字段分词，右侧模式不展开通配。
   *
   * 与 test/[ 的差别正是这一点：`[[ $x == a* ]]` 里 a* 是模式而不是文件名列表，
   * 所以必须有自己的解析器，不能把内容拆出来喂给 test 内建。
   */
  private parseCond(): CondCommand {
    this.index += 1; // [[
    const expr = this.parseCondOr();
    this.skipNewlines();
    if (!this.atCondClose()) throw new LshSyntaxError("[[ 缺少 ]]", { incomplete: !this.peek() });
    this.index += 1; // ]]
    return { kind: "cond", expr };
  }

  private atCondClose(): boolean {
    const token = this.peek();
    return token?.kind === "word" && Boolean(token.word) && isBareWord(token.word!) && wordText(token.word!) === "]]";
  }

  private parseCondOr(): CondExpr {
    let left = this.parseCondAnd();
    for (;;) {
      this.skipNewlines();
      const token = this.peek();
      if (token?.kind === "op" && token.op === "||") {
        this.index += 1;
        left = { op: "or", left, right: this.parseCondAnd() };
        continue;
      }
      return left;
    }
  }

  private parseCondAnd(): CondExpr {
    let left = this.parseCondNot();
    for (;;) {
      this.skipNewlines();
      const token = this.peek();
      if (token?.kind === "op" && token.op === "&&") {
        this.index += 1;
        left = { op: "and", left, right: this.parseCondNot() };
        continue;
      }
      return left;
    }
  }

  private parseCondNot(): CondExpr {
    this.skipNewlines();
    const token = this.peek();
    if (token?.kind === "word" && token.word && isBareWord(token.word) && wordText(token.word) === "!") {
      this.index += 1;
      return { op: "not", expr: this.parseCondNot() };
    }
    if (token?.kind === "op" && token.op === "(") {
      this.index += 1;
      const inner = this.parseCondOr();
      this.skipNewlines();
      if (this.atOp(")")) this.index += 1;
      return inner;
    }
    return this.parseCondPrimary();
  }

  /** 一个操作数（词）或「一元/二元运算」。 */
  private parseCondPrimary(): CondExpr {
    this.skipNewlines();
    const first = this.next();
    if (!first || first.kind !== "word" || !first.word) throw new LshSyntaxError("[[ 里缺少操作数", { incomplete: !first });
    const text = wordText(first.word);
    const unaryOps = new Set(["-z", "-n", "-f", "-d", "-e", "-r", "-w", "-x", "-s", "-L", "-p", "-S", "-b", "-c", "-t", "-v", "-o", "-a"]);
    if (isBareWord(first.word) && unaryOps.has(text)) {
      const operand = this.next();
      if (!operand || operand.kind !== "word" || !operand.word) throw new LshSyntaxError(`${text} 缺少操作数`, { incomplete: !operand });
      return { op: "unary", operator: text, operand: operand.word };
    }
    this.skipNewlines();
    const operatorToken = this.peek();
    // `<` `>` 在 [[ ]] 里是字符串比较，但词法器把它们切成了重定向运算符，所以两种 token 都要认
    const operator =
      operatorToken?.kind === "word" && operatorToken.word
        ? wordText(operatorToken.word)
        : operatorToken?.kind === "op" && (operatorToken.op === "<" || operatorToken.op === ">")
          ? operatorToken.op
          : "";
    const binaryOps = new Set(["=", "==", "!=", "=~", "-eq", "-ne", "-lt", "-le", "-gt", "-ge", "-nt", "-ot", "-ef", "<", ">"]);
    if (operator && binaryOps.has(operator)) {
      this.index += 1;
      const right = this.next();
      if (!right || right.kind !== "word" || !right.word) throw new LshSyntaxError(`${operator} 缺少右操作数`, { incomplete: !right });
      return { op: "binary", left: first.word, operator, right: right.word };
    }
    return { op: "word", word: first.word };
  }

  private parseWhile(): WhileCommand {
    const until = this.atKeyword("until");
    this.index += 1;
    const cond = this.parseList(["do"]);
    this.expectKeyword("do");
    const body = this.parseList(["done"]);
    this.expectKeyword("done");
    return { kind: "while", until, cond, body };
  }

  private expectKeyword(name: string): void {
    this.skipNewlines();
    if (this.atOp(";")) this.index += 1;
    this.skipNewlines();
    if (!this.atKeyword(name)) throw new LshSyntaxError(`缺少 ${name}`, { incomplete: !this.peek() });
    this.index += 1;
  }

  /**
   * 把紧跟在复合命令后面的重定向挂到它身上：`done <<EOF` / `done > log` / `esac 2> err`。
   *
   * 为什么必须在复合命令上接：bash 里 `while ...; done < file` 的输入是**整个循环**的 stdin，
   * 不是循环体里某条命令的。旧解析把它当成「另一条空命令的重定向」，
   * 于是 `while read l; do ...; done <<EOF` 的 read 拿不到任何内容（探针 read-heredoc 失败）。
   */
  private attachTrailingRedirects<T extends Command>(command: T): T {
    const redirects: Redirect[] = [];
    for (;;) {
      const token = this.peek();
      if (!token || token.kind !== "op") break;
      const op = token.op ?? "";
      if (op === "fd>&" || op === "fd>&-" || op === "2>&1" || op === "1>&2" || op === ">&1" || op === ">&2") {
        this.index += 1;
        redirects.push({
          op: op as Redirect["op"],
          target: { segments: [{ text: "", quote: "none" }] },
          ...(token.fd !== undefined ? { fd: token.fd } : {}),
          ...(token.dup !== undefined ? { dup: token.dup } : {}),
        });
        continue;
      }
      const needsTarget =
        op === ">" || op === ">>" || op === "2>" || op === "2>>" || op === "&>" || op === "&>>" ||
        op === "<" || op === "<<" || op === "<<-" || op === "<<<" || op === ">|" ||
        op === "fd>" || op === "fd>>" || op === "fd<";
      if (!needsTarget) break;
      this.index += 1;
      const targetToken = this.next();
      if (!targetToken || targetToken.kind !== "word" || !targetToken.word) {
        throw new LshSyntaxError(`${op} 后面缺少目标`, { incomplete: !targetToken });
      }
      const normalized = op === "<<-" ? "<<" : op === ">|" ? ">" : op;
      const heredoc =
        normalized === "<<"
          ? (targetToken.heredoc ?? {
              delimiter: wordText(targetToken.word),
              stripTabs: op === "<<-",
              quoted: targetToken.word.segments.some((segment) => segment.quote !== "none"),
              body: "",
            })
          : undefined;
      redirects.push({
        op: normalized as Redirect["op"],
        target: targetToken.word,
        ...(heredoc ? { heredoc } : {}),
        ...(token.fd !== undefined ? { fd: token.fd } : {}),
      });
    }
    if (redirects.length === 0) return command;
    return { ...command, redirects } as T;
  }

  private parseSimple(): SimpleCommand {
    const words: Word[] = [];
    const redirects: Redirect[] = [];
    for (;;) {
      const token = this.peek();
      if (!token) break;
      if (token.kind === "newline") break;
      if (token.kind === "op") {
        /**
         * 数组字面量 `a=(x y z)`：这里的 `)` 属于赋值，不是「命令结束」。
         *
         * 旧解析读到 `)` 就 break，剩下的词被静默丢弃——表现是
         * `a=(x y z); echo hi` 里 `echo hi` 整条消失（探针 array-* 全灭）。
         * 判据看「首个词是否形如 NAME=( / NAME+=(」：只有数组赋值才这样起头。
         */
        if (
          token.op === ")" &&
          words.length > 0 &&
          words.some((word) => /^[A-Za-z_][A-Za-z0-9_]*(\[[^\]]*\])?\+?=\(/.test(wordText(word)))
        ) {
          this.index += 1;
          const last = words[words.length - 1]!;
          words[words.length - 1] = { segments: [...last.segments, { text: ")", quote: "none" }] };
          continue;
        }
        // 2>&1 / 1>&2 / >&1 / >&2 没有目标文件：它们只表示「把哪一路并到哪一路」
        if (token.op === "2>&1" || token.op === "1>&2" || token.op === ">&1" || token.op === ">&2") {
          // 必须推进游标，否则同一个 token 会被无限重读（实测直接把内存吃干）
          this.index += 1;
          redirects.push({ op: token.op, target: { segments: [{ text: "", quote: "none" }] } });
          continue;
        }
        // 通用 fd 复制/关闭同样没有目标文件：`3>&1`、`2>&-`
        if (token.op === "fd>&" || token.op === "fd>&-") {
          this.index += 1;
          redirects.push({
            op: token.op,
            target: { segments: [{ text: "", quote: "none" }] },
            ...(token.fd !== undefined ? { fd: token.fd } : {}),
            ...(token.dup !== undefined ? { dup: token.dup } : {}),
          });
          continue;
        }
        if (
          token.op === ">" ||
          token.op === ">>" ||
          token.op === "2>" ||
          token.op === "2>>" ||
          token.op === "&>" ||
          token.op === "&>>" ||
          token.op === "<" ||
          token.op === "<<" ||
          token.op === "<<-" ||
          token.op === "<<<" ||
          token.op === ">|" ||
          token.op === "fd>" ||
          token.op === "fd>>" ||
          token.op === "fd<"
        ) {
          this.index += 1;
          const targetToken = this.next();
          if (!targetToken || targetToken.kind !== "word" || !targetToken.word) {
            throw new LshSyntaxError(`${token.op} 后面缺少目标`, { incomplete: !targetToken });
          }
          const op = token.op === "<<-" ? "<<" : token.op === ">|" ? ">" : token.op;
          // heredoc 正文由词法器在行尾整体收集并挂在结束标记词上（单一实现）
          const heredoc =
            op === "<<"
              ? (targetToken.heredoc ?? {
                  delimiter: wordText(targetToken.word),
                  stripTabs: token.op === "<<-",
                  quoted: targetToken.word.segments.some((segment) => segment.quote !== "none"),
                  body: "",
                })
              : undefined;
          redirects.push({
            op: op as Redirect["op"],
            target: targetToken.word,
            ...(heredoc ? { heredoc } : {}),
            ...(token.fd !== undefined ? { fd: token.fd } : {}),
          });
          continue;
        }
        break;
      }
      words.push(token.word!);
      this.index += 1;
    }
    if (words.length === 0 && redirects.length === 0) {
      throw new LshSyntaxError("空命令");
    }
    return { kind: "simple", words, redirects };
  }
}

/**
 * 把源码解析成执行列表。
 *
 * 整段源码一次解析：换行由词法器变成 newline token，解析器把它当语句分隔符。
 */
export function parseScript(source: string): { list: List } {
  const { tokens } = tokenizeScript(source);
  const parser = new Parser(tokens);
  const list = parser.parseList();
  return { list };
}
