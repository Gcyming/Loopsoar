/**
 * 运行日志落盘（移动端宿主）：把内核事件以 JSONL 追加到 <dataDir>/runs/ 下、按会话分文件。
 *
 * 与桌面壳（shell/src/main/runLogStore.ts）同一套机制，本文件是宿主侧平移——
 * mobile-host 不 import packages/shell（总纲硬约束：内核零 Electron，仅 shell 可碰）。
 *
 * 为什么按会话分文件而不是一个全局日志：会话删除/导出只需动一个文件；
 * 单个会话的日志可独立截断（长会话再大也只影响自己）；多端并发写不同会话互不干扰。
 *
 * 注意 seq 是内核级全局单调、跨会话唯一的，所以单个会话文件里的 seq 合法跳号：
 * 读取时必须关闭「同文件连续」缺口检测，否则会把其它会话的事件误报成本会话缺帧。
 *
 * 写入去重与补洞由 loopsoar-core/engine 的 appendEventStream/planAppend 承担：
 * 同 seq 已存 → 跳过（内容不同记 conflicts，绝不把两份历史接成一条）；
 * seq 落在磁盘既有空洞 → 允许补写。宿主只负责文件路径与失败记账（fail-visible）。
 */
import fs from "node:fs";
import path from "node:path";
import type { JournalReadResult, KernelEvent } from "loopsoar-core/engine";
import { appendEventStream, planAppend, readJournal, type JournalSink } from "loopsoar-core/engine";
import { sanitizeSessionId } from "./sessionId.js";

export interface RunLogStats {
  written: number;
  skipped: number;
  conflicts: number;
  failed: number;
}

export class RunLogStore {
  private readonly dir: string;
  private readonly streams = new Map<string, ReturnType<typeof appendEventStream>>();
  private readonly stats: RunLogStats = { written: 0, skipped: 0, conflicts: 0, failed: 0 };

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, "runs");
    fs.mkdirSync(this.dir, { recursive: true });
  }

  fileOf(sessionId: string): string {
    // 会话 id 必须按契约净化：这是唯一把外部 id 拼进路径的地方。
    return path.join(this.dir, sanitizeSessionId(sessionId) + ".jsonl");
  }

  /** 读取某会话的完整运行日志（含坏行与缺口，交给调用方决定怎么呈现）。 */
  read(sessionId: string): JournalReadResult {
    const file = this.fileOf(sessionId);
    if (!fs.existsSync(file)) return { events: [], corrupt: [], lastSeq: 0, gaps: [] };
    try {
      return readJournal(fs.readFileSync(file, "utf8"), { contiguousSeq: false });
    } catch (err) {
      return {
        events: [],
        corrupt: [{ line: 0, error: "读取失败：" + (err instanceof Error ? err.message : String(err)) }],
        lastSeq: 0,
        gaps: [],
      };
    }
  }

  /** 磁盘上有日志的会话 id（启动恢复的扫描范围：没有日志 = 没跑过 = 不用管）。 */
  sessionIds(): string[] {
    try {
      const ids: string[] = [];
      for (const entry of fs.readdirSync(this.dir)) {
        if (!entry.endsWith(".jsonl")) continue;
        const id = sanitizeSessionId(entry.slice(0, entry.length - ".jsonl".length));
        if (id !== null) ids.push(id);
      }
      return ids.sort();
    } catch {
      return [];
    }
  }

  /** 取某会话的追加器（惰性建立；已有内容时以磁盘现状做去重基线）。 */
  stream(sessionId: string): {
    push(event: KernelEvent): void;
    stats(): { written: number; skipped: number; conflicts: number };
  } {
    const existing = this.streams.get(sessionId);
    if (existing) return existing;
    const file = this.fileOf(sessionId);
    const sink: JournalSink = {
      append: (line: string) => {
        try {
          fs.appendFileSync(file, line, "utf8");
          return true;
        } catch {
          this.stats.failed += 1;
          return false;
        }
      },
      size: () => {
        try {
          return fs.statSync(file).size;
        } catch {
          return 0;
        }
      },
    };
    let baseline: KernelEvent[] = [];
    try {
      baseline = this.read(sessionId).events;
    } catch {
      baseline = [];
    }
    const created = appendEventStream(sink, { existing: baseline });
    this.streams.set(sessionId, created);
    return created;
  }

  /** 把内存事件与磁盘日志对齐（启动恢复 / 崩溃后补写）。 */
  reconcile(sessionId: string, events: readonly KernelEvent[]): {
    written: number;
    skipped: number;
    conflicts: number;
  } {
    const disk = this.read(sessionId).events;
    const plan = planAppend(disk, events);
    if (plan.write.length > 0) {
      const stream = this.stream(sessionId);
      for (const event of plan.write) stream.push(event);
    }
    this.stats.written += plan.write.length;
    this.stats.skipped += plan.skipped;
    this.stats.conflicts += plan.conflicts;
    return { written: plan.write.length, skipped: plan.skipped, conflicts: plan.conflicts };
  }

  /** 订阅内核日志并持续追加（返回取消函数）。 */
  attach(kernel: {
    log: {
      subscribe(
        listener: (event: KernelEvent) => void,
        opts?: { cursor?: number; sessionId?: string },
      ): () => void;
      lastSeq(): number;
    };
  }): () => void {
    const off = kernel.log.subscribe((event) => {
      try {
        this.stream(event.sessionId).push(event);
      } catch {
        this.stats.failed += 1;
      }
    }, { cursor: kernel.log.lastSeq() });
    return off;
  }

  statsSnapshot(): RunLogStats {
    const totals = { ...this.stats };
    for (const stream of this.streams.values()) {
      const s = stream.stats();
      totals.written += s.written;
      totals.skipped += s.skipped;
      totals.conflicts += s.conflicts;
    }
    return totals;
  }

  /** 会话删除时清理文件与缓存（避免下次同名会话继承旧日志）。 */
  drop(sessionId: string): boolean {
    this.streams.delete(sessionId);
    try {
      const file = this.fileOf(sessionId);
      if (fs.existsSync(file)) fs.rmSync(file, { force: true });
      return true;
    } catch {
      return false;
    }
  }
}
