/**
 * 内核事件「进行中那一轮」的落盘（重进续读的唯一数据来源）。
 *
 * 为什么需要（缺陷现场）：
 *   `kernel:events`（domains/kernel.ts）只读**内存**的 EventLog；桌面壳启动时是
 *   `new EngineKernel()`（coreServices.ts），从不把磁盘日志装回内存（移动端 bootReplay.ts 会）。
 *   于是「退出重进」后内核事件窗口恒为空 → `planKernelReplay` 拿不到任何 `turn/start`
 *   → 界面只剩 busy 呼吸灯 + 中断按钮，正文要等 `sessions.append` 落库（本轮结束）才一次性出现。
 *
 * 设计（每条都对着一个具体故障）：
 *   · **只存「还没落库的那一轮」**：`turn/start` 建文件（截断上一轮），`turn/end` 立刻删文件。
 *     不变量：文件存在 ⟺ 这个会话有一轮还没进正式历史。于是启动时的恢复代价近似为 0，
 *     也不可能与 `chat.history` 出现双份气泡（历史接管后这里已经没有内容了）。
 *   · **批量写**：流式 token 极密，逐条 appendFileSync 会把 IO 打满。这里攒 64 条或 100ms 落一次，
 *     进程退出前 `flushSync()`。写入失败只记账（日志是旁路事实，绝不能拖垮对话）。
 *   · **只读尾巴**：重进时反向读最多 2000 条 / 2MB（从文件末尾按 64KB 分块往回读），
 *     绝不整份读——长会话可能几万条事件。半行（进程被杀）必须安全丢弃。
 *   · **显式上限**：单文件 8MB 滚动、7 天未更新清理，见 KERNEL_EVENT_LOG_LIMITS。
 *
 * 与 `runs/`（RunLogStore）的分工：那边是完整审计/崩溃恢复日志（永不裁剪），这边是
 * 「重进续读」的窗口日志（随时可删）。两者都订阅同一份 kernel.log，互不依赖。
 */
import fs from "node:fs";
import path from "node:path";
import type { KernelEvent, KernelEventType } from "loopsoar-core/engine";
import { serializeEvent } from "loopsoar-core/engine";
import { sanitizeSessionId } from "./sessionId.js";

/** 全部上限常量集中在这里，改动只改这一处。 */
export const KERNEL_EVENT_LOG_LIMITS = {
  /** 合批：攒够这么多条立刻落盘（流式 token 很密，逐条写会拖慢输出）。 */
  batchMaxEvents: 64,
  /** 合批：最多等这么久（毫秒）落一次。 */
  flushIntervalMs: 100,
  /** 重进时最多读回这么多条事件（够 `planKernelReplay` 重建最后一轮即可）。 */
  tailMaxEvents: 2000,
  /** 重进时最多读回这么多字节（反向分块读的预算）。 */
  tailMaxBytes: 2 * 1024 * 1024,
  /** 反向读的分块大小。 */
  readChunkBytes: 64 * 1024,
  /** 单会话文件上限；超过就滚动成「最后一段可重放窗口」。 */
  maxFileBytes: 8 * 1024 * 1024,
  /** 超过这么久没更新的事件日志，启动时直接清掉（历史早已在 chat.history 里）。 */
  sweepMaxAgeMs: 7 * 24 * 60 * 60 * 1000,
  /** 启动时最多恢复多少个会话（每个会话最多一轮，够 UI 续读）。 */
  restoreMaxSessions: 32,
} as const;

/** 目录名（跟随 dataDir 约定：<dataDir>/runs、<dataDir>/sessions 同级）。 */
export const KERNEL_EVENT_LOG_DIR = "kernel-events";

/**
 * 用到的 fs 子集（显式声明：测试注入临时目录 + 计数包装，不必真的碰用户数据目录）。
 * node:fs 的默认导入结构性满足它。
 */
