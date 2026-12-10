/**
 * 会话摘要（列表里每一行背后的数据）。
 *
 * 为什么单独成文件：摘要要同时看**磁盘 journal**（权威历史）、**内核投影**（实时）、
 * 与**元数据**（标题/置顶/归属）。这三者的优先级是有讲究的：
 *   · 磁盘优先——内核可能刚重启、内存日志还没重放完整；
 *   · 投影其次——journal 读取失败时才用；
 *   · 元数据永远覆盖标题——用户改的名字不能被"首轮用户文本"顶掉。
 */
import type { EngineKernel, KernelEvent, KernelProjection } from "loopsoar-core/engine";
import { projectSession } from "loopsoar-core/engine";
import type { MobileSessionSummary } from "./protocol.js";
import type { RunLogStore } from "./runLog.js";
import type { SessionMetaStore } from "./sessionMeta.js";

const DEFAULT_WORKSPACE_ID = "default";

/** 首轮用户文本 → 标题（没有就返回空串，由调用方兜底成「新会话」）。 */
export function titleFromEvents(events: readonly KernelEvent[]): string {
  for (const event of events) {
    if (event.type !== "turn/start") continue;
    const text = (event.data as { userText?: unknown } | null)?.userText;
    if (typeof text !== "string") continue;
    const flat = text.replace(/\s+/g, " ").trim();
    if (flat.length === 0) continue;
    return flat.length > 24 ? flat.slice(0, 24) + "…" : flat;
  }
  return "";
}

export interface SessionViewDeps {
  runLog: RunLogStore;
  kernel: EngineKernel;
  sessionMeta: SessionMetaStore;
  /** 启动快照投影（读盘投影失败时兜底）。 */
  journalViews: Map<string, KernelProjection>;
}

export function summarizeSession(deps: SessionViewDeps, sessionId: string): MobileSessionSummary {
  const { events } = deps.runLog.read(sessionId);
  const view =
    events.length > 0 ? projectSession(events) : deps.kernel.view(sessionId) ?? deps.journalViews.get(sessionId);
  const meta = deps.sessionMeta.get(sessionId);
  const last = events.length > 0 ? events[events.length - 1] : undefined;
  const userTurns = events.filter((event) => event.type === "turn/start").length;
  return {
    sessionId,
    turn: view?.turn ?? 0,
    status: view?.status ?? "idle",
    lastSeq: view?.lastSeq ?? 0,
    title: (meta.title && meta.title.trim()) || titleFromEvents(events) || "新会话",
    updatedAt: meta.updatedAt ?? last?.ts ?? 0,
    messageCount: userTurns,
    workspaceId: meta.workspaceId ?? DEFAULT_WORKSPACE_ID,
    ...(meta.pinnedAt !== undefined ? { pinnedAt: meta.pinnedAt } : {}),
    ...(meta.modelOverride ? { modelOverride: meta.modelOverride } : {}),
  };
}

/** 会话 id 全集：磁盘 journal ∪ 内存内核，去掉已删除的。 */
export function allSessionIds(deps: SessionViewDeps): string[] {
  const ids = new Set<string>([...deps.runLog.sessionIds(), ...deps.kernel.list()]);
  return [...ids].filter((id) => !deps.sessionMeta.get(id).deletedAt);
}
