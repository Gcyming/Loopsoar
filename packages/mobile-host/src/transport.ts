/**
 * WS 版 KernelTransport：内核只认 KernelTransport，web socket 细节留在宿主。
 *
 * 为什么 send 必须吞错：attachTransport 的契约写明"实现方不得抛错阻塞内核"，
 * 连接断了由客户端凭 seq 缺口重连（needsResync + /api/view 重拉）。
 */
import { WebSocket } from "ws";
import type { KernelEvent, KernelTransport, TransportCapabilities, TransportKind } from "loopsoar-core/engine";

let transportCounter = 0;

export interface WsKernelTransportOptions {
  /** 发送一条已序列化文本（默认 ws.send；测试可注入记录器）。 */
  sendText?: (text: string) => void;
}

/** 一条跨端消息（host 与 client 共用形状；客户端可能不认识额外字段）。 */
export interface WsEventsFrame {
  type: "events";
  events: KernelEvent[];
  cursor: number;
  lastSeq: number;
}

export class WsKernelTransport implements KernelTransport {
  readonly id: string;
  readonly kind: TransportKind = "ws";
  readonly capabilities: TransportCapabilities = { streaming: true, binary: false };
  private readonly sendText: (text: string) => void;

  constructor(
    private readonly socket: WebSocket,
    opts: WsKernelTransportOptions = {},
  ) {
    transportCounter += 1;
    this.id = "ws-" + transportCounter;
    this.sendText = opts.sendText ?? ((text) => this.socket.send(text));
  }

  /** 推送一批事件（保持 seq 升序）；连接已关闭时静默丢弃。 */
  send(events: readonly KernelEvent[]): void {
    if (events.length === 0) return;
    if (this.socket.readyState !== WebSocket.OPEN) return;
    const frame: WsEventsFrame = {
      type: "events",
      events: [...events],
      cursor: events[events.length - 1]!.seq,
      lastSeq: events[events.length - 1]!.seq,
    };
    try {
      this.sendText(JSON.stringify(frame));
    } catch {
      // 连接已坏：客户端会因 seq 缺口触发 needsResync，宿主不再重试。
    }
  }

  onClose(listener: () => void): () => void {
    const handler = (): void => listener();
    this.socket.on("close", handler);
    return () => this.socket.off("close", handler);
  }
}
