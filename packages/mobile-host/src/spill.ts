/**
 * 宿主侧 spill 存储：工具输出/终端输出过长时落盘，把路径回给模型与前端。
 *
 * 为什么先 writeSync 再提供异步：ChatService 的 spillToolResult 是同步签名（返回路径给截断标注），
 * 而 ExecEngine 的 SpillHandler 是异步签名；两处共用一个实现，避免两套目录约定。
 */
import fs from "node:fs";
import path from "node:path";
import type { SpillHandler } from "loopsoar-mobile-terminal";

function sanitizePart(value: string, fallback: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 48);
  return cleaned || fallback;
}

export interface HostSpillStoreOptions {
  dataDir: string;
  now?: () => number;
}

export interface SpillInput {
  sessionId: string;
  toolName: string;
  text: string;
  toolCallId?: string;
}

export class HostSpillStore {
  readonly dir: string;
  private readonly now: () => number;
  private counter = 0;

  constructor(opts: HostSpillStoreOptions) {
    this.dir = path.join(opts.dataDir, "spill");
    this.now = opts.now ?? (() => Date.now());
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /** 同步落盘：ChatService.spillToolResult 用（返回值直接写进模型的截断标注）。 */
  writeSync(input: SpillInput): string {
    const name = sanitizePart(input.toolName, "tool");
    this.counter += 1;
    const file = path.join(this.dir, name + "-" + this.now() + "-" + this.counter + ".txt");
    fs.writeFileSync(file, input.text, "utf8");
    return file;
  }

  /** 终端 / ExecEngine 用的异步 handler。 */
  readonly handler: SpillHandler = async (request) => {
    const file = this.writeSync({
      sessionId: request.sessionId,
      toolName: request.toolName,
      text: request.text,
    });
    return { path: file };
  };

  /** ChatService 注入签名（对象参数）。 */
  readonly toolResultSpill = (input: { sessionId: string; toolCallId: string; toolName: string; text: string }): string =>
    this.writeSync(input);

  /** 当前 spill 文件数（health/调试用）。 */
  count(): number {
    try {
      return fs.readdirSync(this.dir).filter((name) => name.endsWith(".txt")).length;
    } catch {
      return 0;
    }
  }
}
