/**
 * 询问用户总线（ask_user 工具）。
 *
 * 为什么需要：移动端没有桌面那种弹窗通道，模型问「要不要继续」时必须有回落，
 * 否则工具会一直等到审批超时（5 分钟）——用户以为卡死。
 * 语义与审批一致：挂起等待、超时按跳过（不默认替用户作答）。
 */
import { randomUUID } from "node:crypto";
import type { AskRequest, AskRespondResponse } from "./protocol.js";

interface Pending {
  request: AskRequest;
  resolve: (result: { answered: boolean; answer?: string }) => void;
  timer: NodeJS.Timeout;
}

export interface AskBusOptions {
  timeoutMs?: number;
  onRequest?: (request: AskRequest) => void;
  onResolved?: (requestId: string) => void;
}

export class AskBus {
  private readonly pending = new Map<string, Pending>();
  private readonly timeoutMs: number;

  constructor(private readonly opts: AskBusOptions = {}) {
    this.timeoutMs = opts.timeoutMs ?? 180_000;
  }

  /** 发起询问并等待回答；超时返回 answered=false。 */
  ask(input: { question: string; header?: string; options?: string[]; sessionId?: string }): Promise<{ answered: boolean; answer?: string }> {
    const requestId = "ask-" + randomUUID();
    const request: AskRequest = {
      requestId,
      question: input.question,
      createdAt: Date.now(),
      ...(input.header ? { header: input.header } : {}),
      ...(input.options && input.options.length > 0 ? { options: [...input.options] } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        this.opts.onResolved?.(requestId);
        resolve({ answered: false });
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(requestId, { request, resolve, timer });
      this.opts.onRequest?.(request);
    });
  }

  /** 重连时补发未决询问（同一 requestId，前端按 id 去重）。 */
  pendingRequests(): AskRequest[] {
    return [...this.pending.values()].map((item) => item.request);
  }

  respond(requestId: string, answer: string | undefined, skipped: boolean): AskRespondResponse {
    const entry = this.pending.get(requestId);
    if (!entry) return { ok: false, resolved: false, requestId };
    clearTimeout(entry.timer);
    this.pending.delete(requestId);
    this.opts.onResolved?.(requestId);
    const text = typeof answer === "string" ? answer.trim() : "";
    entry.resolve(skipped || text.length === 0 ? { answered: false } : { answered: true, answer: text });
    return { ok: true, resolved: true, requestId };
  }

  dispose(): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve({ answered: false });
      this.pending.delete(id);
    }
  }
}