export interface KernelEventLogFs {
  mkdirSync(dir: string, options: { recursive: true }): unknown;
  writeFileSync(file: string, data: string, encoding: "utf8"): unknown;
  appendFileSync(file: string, data: string, encoding: "utf8"): unknown;
  existsSync(file: string): boolean;
  rmSync(file: string, options: { force: true }): unknown;
  statSync(file: string): { size: number; mtimeMs: number };
  readdirSync(dir: string): string[];
  openSync(file: string, flags: string): number;
  readSync(fd: number, buffer: Uint8Array, offset: number, length: number, position: number): number;
  closeSync(fd: number): void;
}

/** 事件写入端（就是 core 的 EventLog；只要 append 这一件事，便于测试注入）。 */
export interface KernelEventAppender {
  append(
    type: KernelEventType,
    sessionId: string,
    data: unknown,
    meta?: { turn?: number; step?: number },
  ): unknown;
}

/** 订阅端（core 的 EventLog.subscribe + lastSeq）。 */
export interface KernelEventSource {
  subscribe(listener: (event: KernelEvent) => void, opts?: { cursor?: number; sessionId?: string }): () => void;
  lastSeq(): number;
}

export interface KernelEventLogOptions {
  dataDir: string;
  fsImpl?: KernelEventLogFs;
  now?: () => number;
  /** 合批条数（覆盖常量，测试用）。 */
  batchMaxEvents?: number;
  /** 合批窗口（覆盖常量，测试用）。 */
  flushIntervalMs?: number;
}

export interface KernelEventLogStats {
  /** 已写入文件的帧数。 */
  written: number;
  /** 写盘失败次数（只记账，不抛）。 */
  failed: number;
  /** 被丢弃的半行/坏行数。 */
  corrupt: number;
  /** turn/start 建文件次数（= 落盘过的轮次）。 */
  opened: number;
  /** turn/end 收尾删文件次数。 */
  closed: number;
}

export interface KernelTailReadResult {
  events: KernelEvent[];
  /** 因为超过字节/条数预算被截断（首行不可信，已丢弃）。 */
  truncated: boolean;
  /** 末尾半行（进程被杀）——已安全丢弃。 */
  partialTail: boolean;
  /** 解析失败的行数。 */
  corrupt: number;
}

/* --------------------------------- 纯函数：尾部解析 -------------------------------- */

function isKernelEvent(value: unknown): value is KernelEvent {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.seq === "number" &&
    Number.isFinite(record.seq) &&
    typeof record.type === "string" &&
    typeof record.sessionId === "string" &&
    typeof record.ts === "number"
  );
}

/**
 * 把「从文件尾巴读回来的文本」解析成事件（纯函数，可单测）。
 *
 * 三条边界（都在 tests 里钉着）：
 *   ① `truncatedStart`：我们是从中间开始读的，首行可能是半条 JSON → 整行丢弃（绝不拼半行）；
 *   ② 文件没有以换行结尾 = 进程被杀时写了半行 → 最后一段丢弃并计入 partialTail；
 *   ③ 超过 maxEvents 时保留**最后** maxEvents 条（重进只需要最近的一轮）。
 */
export function parseTailText(
  text: string,
  options: { maxEvents?: number; truncatedStart?: boolean } = {},
): { events: KernelEvent[]; partialTail: boolean; corrupt: number } {
  const max = Math.max(1, Math.floor(options.maxEvents ?? KERNEL_EVENT_LOG_LIMITS.tailMaxEvents));
  const chunks = text.split("\n");
  let partialTail = false;
  let partialStart = false;
  if (chunks.length > 0) {
    const last = chunks[chunks.length - 1]!;
    // 以 "\n" 结尾时最后一段是空串；非空说明最后一行没写完（崩溃半行）。
    if (last.trim() !== "") {
      chunks.pop();
      partialTail = true;
    } else {
      chunks.pop();
    }
  }
  const events: KernelEvent[] = [];
  let corrupt = 0;
  for (let index = 0; index < chunks.length; index += 1) {
    const raw = chunks[index]!;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      // 从文件中间开始读时，首行可能是半条 JSON 的尾巴：静默丢弃（不算坏行）。
      if (index === 0 && options.truncatedStart) {
        partialStart = true;
        continue;
      }
      corrupt += 1;
      continue;
    }
    if (!isKernelEvent(parsed)) {
      corrupt += 1;
      continue;
    }
    events.push(parsed);
  }
  const kept = events.length > max ? events.slice(events.length - max) : events;
  void partialStart;
  return { events: kept, partialTail, corrupt };
}

