/**
 * 内核事件 → 渲染层（推送桥）。
 *
 * 为什么需要它：内核已经是唯一事实源（EventLog），但渲染层此前只能从 `chat:stream:*`
 * 收到**瞬时**事件——刷新、独立小窗、未来的移动端都拿不到"刚才发生了什么"。
 * 这一层把事件按批推给所有渲染窗口，渲染层用 seq 续读 + 投影复原状态。
 *
 * 语义：
 *   · 先补发 cursor 之后的历史（窗口刚打开时），再接实时流（attachTransport 保证不重投）；
 *   · 合批 16ms：流式 token 很密，逐条 send 会把 IPC 打爆；
 *   · 推送失败（窗口已销毁）只丢这一批，客户端下次按 cursor 补齐即可；
 *   · **不推送 compaction 事件以外的原始 provider 增量**：wire 上只有内核语义事件。
 */
import { attachTransport, type EventLog, type KernelEvent } from "loopsoar-core/engine";

export interface KernelBridgeOptions {
  log: EventLog;
  /** 推送函数（壳层的 pushToRenderer）。 */
  push: (event: string, payload: unknown) => void;
  /** 合批窗口（毫秒，默认 16）。 */
  flushMs?: number;
  /** 单批上限（默认 64）。 */
  maxBatch?: number;
}

export interface KernelBridge {
  /** 已交给渲染层的最大 seq（诊断用）。 */
  cursor(): number;
  /** 停止推送（退出/热重载）。 */
  stop(): void;
  /** 事件计数（诊断面板可见）。 */
  stats(): { pushed: number; batches: number };
}

/**
 * 启动推送桥。
 *
 * 从 `cursor = 0` 开始：当前实现给"新窗口"补的是本次进程内的全部事件（内存日志有上限，
 * 超出部分客户端会收到 needsResync 并主动全量重拉）。
 */
export function startKernelBridge(opts: KernelBridgeOptions): KernelBridge {
  let pushed = 0;
  let batches = 0;
  let lastCursor = 0;
  const transport = {
    id: "renderer-push",
    kind: "electron-ipc" as const,
    capabilities: { streaming: true },
    send(events: readonly KernelEvent[]): void {
      if (events.length === 0) return;
      const last = events[events.length - 1]!;
      lastCursor = last.seq;
      pushed += events.length;
      batches += 1;
      try {
        opts.push("kernel:push", {
          events,
          cursor: lastCursor,
          lastSeq: opts.log.lastSeq(),
          needsResync: false,
        });
      } catch {
        // 窗口已销毁等：丢掉这一批，客户端下次按 cursor 补齐。
      }
    },
  };
  const attached = attachTransport(
    {
      subscribe: (listener, subscribeOpts) => opts.log.subscribe(listener, subscribeOpts),
      gapFor: (cursor) => opts.log.gapFor(cursor),
      lastSeq: () => opts.log.lastSeq(),
    },
    transport,
    { cursor: 0, flushMs: Math.max(0, Math.floor(opts.flushMs ?? 16)), maxBatch: Math.max(1, Math.floor(opts.maxBatch ?? 64)) },
  );
  return {
    cursor: () => lastCursor,
    stop: () => attached.detach(),
    stats: () => ({ pushed, batches }),
  };
}
