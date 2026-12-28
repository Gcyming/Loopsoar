/**
 * 复合命令重定向（`{ ...; } &> log`、`if ... fi > out`、循环 `< file`）。
 *
 * 简单命令有独立重定向器；复合命令以前把 redirects 留在 AST 上却没执行。
 * 这里按从左到右的 Bash 语义把 fd1/fd2 绑定到文件、另一路输出或丢弃，
 * 再把子执行器的输出统一收口。
 */
import fs from "node:fs";
import path from "node:path";
import { PassThrough, Readable, type Writable } from "node:stream";
import { expandHeredoc, expandWordArgs, type ExpandContext } from "./expand.js";
import type { ExecIo, ShellState } from "./exec.js";
import type { Redirect } from "./lexer.js";

type Destination =
  | { kind: "outer" }
  | { kind: "outer-err" }
  | { kind: "discard" }
  | { kind: "file"; file: string; append: boolean };

const OUTER: Destination = { kind: "outer" };
const OUTER_ERR: Destination = { kind: "outer-err" };
const DISCARD: Destination = { kind: "discard" };

function destinationKey(destination: Destination): string {
  return destination.kind === "file" ? `file:${destination.append ? "a" : "w"}:${destination.file}` : destination.kind;
}

function resolveTarget(target: string, cwd: string): string {
  if (path.isAbsolute(target)) return path.normalize(target);
  const msys = process.platform === "win32" ? /^\/([A-Za-z])(\/|$)/.exec(target) : null;
  if (msys) return path.normalize(msys[1]!.toUpperCase() + ":\\" + target.slice(3));
  return path.resolve(cwd, target);
}

export interface CompoundRedirectOptions {
  redirects: readonly Redirect[];
  state: ShellState;
  io: ExecIo;
  inStream: Readable | null;
  outStream: Writable;
  expandCtx: ExpandContext;
  execute: (io: ExecIo, input: Readable | null, output: Writable) => Promise<number>;
}

export async function runCompoundRedirect(options: CompoundRedirectOptions): Promise<number> {
  const { redirects, state, io, outStream, expandCtx, execute } = options;
  let stdout: Destination = OUTER;
  let stderr: Destination = OUTER_ERR;
  let inputText: string | undefined;

  for (const redirect of redirects) {
    if (redirect.op === "2>&1") {
      stderr = stdout;
      continue;
    }
    if (redirect.op === "1>&2" || redirect.op === ">&2") {
      stdout = stderr;
      continue;
    }
    if (redirect.op === ">&1") continue;
    if (redirect.op === "<<" || redirect.op === "<<<") {
      if (redirect.op === "<<") {
        const body = redirect.heredoc?.body ?? "";
        inputText = redirect.heredoc && !redirect.heredoc.quoted ? await expandHeredoc(body, expandCtx) : body;
      } else {
        inputText = (await expandWordArgs(redirect.target, expandCtx))[0] ?? "";
      }
      continue;
    }
    const raw = (await expandWordArgs(redirect.target, expandCtx))[0] ?? "";
    const file = resolveTarget(raw, state.cwd);
    if (redirect.op === "<") {
      try {
        inputText = fs.readFileSync(file, "utf8");
      } catch {
        inputText = "";
      }
      continue;
    }
    const append = redirect.op.endsWith(">>");
    if (redirect.op === "&>" || redirect.op === "&>>") {
      stdout = { kind: "file", file, append };
      stderr = stdout;
    } else if (redirect.op === "2>" || redirect.op === "2>>") {
      stderr = { kind: "file", file, append };
    } else if (redirect.op === ">") {
      stdout = { kind: "file", file, append };
    } else if (redirect.op === ">>") {
      stdout = { kind: "file", file, append: true };
    } else if (redirect.op === "fd>&-" && (redirect.fd ?? 1) === 1) {
      stdout = DISCARD;
    } else if (redirect.op === "fd>&-" && (redirect.fd ?? 2) === 2) {
      stderr = DISCARD;
    }
  }

  const collectors = new Map<string, { stream: PassThrough; text: () => string }>();
  const collectorFor = (destination: Destination) => {
    const key = destinationKey(destination);
    let collector = collectors.get(key);
    if (!collector) {
      const stream = new PassThrough();
      let text = "";
      stream.on("data", (chunk: Buffer | string) => {
        text += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      });
      collector = { stream, text: () => text };
      collectors.set(key, collector);
    }
    return collector;
  };
  const outTarget = collectorFor(stdout);
  const errTarget = collectorFor(stderr);
  const bodyIo: ExecIo = { ...io, stdout: outTarget.stream, stderr: errTarget.stream };
  const input = inputText !== undefined ? Readable.from([inputText]) : options.inStream;
  const code = await execute(bodyIo, input, outTarget.stream);

  for (const [key, collector] of collectors) {
    const text = collector.text();
    if (!text) continue;
    if (key === "outer") outStream.write(text);
    else if (key === "outer-err") io.stderr.write(text);
    else if (key === "discard") continue;
    else {
      const split = key.indexOf(":", key.indexOf(":") + 1);
      const append = key.startsWith("file:a:");
      const file = key.slice(split + 1);
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, { flag: append ? "a" : "w" });
      } catch {
        // 与 Bash 一样返回命令状态；错误文本本身不足以覆盖原命令失败。
      }
    }
  }
  return code;
}