/** 事件窗口里最后一条 turn/start 的下标（-1 = 重建不出任何一轮）。 */
export function lastTurnStartIndex(events: readonly KernelEvent[]): number {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (events[i]?.type === "turn/start") return i;
  }
  return -1;
}

/** 从 startIndex 起累加 assistant/delta 的正文（= 这一轮已生成的正文）。 */
export function accumulateWindowText(events: readonly KernelEvent[], startIndex: number): string {
  let text = "";
  for (let i = Math.max(0, startIndex); i < events.length; i += 1) {
    const event = events[i]!;
    if (event.type !== "assistant/delta") continue;
    const value = (event.data as { text?: unknown } | null)?.text;
    if (typeof value === "string") text += value;
  }
  return text;
}

/** 窗口是否已经收尾过（turn/start 之后有 turn/end）。 */
export function windowSettled(events: readonly KernelEvent[], startIndex: number): boolean {
  for (let i = Math.max(0, startIndex) + 1; i < events.length; i += 1) {
    if (events[i]?.type === "turn/end") return true;
  }
  return false;
}

/* ------------------------------------- 存储本体 ------------------------------------ */

/**
 * 每会话一份 JSONL 的事件窗口日志。
 *
 * 文件生命周期（关键不变量，见文件头）：
 *   turn/start  → 截断并写入（file exists ⟺ 有一轮未落库）
 *   …deltas…    → 批量追加（64 条 / 100ms）
 *   turn/end    → flush 后删除（正式历史已经接管这一轮）
 */
