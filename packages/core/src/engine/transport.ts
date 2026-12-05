/**
 * 传输层 seam（kernel → 任意客户端）。
 *
 * 为什么这是「移动端只做 UI 适配」的唯一硬前提：
 *   现在 UI 状态从 `webContents.send("loopsoar:chat:stream:*")` 来，等于把渲染层焊死在 Electron 上。
 *   只要内核能对着一个 `KernelTransport` 说话（桌面走 IPC、headless 走 stdio、移动端走 WS），
 *   换端就只是换一个 transport 实现 + 一套 UI。
 *
 * 约束：
 *   · 内核不 import electron / ws / http，只认这里的接口；
 *   · transport 只搬 `KernelEvent`，不做业务判断（投影在 kernel，渲染在前端）；
 *   · 每条 event 都是「可按 seq 续读」的，断线重连不需要重放整段对话。
 */
import type { KernelEvent } from "./events.js";

/** 传输类型：只用于诊断/能力协商，内核不得据此改变语义。 */
export type TransportKind = "electron-ipc" | "ws" | "http" | "stdio" | "in-memory";

export interface TransportCapabilities {
  /** 支持服务端推送（false = 客户端只能轮询 since(cursor)）。 */
  streaming: boolean;
  /** 单条消息的软上限（字节）；超过时内核会切分为多条而不是丢弃。 */
  maxEventBytes?: number;
  /** 是否支持二进制（截图等大载荷）；false 时由宿主把图片改走 HTTP 资源 URL。 */
  binary?: boolean;
}

export interface KernelTransport {
  readonly id: string;
  readonly kind: TransportKind;
  readonly capabilities: TransportCapabilities;
  /** 推送一批事件（保持 seq 升序）。实现方不得抛错阻塞内核，错误需自行吞掉并重连。 */
  send(events: readonly KernelEvent[]): void;
  /** 连接关闭通知（可选）：内核据此释放订阅。 */
  onClose?(listener: () => void): () => void;
}

export interface AttachOptions {
  /** 客户端上次收到的 seq（0 = 从头开始）。 */
  cursor?: number;
  /** 只订阅某个会话（移动端常见：一次只看一个对话）。 */
  sessionId?: string;
  /** 合批窗口（毫秒）；0 = 不缓冲，逐条发送。 */
  flushMs?: number;
  /** 单批最大事件数。 */
  maxBatch?: number;
}

export interface EventSource {
  subscribe(listener: (event: KernelEvent) => void, opts: { cursor?: number; sessionId?: string }): () => void;
  gapFor(cursor: number): boolean;
  lastSeq(): number;
}

export interface AttachResult {
  /** 取消订阅（幂等）。 */
  detach(): void;
  /** 客户端是否需要整表重拉（cursor 早于日志保留窗口）。 */
  needsResync: boolean;
  /** 挂载时下发的最后一条 seq，客户端应把它写进本地游标。 */
  cursor: number;
}

const DEFAULT_FLUSH_MS = 16;
const DEFAULT_MAX_BATCH = 64;

/**
 * 把事件源接到一个 transport 上。
 *
 * 语义：
 *   · 先补发 cursor 之后的历史（gap 时置 needsResync=true 并交出当前 lastSeq，由客户端决定是否整表重拉）；
 *   · 之后按 flushMs 合批推送（流式 token 很密，逐条 send 会把 IPC/WS 打爆）；
 *   · 返回的 cursor 是「已交给 transport 的最大 seq」，客户端据此续读。
 */
export function attachTransport(
  source: EventSource,
  transport: KernelTransport,
  opts: AttachOptions = {},
): AttachResult {
  const flushMs = Math.max(0, Math.floor(opts.flushMs ?? DEFAULT_FLUSH_MS));
  const maxBatch = Math.max(1, Math.floor(opts.maxBatch ?? DEFAULT_MAX_BATCH));
  const needsResync = source.gapFor(opts.cursor ?? 0);

  let buffer: KernelEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let cursor = Math.max(0, Math.floor(opts.cursor ?? 0));

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (buffer.length === 0) return;
    const batch = buffer;
    buffer = [];
    try {
      transport.send(batch);
    } catch {
      // 传输异常不能中断内核：丢掉这一批，客户端会因 seq 缺口触发 resync。
    }
  };

  const push = (event: KernelEvent): void => {
    if (closed) return;
    buffer.push(event);
    cursor = event.seq;
    if (buffer.length >= maxBatch) {
      flush();
      return;
    }
    if (flushMs === 0) {
      flush();
      return;
    }
    if (!timer) timer = setTimeout(flush, flushMs);
  };

  const unsubscribe = source.subscribe(push, {
    cursor: opts.cursor ?? 0,
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
  });

  const offClose = transport.onClose?.(() => {
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    buffer = [];
  });

  return {
    detach: () => {
      closed = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      flush();
      unsubscribe();
      offClose?.();
    },
    needsResync,
    cursor,
  };
}

/** 事务性内存 transport（测试 / headless 断言用）：记录所有收到的批次。 */
export class MemoryTransport implements KernelTransport {
  readonly id = "memory";
  readonly kind: TransportKind = "in-memory";
  readonly capabilities: TransportCapabilities = { streaming: true, binary: true };
  readonly batches: KernelEvent[][] = [];

  send(events: readonly KernelEvent[]): void {
    this.batches.push([...events]);
  }

  /** 扁平化后的全部事件（按到达顺序）。 */
  events(): KernelEvent[] {
    return this.batches.flat();
  }
}
