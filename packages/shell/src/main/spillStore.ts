/**
 * 工具输出溢出落盘（壳层适配）：超长工具结果写到 <dataDir>/spills/，只回灌首尾。
 *
 * 为什么不留全量在内存/上下文：
 *   一次 \`file_read\` 读进 5MB 文本，或一条构建日志几万行，直接回灌会把上下文一次打爆；
 *   而**完全不保留**又让模型无法核对细节。折中：日志文件落盘、上下文只留首尾 + 路径。
 *
 * 约束：
 *   · 文件名带会话与时间戳，便于按会话清理；写入失败返回 undefined（调用方退化为「未落盘」提示）；
 *   · 单文件上限 32MB（防止把磁盘写满）：超限直接不落盘，让上层如实说「未落盘」；
 *   · 与运行日志分目录（runs/ 是事件，spills/ 是工具输出），清理策略不同。
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { sanitizeSessionId } from "./sessionId.js";

/** 单次落盘上限（字符数近似字节；32MB 足够放过任何一次构建日志）。 */
export const MAX_SPILL_BYTES = 32 * 1024 * 1024;

export interface SpillStoreOptions {
  dataDir: string;
  now?: () => number;
}

export class SpillStore {
  private readonly dir: string;
  private readonly now: () => number;
  private written = 0;
  private failed = 0;

  constructor(opts: SpillStoreOptions) {
    this.dir = path.join(opts.dataDir, "spills");
    this.now = opts.now ?? (() => Date.now());
    fs.mkdirSync(this.dir, { recursive: true });
  }

  /**
   * 落盘一段工具输出，返回可读路径（失败返回 undefined）。
   *
   * 返回绝对路径而不是 URL：模型需要的正是「能直接交给 file_read 的路径」，
   * 转换成本由调用方承担，比让模型去猜前缀可靠。
   */
  write(input: { sessionId: string; toolName: string; text: string }): string | undefined {
    const text = input.text ?? "";
    if (text.length === 0 || text.length > MAX_SPILL_BYTES) {
      this.failed += 1;
      return undefined;
    }
    const safeTool = input.toolName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 40) || "tool";
    const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, "-");
    const file = path.join(this.dir, `${sanitizeSessionId(input.sessionId)}-${safeTool}-${stamp}-${randomUUID().slice(0, 8)}.txt`);
    try {
      fs.writeFileSync(file, text, "utf8");
      this.written += 1;
      return file;
    } catch {
      this.failed += 1;
      return undefined;
    }
  }

  stats(): { written: number; failed: number; dir: string } {
    return { written: this.written, failed: this.failed, dir: this.dir };
  }

  /** 会话删除时清理该会话的溢出文件（避免数据目录无限增长）。 */
  dropSession(sessionId: string): number {
    const prefix = `${sanitizeSessionId(sessionId)}-`;
    let removed = 0;
    try {
      for (const name of fs.readdirSync(this.dir)) {
        if (!name.startsWith(prefix)) continue;
        fs.rmSync(path.join(this.dir, name), { force: true });
        removed += 1;
      }
    } catch {
      // 清理失败不影响主流程
    }
    return removed;
  }
}
