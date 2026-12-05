/**
 * kernel 域：内核事件的续读入口。
 *
 * 为什么需要 IPC 通道：内核日志只有能被**另一个客户端**读走才算「完整引擎」。
 * 桌面渲染层、独立小窗、未来的移动端都走同样的两个调用：
 *   · kernel:events —— 按 cursor 续读（先补历史，再接实时 stream，由壳层推 chat:stream:* 之外的事件）
 *   · kernel:view   —— 取会话投影（断线重连后一次拿到可渲染状态，不必自己重放）
 *
 * 约束：只读、只返回纯数据（不含函数/句柄），会话 id 走契约校验（防路径/键注入）。
 */
import { handleTrusted, type TrustedIpcDeps } from "../trustedIpc.js";
import type { EngineKernel } from "loopsoar-core/engine";

export interface KernelDomainDeps extends TrustedIpcDeps {
  kernel: Pick<EngineKernel, "log" | "view">;
  /** 运行日志（磁盘 JSONL）读取；缺失时该通道返回可读错误而不是假装空日志。 */
  runLog?: { read(sessionId: string): { events: unknown[]; corrupt: Array<{ line: number; error: string }>; lastSeq: number; gaps: Array<[number, number]> } };
  /** 会话树（append-only + parentId）；缺失时 tree/branch 通道返回可读错误。 */
  tree?: {
    snapshot(sessionId: string): { snapshot: unknown; corrupt: number; created: boolean };
    branch(sessionId: string, entryId: string | null): unknown;
  };
}

export function registerKernelDomain(deps: KernelDomainDeps): void {
  handleTrusted(deps, "kernel:events", (payload) => {
    const { cursor = 0, sessionId, limit = 500 } = (payload ?? {}) as {
      cursor?: number;
      sessionId?: string;
      limit?: number;
    };
    const events = deps.kernel.log.since(cursor, sessionId).slice(0, limit);
    return {
      events,
      cursor: events.length > 0 ? events[events.length - 1]!.seq : cursor,
      lastSeq: deps.kernel.log.lastSeq(),
      // 缺口必须显式告知：客户端据此决定是整表重拉还是继续续读（不能把"读不到"当"没发生"）。
      needsResync: deps.kernel.log.gapFor(cursor),
      retainedFrom: deps.kernel.log.retainedFrom(),
    };
  });

  handleTrusted(deps, "kernel:runLog", (payload) => {
    const { sessionId, cursor = 0, limit = 2000 } = (payload ?? {}) as {
      sessionId?: string;
      cursor?: number;
      limit?: number;
    };
    if (!sessionId) return { ok: false as const, reason: "缺少 sessionId" };
    if (!deps.runLog) return { ok: false as const, reason: "运行日志未装配" };
    const log = deps.runLog.read(sessionId);
    const events = log.events.filter((event) => (event as { seq?: number }).seq !== undefined && (event as { seq: number }).seq > cursor);
    return {
      ok: true as const,
      events: events.slice(0, limit),
      corrupt: log.corrupt,
      // 缺口与坏行必须原样回传：客户端据此决定「整表重拉 / 提示日志损坏」，不能静默补齐。
      gaps: log.gaps,
      lastSeq: log.lastSeq,
    };
  });

  // 会话树快照：UI 画分支、显示"当前在哪个节点继续"。
  handleTrusted(deps, "kernel:tree", (payload) => {
    const { sessionId } = (payload ?? {}) as { sessionId?: string };
    if (!sessionId) return { ok: false as const, reason: "缺少 sessionId" };
    if (!deps.tree) return { ok: false as const, reason: "会话树未装配" };
    const result = deps.tree.snapshot(sessionId);
    // corrupt 必须原样回传：坏行被跳过，但客户端要知道"这段历史不完整"。
    return { ok: true as const, ...result };
  });

  // 切分支：只移动活动叶子（追加一条指针），不复制、不删除任何条目。
  handleTrusted(deps, "kernel:branch", (payload) => {
    const { sessionId, entryId } = (payload ?? {}) as { sessionId?: string; entryId?: string | null };
    if (!sessionId) return { ok: false as const, reason: "缺少 sessionId" };
    if (!deps.tree) return { ok: false as const, reason: "会话树未装配" };
    try {
      return { ok: true as const, snapshot: deps.tree.branch(sessionId, entryId ?? null) };
    } catch (err) {
      // 分支目标不存在等错误必须是可读失败，而不是让 IPC 抛出反而让 UI 卡住。
      return { ok: false as const, reason: err instanceof Error ? err.message : String(err) };
    }
  });

  handleTrusted(deps, "kernel:view", (payload) => {
    const { sessionId } = (payload ?? {}) as { sessionId?: string };
    if (!sessionId) return { ok: false as const, reason: "缺少 sessionId", view: null };
    const view = deps.kernel.view(sessionId);
    return view ? { ok: true as const, view } : { ok: false as const, reason: "会话尚未在内核中创建", view: null };
  });
}