export class KernelEventLog {
  private readonly dir: string;
  private readonly fs: KernelEventLogFs;
  private readonly now: () => number;
  private readonly batchMaxEvents: number;
  private readonly flushIntervalMs: number;
  /** 已开文件（= 有一轮在飞）的会话。 */
  private readonly active = new Set<string>();
  /** 待落盘的文本行。 */
  private readonly buffers = new Map<string, string[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly counters: KernelEventLogStats = {
    written: 0,
    failed: 0,
    corrupt: 0,
    opened: 0,
    closed: 0,
  };
  private detach: (() => void) | null = null;

  constructor(options: KernelEventLogOptions) {
    this.dir = path.join(options.dataDir, KERNEL_EVENT_LOG_DIR);
    this.fs = options.fsImpl ?? (fs as unknown as KernelEventLogFs);
    this.now = options.now ?? (() => Date.now());
    this.batchMaxEvents = Math.max(
      1,
      Math.floor(options.batchMaxEvents ?? KERNEL_EVENT_LOG_LIMITS.batchMaxEvents),
    );
    this.flushIntervalMs = Math.max(0, Math.floor(options.flushIntervalMs ?? KERNEL_EVENT_LOG_LIMITS.flushIntervalMs));
    try {
      this.fs.mkdirSync(this.dir, { recursive: true });
    } catch {
      this.counters.failed += 1;
    }
  }

  /** 会话 → 文件名；非法 id 返回 null（绝不把外部 id 拼进路径，与 RunLogStore 同一道闸）。 */
  pathOf(sessionId: string): string | null {
    const safe = sanitizeSessionId(sessionId);
    if (!safe) return null;
    return path.join(this.dir, `${safe}.jsonl`);
  }

  dirPath(): string {
    return this.dir;
  }

  stats(): KernelEventLogStats {
    return { ...this.counters };
  }

  /**
   * 订阅内核日志并持续落盘。
   *
   * 从 `cursor = lastSeq()` 开始：只写"从现在起"的事件。启动恢复（restoreInto）必须在这之前
   * 完成，否则恢复事件会被当成新事件再写一遍。
   */
  attach(log: KernelEventSource): () => void {
    this.detach?.();
    const off = log.subscribe((event) => this.push(event), { cursor: log.lastSeq() });
    this.detach = off;
    return () => {
      if (this.detach === off) this.detach = null;
      try {
        off();
      } catch {
        // 注销失败不影响退出
      }
    };
  }

  /** 收一条事件（由 attach 逐条喂；也可直接调用，便于测试）。 */
  push(event: KernelEvent): void {
    if (!event || typeof event.type !== "string") return;
    const sessionId = sanitizeSessionId(event.sessionId);
    if (!sessionId) return;
    const type = event.type;
    if (type === "turn/start") {
      // 新的一轮：上一轮早已落库（或已删），这里无条件截断重建。
      this.dropBuffer(sessionId);
      this.openTurn(sessionId, event);
      return;
    }
    if (!this.active.has(sessionId)) {
      // 没有 turn/start 的窗口重放不出任何东西（planKernelReplay 只认 turn/start）：
      // 恢复事件、进度、孤立的 turn/end 一律不落盘，避免留下无法重建的垃圾。
      return;
    }
    const line = `${serializeEvent(event)}\n`;
    const buffer = this.buffers.get(sessionId) ?? [];
    buffer.push(line);
    this.buffers.set(sessionId, buffer);
    if (type === "turn/end") {
      // 正式历史（sessions.append）在这一轮结束后接管：日志使命结束，flush 后删文件。
      this.flush(sessionId);
      this.closeTurn(sessionId);
      return;
    }
    if (buffer.length >= this.batchMaxEvents) this.flush(sessionId);
    else this.schedule();
  }

  /** 立刻把所有待写内容落盘（进程退出前必须调；也用于测试确定性）。 */
  flushSync(): void {
    this.clearTimer();
    for (const sessionId of [...this.buffers.keys()]) this.flush(sessionId);
  }

  /** 合批定时器到点：把所有会话的缓冲写掉。 */
  flushDue(): void {
    this.flushSync();
  }

  /**
   * 读回某会话最后一段事件窗口（反向分块读，最多 tailMaxEvents / tailMaxBytes）。
   * 文件不存在 / 空文件 / 全是坏行 → 空数组（调用方据此保持现状，不把"读不到"当"没发生"）。
   */
  readTail(sessionId: string, options: { maxEvents?: number; maxBytes?: number } = {}): KernelTailReadResult {
    const file = this.pathOf(sessionId);
    const empty: KernelTailReadResult = { events: [], truncated: false, partialTail: false, corrupt: 0 };
    if (!file) return empty;
    let size = 0;
    try {
      if (!this.fs.existsSync(file)) return empty;
      size = this.fs.statSync(file).size;
    } catch {
      return empty;
    }
    if (size <= 0) return empty;
    const maxBytes = Math.max(1, Math.floor(options.maxBytes ?? KERNEL_EVENT_LOG_LIMITS.tailMaxBytes));
    const start = Math.max(0, size - maxBytes);
    const length = size - start;
    let text = "";
    try {
      const fd = this.fs.openSync(file, "r");
      try {
        const chunkSize = Math.min(length, Math.max(1, KERNEL_EVENT_LOG_LIMITS.readChunkBytes));
        // 从尾部往前分块读：够 maxBytes 就停，绝不整份读。
        const parts: string[] = [];
        let position = start;
        while (position < size) {
          const want = Math.min(chunkSize, size - position);
          const buffer = new Uint8Array(want);
          const read = this.fs.readSync(fd, buffer, 0, want, position);
          if (read <= 0) break;
          parts.push(Buffer.from(buffer.subarray(0, read)).toString("utf8"));
          position += read;
        }
        text = parts.join("");
      } finally {
        this.fs.closeSync(fd);
      }
    } catch {
      this.counters.failed += 1;
      return empty;
    }
    const parsed = parseTailText(text, {
      ...(options.maxEvents !== undefined ? { maxEvents: options.maxEvents } : {}),
      truncatedStart: start > 0,
    });
    this.counters.corrupt += parsed.corrupt + (parsed.partialTail ? 1 : 0);
    return {
      events: parsed.events,
      truncated: start > 0,
      partialTail: parsed.partialTail,
      corrupt: parsed.corrupt,
    };
  }

  /**
   * 启动恢复：把「上次退出时还在飞的那一轮」装回内核事件日志，让渲染层的
   * `kernel.events` 立刻有内容可重放（这正是缺陷的根因所在）。
   *
   * 为什么必须补一条 turn/end：进程已经死了，这一轮不可能再继续。若窗口里没有收尾事件，
   * `planKernelReplay` 会算出 `running = true`，界面就会挂一个永远不动的呼吸灯 +
   * 中断按钮（用户看到的第二个症状）。这里用 `aborted` 收尾，并把已生成的正文放进
   * `finalText`，界面据此立刻显示「已生成的部分」并落到 done 态。
   *
   * 返回恢复统计（进日志/诊断面板）。
   */
  restoreInto(
    log: KernelEventAppender,
    options: { maxSessions?: number; now?: number } = {},
  ): { sessions: number; events: number; closed: number; skipped: number } {
    const now = options.now ?? this.now();
    this.sweep(now);
    const maxSessions = Math.max(1, Math.floor(options.maxSessions ?? KERNEL_EVENT_LOG_LIMITS.restoreMaxSessions));
    let files: Array<{ file: string; sessionId: string; mtimeMs: number }> = [];
    try {
      files = this.fs
        .readdirSync(this.dir)
        .filter((name) => name.endsWith(".jsonl"))
        .map((name) => {
          const file = path.join(this.dir, name);
          const sessionId = name.slice(0, -".jsonl".length);
          let mtimeMs = 0;
          try {
            mtimeMs = this.fs.statSync(file).mtimeMs;
          } catch {
            mtimeMs = 0;
          }
          return { file, sessionId, mtimeMs };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(0, maxSessions);
    } catch {
      return { sessions: 0, events: 0, closed: 0, skipped: 0 };
    }
    let sessions = 0;
    let events = 0;
    let closed = 0;
    let skipped = 0;
    for (const entry of files) {
      if (!sanitizeSessionId(entry.sessionId)) {
        skipped += 1;
        continue;
      }
      const tail = this.readTail(entry.sessionId);
      const startIndex = lastTurnStartIndex(tail.events);
      if (startIndex === -1) {
        // 没有 turn/start：重放不出任何一轮（例如只剩一条收尾事件）→ 不值得让 UI 读。
        skipped += 1;
        continue;
      }
      const window = tail.events.slice(startIndex);
      for (const event of window) {
        try {
          log.append(event.type, entry.sessionId, event.data, {
            ...(event.turn !== undefined ? { turn: event.turn } : {}),
            ...(event.step !== undefined ? { step: event.step } : {}),
          });
          events += 1;
        } catch {
          this.counters.failed += 1;
        }
      }
      sessions += 1;
      if (!windowSettled(window, 0)) {
        const finalText = accumulateWindowText(window, 0);
        try {
          log.append(
            "turn/end",
            entry.sessionId,
            {
              status: "aborted",
              reason: "应用已退出，本轮已中断（已生成内容已保留）",
              finalText,
              usage: { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
            },
            {},
          );
          events += 1;
          closed += 1;
        } catch {
          this.counters.failed += 1;
        }
      }
    }
    return { sessions, events, closed, skipped };
  }

  /**
   * 清理：过期删除 + 超大滚动。
   *
   * 滚动保留「最后一个 turn/start 起」的窗口（保留更早的内容没有意义——重进只重建最后一轮，
   * 而 turn/start 之前的 delta 属于已落库的轮次）。
   */
  sweep(now: number = this.now()): { removed: number; rolled: number } {
    let removed = 0;
    let rolled = 0;
    let names: string[] = [];
    try {
      names = this.fs.readdirSync(this.dir);
    } catch {
      return { removed, rolled };
    }
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      const file = path.join(this.dir, name);
      let stat: { size: number; mtimeMs: number };
      try {
        stat = this.fs.statSync(file);
      } catch {
        continue;
      }
      if (now - stat.mtimeMs > KERNEL_EVENT_LOG_LIMITS.sweepMaxAgeMs) {
        try {
          this.fs.rmSync(file, { force: true });
          removed += 1;
        } catch {
          this.counters.failed += 1;
        }
        continue;
      }
      if (stat.size <= KERNEL_EVENT_LOG_LIMITS.maxFileBytes) continue;
      // 超大（单轮写了 8MB 以上）：只留最后一段可重放窗口。
      const sessionId = name.slice(0, -".jsonl".length);
      const tail = this.readTail(sessionId);
      const startIndex = lastTurnStartIndex(tail.events);
      const window = startIndex === -1 ? [] : tail.events.slice(startIndex);
      try {
        if (window.length === 0) this.fs.rmSync(file, { force: true });
        else this.fs.writeFileSync(file, `${window.map((event) => serializeEvent(event)).join("\n")}\n`, "utf8");
        rolled += 1;
      } catch {
        this.counters.failed += 1;
      }
    }
    return { removed, rolled };
  }

  /** 停止订阅并落盘（热重载/退出）。 */
  dispose(): void {
    this.flushSync();
    const off = this.detach;
    this.detach = null;
    try {
      off?.();
    } catch {
      // 注销失败不影响退出
    }
  }

  /* --------------------------------- 内部 --------------------------------- */

  private openTurn(sessionId: string, event: KernelEvent): void {
    const file = this.pathOf(sessionId);
    if (!file) return;
    try {
      // 截断重建：文件存在本身就代表"这个会话有一轮还没落库"。
      this.fs.writeFileSync(file, `${serializeEvent(event)}\n`, "utf8");
      this.counters.opened += 1;
      this.counters.written += 1;
      this.active.add(sessionId);
      this.buffers.set(sessionId, []);
    } catch {
      this.counters.failed += 1;
      this.active.delete(sessionId);
      this.buffers.delete(sessionId);
    }
  }

  private closeTurn(sessionId: string): void {
    this.active.delete(sessionId);
    this.buffers.delete(sessionId);
    const file = this.pathOf(sessionId);
    if (!file) return;
    try {
      this.fs.rmSync(file, { force: true });
      this.counters.closed += 1;
    } catch {
      this.counters.failed += 1;
    }
  }

  private dropBuffer(sessionId: string): void {
    this.buffers.delete(sessionId);
    this.active.delete(sessionId);
  }

  private flush(sessionId: string): void {
    const buffer = this.buffers.get(sessionId);
    if (!buffer || buffer.length === 0) return;
    this.buffers.set(sessionId, []);
    const file = this.pathOf(sessionId);
    if (!file) return;
    try {
      this.fs.appendFileSync(file, buffer.join(""), "utf8");
      this.counters.written += buffer.length;
    } catch {
      this.counters.failed += 1;
    }
  }

  private schedule(): void {
    if (this.timer || this.flushIntervalMs <= 0) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushSync();
    }, this.flushIntervalMs);
    // 定时器绝不能拖住进程退出（Electron 主进程里尤其致命）。
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }

  private clearTimer(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

/**
 * 启动接线（main/index.ts 只留一行调用）：建实例 → 恢复上次未收尾的一轮 → 开始写新事件 → 退出前落盘。
 *
 * 顺序有讲究：先 restoreInto 再 attach。restoreInto 把上次未收尾的一轮装回内存日志
 * （渲染层 kernel.events 立刻有内容），再 attach 才只写「从现在起」的新事件，
 * 避免把刚恢复的事件当成新事件重复写一遍。
 */
export function installKernelEventLogPersistence(options: {
  dataDir: string;
  log: KernelEventSource & KernelEventAppender;
}): KernelEventLog {
  const kernelEventLog = new KernelEventLog({ dataDir: options.dataDir });
  const restored = kernelEventLog.restoreInto(options.log);
  kernelEventLog.attach(options.log);
  process.once("exit", () => kernelEventLog.flushSync());
  if (restored.sessions > 0) {
    console.warn(
      `[Loopsoar] 内核事件恢复：${restored.sessions} 个会话 / ${restored.events} 条事件（收尾 ${restored.closed} 轮，跳过 ${restored.skipped} 个）`,
    );
  }
  return kernelEventLog;
}
