/**
 * 语法分析：token 流 → AST（命令列表 / 管道 / 简单命令 / 重定向）。
 *
 * 只实现「够用」的 POSIX 子集，故意不做子 shell、函数、here-doc、case：
 * 这是一个跑在手机里的内建 shell，语法面越窄，出错面越小；
 * 复杂脚本请用户交给 ops_run_code（Node/Python）或者外部 bash。
 *
 * 支持：
 *   ls -la | grep ts > out.txt 2>&1
 *   cd /tmp && pwd || echo fail
 *   echo hi &
 */

import { ShellSyntaxError, tokenize, type Operator, type Redirect, type Word } from "./lexer.js";

export interface RedirectNode {
  op: Redirect["op"];
  fd: number;
  target: Word;
}

export interface SimpleCommand {
  kind: "simple";
  /** 原始词（未做变量/glob 展开；执行期才展开，因为 cwd 会变）。 */
  words: Word[];
  redirects: RedirectNode[];
}

export interface Pipeline {
  kind: "pipeline";
  commands: SimpleCommand[];
  /** 行尾 &：后台执行（本引擎只标注，不真正 detach）。 */
  background: boolean;
}

export type AndOrOp = "&&" | "||";

export interface AndOrList {
  kind: "andor";
  first: Pipeline;
  rest: { op: AndOrOp; pipeline: Pipeline }[];
}

export interface List {
  kind: "list";
  items: AndOrList[];
  background: boolean;
}

/** 解析一行；空行返回 null（调用方直接重画提示符）。 */
export function parse(line: string): List | null {
  const tokens = tokenize(line);
  if (tokens.length === 0) return null;

  let index = 0;
  const items: AndOrList[] = [];
  let trailingBackground = false;

  const peek = (): (typeof tokens)[number] | undefined => tokens[index];

  const parsePipeline = (): Pipeline => {
    const commands: SimpleCommand[] = [];
    let background = false;
    for (;;) {
      const words: Word[] = [];
      const redirects: RedirectNode[] = [];
      for (;;) {
        const token = peek();
        if (!token) break;
        if (token.kind === "word") {
          words.push(token);
          index += 1;
          continue;
        }
        if (token.kind === "redirect") {
          redirects.push({ op: token.op, fd: token.fd, target: token.target });
          index += 1;
          continue;
        }
        break;
      }
      if (words.length === 0 && redirects.length === 0) {
        throw new ShellSyntaxError("管道两侧必须都有命令", line, 0);
      }
      commands.push({ kind: "simple", words, redirects });
      const token = peek();
      if (token && token.kind === "op" && token.op === "|") {
        index += 1;
        continue;
      }
      if (token && token.kind === "op" && token.op === "&") {
        index += 1;
        background = true;
      }
      break;
    }
    return { kind: "pipeline", commands, background };
  };

  while (index < tokens.length) {
    const token = peek();
    if (token && token.kind === "op" && (token.op === ";" || token.op === "\n")) {
      index += 1;
      continue;
    }
    const first = parsePipeline();
    const rest: { op: AndOrOp; pipeline: Pipeline }[] = [];
    for (;;) {
      const next = peek();
      if (!next || next.kind !== "op") break;
      if (next.op === "&&" || next.op === "||") {
        index += 1;
        rest.push({ op: next.op, pipeline: parsePipeline() });
        continue;
      }
      break;
    }
    items.push({ kind: "andor", first, rest });
    const sep = peek();
    if (sep && sep.kind === "op" && sep.op === "&") {
      trailingBackground = true;
      index += 1;
      continue;
    }
    if (sep && sep.kind === "op" && (sep.op === ";" || sep.op === "\n")) {
      index += 1;
      continue;
    }
    if (sep && sep.kind === "op" && (sep.op === "&&" || sep.op === "||")) {
      // 上面循环已经把 && / || 吃完；到这里说明后面没有命令
      throw new ShellSyntaxError("此处需要一个命令", line, 0);
    }
  }

  if (items.length === 0) return null;
  return { kind: "list", items, background: trailingBackground };
}

/** 管道里是否含「会改变 shell 状态」的内建（cd/export/unset/exit）。 */
export function changesShellState(pipeline: Pipeline, builtins: ReadonlySet<string>): boolean {
  return pipeline.commands.some((command) => {
    const head = command.words[0]?.parts.map((part) => part.text).join("") ?? "";
    return head === "cd" || head === "export" || head === "unset" || head === "exit";
  });
}

export type { Operator };
