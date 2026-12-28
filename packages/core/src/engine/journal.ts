/**
 * 运行日志落盘（append-only JSONL）：内核事件离开内存之后仍然可读。
 *
 * 为什么内核不直接写文件：
 *   内核必须能在浏览器（WebView/移动端）里跑，那里没有 node:fs；
 *   所以这里只定义**格式与合并规则**（纯函数 + 最小写接口），真正写盘由宿主注入。
 *
 * 为什么是 JSONL 而不是「每次保存整份会话 JSON」：
 *   整份重写在长会话里是 O(n²) 的字节量，且中途崩溃会写出半个文件；
 *   append-only 每次只追加一帧，崩溃最多丢最后一行（可检测、可丢弃）。
 *
 * 两件事必须同时成立，否则「可续读」是假的：
 *   ① 写入按 seq 去重（同一帧被重试写入不会产生两行）；
 *   ② 读取时按 seq 排序并**报缺口**（gap），不能把「缺了几帧」当成「什么都没发生」。
 */
import type { KernelEvent } from "./events.js";

/** 一行 JSONL 的解析结果。 */
export interface JournalLine {
  /** 行号（1 起，便于定位坏行）。 */
  line: number;
  event?: KernelEvent;
  /** 坏行原因（解析失败/形状不对）。坏行不阻断读取，但要被报告。 */
  error?: string;
}

export interface JournalReadResult {
  events: KernelEvent[];
  /** 坏行（解析失败/缺字段）。 */
  corrupt: Array<{ line: number; error: string }>;
  /** 已读到的最大 seq（0 = 空日志）。 */
  lastSeq: number;
  /** 缺失的 seq 区间（[from, to] 闭区间），空数组表示连续。 */
  gaps: Array<[number, number]>;
}

export interface JournalReadOptions {
  /**
   * 同一个文件里的 seq 是否必须连续。
   *
   * 内核 EventLog 的 seq 是全局单调、跨会话唯一的；按会话拆分的运行日志会合法地
   * 跳过其它会话占用的 seq。此时传 false，不能把「其它会话的事件」误报成缺口。
   * 默认 true：完整事件流/单流日志仍严格检测缺号。
   */
  contiguousSeq?: boolean;
}

function isKernelEvent(value: unknown): value is KernelEvent {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.seq === "number" &&
    Number.isInteger(record.seq) &&
    record.seq > 0 &&
    typeof record.type === "string" &&
    typeof record.sessionId === "string" &&
    typeof record.ts === "number" &&
    Number.isFinite(record.ts)
  );
}

/** 一帧 → 一行（末尾不带换行；调用方负责加 "\n"）。 */
export function serializeEvent(event: KernelEvent): string {
  return JSON.stringify(event);
}

/**
 * 读取整份 JSONL。
 *
 * 容错语义（fail-visible，不是 fail-silent）：坏行进 corrupt，缺号进 gaps，其余照常返回。
 * 崩溃留下的半行会被识别为坏行——这正是「最多丢最后一行」的可见形式。
 */
export function readJournal(text: string, opts: JournalReadOptions = {}): JournalReadResult {
  const events: KernelEvent[] = [];
  const corrupt: Array<{ line: number; error: string }> = [];
  const seenSeq = new Set<number>();
  const lines = text.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index]!.trim();
    if (!raw) continue;
    const line = index + 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      corrupt.push({ line, error: `JSON 解析失败：${err instanceof Error ? err.message : String(err)}` });
      continue;
    }
    if (!isKernelEvent(parsed)) {
      corrupt.push({ line, error: "形状不合法（缺 seq/type/sessionId/ts）" });
      continue;
    }
    if (seenSeq.has(parsed.seq)) {
      // 同一 seq 出现两次不能静默重放：投影会重复消费，续写也无从判断哪份是真。
      corrupt.push({ line, error: `seq ${parsed.seq} 重复` });
      continue;
    }
    seenSeq.add(parsed.seq);
    events.push(parsed);
  }
  events.sort((a, b) => a.seq - b.seq);
  const lastSeq = events.length > 0 ? events[events.length - 1]!.seq : 0;
  const gaps: Array<[number, number]> = [];
  if (opts.contiguousSeq !== false) {
    let expected = events.length > 0 ? events[0]!.seq : 0;
    for (const event of events) {
      if (event.seq > expected) gaps.push([expected, event.seq - 1]);
      expected = Math.max(expected, event.seq + 1);
    }
  }
  return { events, corrupt, lastSeq, gaps };
}

