/**
 * 内建命令的共享类型。
 *
 * 单独成文件是为了切断 builtins ↔ exec 的运行时循环依赖：
 * 两边都只 import 这里的类型，类型在编译后会被完全擦除。
 */
import type { Writable } from "node:stream";
import type { ExecIo, ShellState } from "./exec.js";

export interface BuiltinIo {
  state: ShellState;
  io: ExecIo;
  /** 管道上游内容（已收齐）。 */
  stdin: string;
  /** 实时输出流（`echo` 这类直接写它，长输出才不会全压在内存里）。 */
  out: Writable;
  /** 嵌套深度。 */
  depth: number;
  /**
   * 共享的 stdin 游标：`while read` 需要逐行消费同一份 stdin（每次 read 取下一行）。
   *
   * 为什么不能只靠 `stdin: string`：管道里的内建段是整段收完再喂的，
   * 若每次 `read` 都从同一个字符串开头取，`while read` 就会永远读到第一行（死循环）。
   * exec 负责在建管道时创建并共享这个对象，内建只推进 pos。
   * `lines` 是预先切好的行（exec 侧按 heredoc / here-string / `< file` / 管道切分），
   * `pos` 是下一行下标。
   */
  stdinCursor?: { lines: string[]; pos: number };
  /**
   * 派发执行一条命令（由 exec 注入）。
   *
   * 为什么内建需要它：`xargs` 的语义是「把 stdin 的条目拼成命令并**执行**」，
   * 旧实现只把命令拼成字符串打印出来（`xargs -n1 echo` 输出 `echo a` 而不是 `a`）——
   * 那不是「少支持一个选项」，是命令根本没干活。
   * `find -exec` 同理。没有注入时内建应明确提示不可用，而不是假装成功。
   */
  run?: (argv: string[]) => Promise<{ out: string; code: number }>;
}

export interface BuiltinResult {
  /** 追加输出（多数命令直接写 io.out，返回空即可）。 */
  out?: string;
  err?: string;
  code: number;
}

export type Builtin = (args: string[], io: BuiltinIo, rawArgs: string[]) => BuiltinResult | Promise<BuiltinResult>;