/** 追加时的去重结果：只有 seq 大于日志末尾的帧才应写入。 */
export interface AppendPlan {
  /** 需要写入的帧（按 seq 升序）。 */
  write: KernelEvent[];
  /** 已存在而被跳过的帧数（重试/重复订阅造成）。 */
  skipped: number;
  /** seq 比日志末尾小的帧里，与已存内容不一致的数量（说明不是同一份日志，不能盲目续写）。 */
  conflicts: number;
}

/**
 * 计算「续写计划」。
 *
 * 为什么要比对内容而不只看 seq：日志可能来自另一个进程/另一次安装（seq 从 1 重新开始），
 * 若只按 seq 续写，会把两份不同的历史接成一条。这里对重叠段做逐帧比对，不一致就报 conflicts，
 * 由宿主决定「另起文件」还是「合并」——内核不擅自决定，也不悄悄覆盖。
 */
export function planAppend(existing: readonly KernelEvent[], incoming: readonly KernelEvent[]): AppendPlan {
  const bySeq = new Map<number, KernelEvent>();
  let lastSeq = 0;
  for (const event of existing) {
    bySeq.set(event.seq, event);
    if (event.seq > lastSeq) lastSeq = event.seq;
  }
  const write: KernelEvent[] = [];
  let skipped = 0;
  let conflicts = 0;
  for (const event of [...incoming].sort((a, b) => a.seq - b.seq)) {
    const seen = bySeq.get(event.seq);
    if (seen) {
      skipped += 1;
      if (JSON.stringify(seen) !== JSON.stringify(event)) conflicts += 1;
      continue;
    }
    if (event.seq <= lastSeq) {
      // 落在已存区间的空洞里：允许补写（那正是缺口修复），但计入 skipped 之外的写入。
      write.push(event);
      bySeq.set(event.seq, event);
      continue;
    }
    write.push(event);
    bySeq.set(event.seq, event);
    lastSeq = event.seq;
  }
  return { write, skipped, conflicts };
}

/** 宿主侧最小写接口：只要「追加一行」这一件事。 */
export interface JournalSink {
  /**
   * 追加一行。返回 false 表示宿主明确没有写成功（如磁盘错误被宿主吞掉并记账）：
   * 内核不会把这帧记为已见，下一次补写/重试仍会尝试；抛错同理（异常向上传递）。
   * 返回 void/true 表示已经持久化。
   */
  append(line: string): boolean | void;
  /** 磁盘上已有内容的长度（用于判断是否需要在首行前补换行）。 */
  size?(): number;
}

/**
 * 把事件流接到日志文件：去重 → 按 seq 追加。
 *
 * 返回值是「取消订阅函数」与「写入统计」；统计里的 skipped/conflicts 应当被上报，
 * 它们是「日志被写了两遍」「日志被替换过」的唯一线索。
 */
export function appendEventStream(
  sink: JournalSink,
  opts: { existing?: readonly KernelEvent[] } = {},
): {
  push(event: KernelEvent): void;
  stats(): { written: number; skipped: number; conflicts: number };
} {
  const seen = new Map<number, KernelEvent>();
  for (const event of opts.existing ?? []) seen.set(event.seq, event);
  let written = 0;
  let skipped = 0;
  let conflicts = 0;
  const hadContent = (sink.size?.() ?? 0) > 0;
  let first = true;
  return {
    push(event: KernelEvent): void {
      const previous = seen.get(event.seq);
      if (previous) {
        skipped += 1;
        if (JSON.stringify(previous) !== JSON.stringify(event)) conflicts += 1;
        return;
      }
      const line = serializeEvent(event);
      // 每一帧都以换行结束：崩溃最多截断它自己那一行，不会把上一帧粘坏（粘坏会让坏行看起来合法）。
      // 首次写入且文件已有内容时先补一个换行：上一行可能是崩溃留下的半行，新帧必须另起一行。
      const appended = sink.append(first && hadContent ? `\n${line}\n` : `${line}\n`);
      if (appended === false) return;
      seen.set(event.seq, event);
      first = false;
      written += 1;
    },
    stats: () => ({ written, skipped, conflicts }),
  };
}
