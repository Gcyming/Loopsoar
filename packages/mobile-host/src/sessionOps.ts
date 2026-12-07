/**
 * 会话级操作：回滚、分叉、复制、置顶、清空。
 *
 * 为什么单独成文件：这些操作要同时动**三处**状态（内核事件日志、磁盘 journal、
 * 会话元数据），任何一处漏掉都会造成"界面上删了、重启又回来"或
 * "历史被截断但模型还记得"。集中在一处才看得清顺序。
 *
 * 三处状态的职责：
 *   · 内核日志（内存）—— UI 实时投影的来源，回滚后必须同步裁剪；
 *   · journal（磁盘）—— 重启后的权威，必须重写；
 *   · 会话元数据 —— 标题/置顶/归属，与事件流无关。
 */
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { EngineKernel, KernelEvent } from "loopsoar-core/engine";
import type { RunLogStore } from "./runLog.js";
import type { SessionMetaStore } from "./sessionMeta.js";
import { sanitizeSessionId } from "./sessionId.js";

export interface SessionOpsDeps {
  pathname: string;
  method: string;
  url: URL;
  req: IncomingMessage;
  res: ServerResponse;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  kernel: EngineKernel;
  runLog: RunLogStore;
  sessionMeta: SessionMetaStore;
  now: () => number;
  validSessionId: (raw: unknown) => string | undefined;
  isActive: (sessionId: string) => boolean;
  broadcast: (frame: never) => void;
}

/** 该会话的全部事件（内存优先；内存空则读盘）。 */
function eventsOf(deps: SessionOpsDeps, sessionId: string): KernelEvent[] {
  const inMemory = deps.kernel.log.since(0, sessionId);
  if (inMemory.length > 0) return inMemory;
  return deps.runLog.read(sessionId).events as KernelEvent[];
}

/**
 * 按"保留前 N 轮"裁剪：保留 turn <= keepTurns 的事件。
 *
 * 为什么按轮而不是按消息条数：PC 的 rollback 传的是 keepCount（消息条数），
 * 但手机上的消息流是"用户 + 助手"成对出现的，按条数切会把一轮切成两半
 * （助手消息还在、用户消息没了），下一轮模型看到的就是"回答了一个没问过的问题"。
 * 按轮切永远落在完整边界上。
 */
function keepTurns(events: readonly KernelEvent[], keepTurnsCount: number): KernelEvent[] {
  return events.filter((event) => (event.turn ?? 0) <= keepTurnsCount);
}

/** 重写磁盘 journal（先写临时文件再 rename：中途崩溃不会留下半截历史）。 */
function rewriteJournal(deps: SessionOpsDeps, sessionId: string, events: readonly KernelEvent[]): void {
  const file = deps.runLog.fileOf(sessionId);
  const tmp = file + ".tmp";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const body = events.map((event) => JSON.stringify(event)).join("\n");
  fs.writeFileSync(tmp, body.length > 0 ? body + "\n" : "", "utf8");
  fs.renameSync(tmp, file);
}

/**
 * 把裁剪后的历史灌回内核。
 *
 * 内核会话缓存了 turn/step 计数器，直接删事件不会让它回退；
 * 而 KernelSession 的构造器会用「restoreEvents + 内存日志」重新 syncCounters，
 * 所以必须 drop 掉旧会话对象，让下一次 session() 重新建。
 */
function rehydrate(deps: SessionOpsDeps, sessionId: string, events: readonly KernelEvent[]): void {
  deps.kernel.drop(sessionId);
  deps.kernel.log.dropWhere((event) => event.sessionId === sessionId);
  for (const event of events) {
    deps.kernel.log.append(event.type, sessionId, event.data, {
      ...(event.turn !== undefined ? { turn: event.turn } : {}),
      ...(event.step !== undefined ? { step: event.step } : {}),
    });
  }
  // 重建会话：restoreEvents 让计数器接着旧轮次（而不是从 1 重来）
  deps.kernel.session(sessionId, events);
}

/** 返回 true 表示这条路由已被处理。 */
export async function handleSessionOpsRoutes(deps: SessionOpsDeps): Promise<boolean> {
  const { pathname, method, sendJson, res, kernel, sessionMeta } = deps;
  if (!pathname.startsWith("/api/session/")) return false;

  const needPost = (): boolean => {
    if (method === "POST") return true;
    sendJson(res, 405, { error: "方法不允许" });
    return false;
  };

  /** 回滚：删掉 keepTurns 之后的所有轮次，把用户原文回给前端放回输入框。 */
  if (pathname === "/api/session/rollback") {
    if (!needPost()) return true;
    const body = await deps.readBody();
    const sessionId = deps.validSessionId(body.sessionId);
    if (!sessionId) {
      sendJson(res, 400, { error: "sessionId 缺失或不合法" });
      return true;
    }
    if (deps.isActive(sessionId)) {
      sendJson(res, 409, { error: "该会话正在生成回复，请先停止" });
      return true;
    }
    const keep = Number(body.keepTurns);
    if (!Number.isFinite(keep) || keep < 0) {
      sendJson(res, 400, { error: "keepTurns 必须是非负整数" });
      return true;
    }
    const all = eventsOf(deps, sessionId);
    const kept = keepTurns(all, Math.floor(keep));
    // 被删掉的那一轮的用户原文：回滚后要放回输入框，让用户改完再发。
    const dropped = all.filter((event) => (event.turn ?? 0) > Math.floor(keep));
    const firstDroppedTurn = dropped.length > 0 ? Math.min(...dropped.map((event) => event.turn ?? 0)) : null;
    const userText =
      firstDroppedTurn === null
        ? ""
        : (dropped.find((event) => event.type === "turn/start" && (event.turn ?? 0) === firstDroppedTurn)?.data as
            | { userText?: string }
            | undefined)?.userText ?? "";
    rewriteJournal(deps, sessionId, kept);
    rehydrate(deps, sessionId, kept);
    sessionMeta.patch(sessionId, { updatedAt: deps.now() });
    deps.broadcast({ type: "session/updated", sessionId } as never);
    sendJson(res, 200, { ok: true, keepTurns: Math.floor(keep), dropped: all.length - kept.length, userText });
    return true;
  }

  /**
   * 分叉：把前 keepTurns 轮复制成一个新会话，原会话不动。
   *
   * 与"回滚"的区别是**保留原件**：回滚是"这条路走错了，退回去重走"，
   * 分叉是"这个方向有意思，另开一条继续"。所以分叉必须能反复做，
   * 且新会话的历史必须自洽（seq 重新编号，不能带着原会话的 seq）。
   */
  if (pathname === "/api/session/fork") {
    if (!needPost()) return true;
    const body = await deps.readBody();
    const sourceId = deps.validSessionId(body.sessionId);
    if (!sourceId) {
      sendJson(res, 400, { error: "sessionId 缺失或不合法" });
      return true;
    }
    const keep = Number(body.keepTurns);
    if (!Number.isFinite(keep) || keep < 0) {
      sendJson(res, 400, { error: "keepTurns 必须是非负整数" });
      return true;
    }
    const all = eventsOf(deps, sourceId);
    const kept = keepTurns(all, Math.floor(keep));
    if (kept.length === 0) {
      sendJson(res, 400, { error: "这一段没有可复制的历史" });
      return true;
    }
    const newId = "mobile-" + deps.now().toString(36) + "-" + randomBytes(3).toString("hex");
    // 事件按新会话 id 重写：seq 交给内核日志重新分配（append 会递增全局 seq），
    // 带着旧 seq 写盘会让新会话的 journal 出现"空洞"而被判损坏。
    const copied = kept.map((event) => ({ ...event, sessionId: newId }));
    const sourceTitle = sessionMeta.get(sourceId).title ?? "会话";
    const title =
      typeof body.title === "string" && body.title.trim()
        ? body.title.trim().slice(0, 80)
        : sourceTitle + " · 分支";
    sessionMeta.patch(newId, { title, updatedAt: deps.now(), ...(sessionMeta.get(sourceId).workspaceId ? { workspaceId: sessionMeta.get(sourceId).workspaceId } : {}) });
    rewriteJournal(deps, newId, copied);
    rehydrate(deps, newId, copied);
    deps.broadcast({ type: "session/updated", sessionId: newId } as never);
    sendJson(res, 200, { ok: true, sessionId: newId, title, turns: Math.floor(keep) });
    return true;
  }

  /** 清空：保留会话与标题，删掉全部历史（等价于"新对话"但沿用当前工作区）。 */
  if (pathname === "/api/session/clear") {
    if (!needPost()) return true;
    const body = await deps.readBody();
    const sessionId = deps.validSessionId(body.sessionId);
    if (!sessionId) {
      sendJson(res, 400, { error: "sessionId 缺失或不合法" });
      return true;
    }
    if (deps.isActive(sessionId)) {
      sendJson(res, 409, { error: "该会话正在生成回复，请先停止" });
      return true;
    }
    const all = eventsOf(deps, sessionId);
    rewriteJournal(deps, sessionId, []);
    rehydrate(deps, sessionId, []);
    sessionMeta.patch(sessionId, { updatedAt: deps.now() });
    deps.broadcast({ type: "session/updated", sessionId } as never);
    sendJson(res, 200, { ok: true, cleared: all.length });
    return true;
  }

  /** 置顶：只写元数据（不产生内核事件——置顶是呈现偏好，不是对话事实）。 */
  if (pathname === "/api/session/pin") {
    if (!needPost()) return true;
    const body = await deps.readBody();
    const sessionId = deps.validSessionId(body.sessionId);
    if (!sessionId) {
      sendJson(res, 400, { error: "sessionId 缺失或不合法" });
      return true;
    }
    const pinned = body.pinned === true;
    sessionMeta.patch(sessionId, { pinnedAt: pinned ? deps.now() : undefined });
    deps.broadcast({ type: "session/updated", sessionId } as never);
    sendJson(res, 200, { ok: true, pinned });
    return true;
  }

  /**
   * 导出：把会话历史导出为 Markdown（复制/存档/发给别人）。
   *
   * 为什么导出 Markdown 而不是 JSON：用户拿它是要"看/发"的，
   * JSON 只有程序读得懂；而 JSON 可以从 journal 自己拿。
   */
  if (pathname === "/api/session/export") {
    if (method !== "GET" && method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const sessionId =
      method === "GET" ? deps.validSessionId(deps.url.searchParams.get("sessionId")) : deps.validSessionId((await deps.readBody()).sessionId);
    if (!sessionId) {
      sendJson(res, 400, { error: "sessionId 缺失或不合法" });
      return true;
    }
    const all = eventsOf(deps, sessionId);
    const title = sessionMeta.get(sessionId).title ?? sessionId;
    const lines: string[] = ["# " + title, ""];
    let currentTurn = -1;
    for (const event of all) {
      const turn = event.turn ?? 0;
      if (event.type === "turn/start") {
        currentTurn = turn;
        const userText = (event.data as { userText?: string } | null)?.userText ?? "";
        lines.push("## 第 " + turn + " 轮", "", "**用户**：" + userText, "");
      } else if (event.type === "turn/end" && turn === currentTurn) {
        const finalText = (event.data as { finalText?: string } | null)?.finalText ?? "";
        if (finalText) lines.push("**助手**：", "", finalText, "");
      }
    }
    sendJson(res, 200, { ok: true, title, markdown: lines.join("\n") });
    return true;
  }

  sendJson(res, 404, { error: "未找到该接口" });
  return true;
}

/** journal 文件名（供测试与诊断）；与 RunLogStore.fileOf 保持同一套净化规则。 */
export function journalNameOf(sessionId: string): string {
  return sanitizeSessionId(sessionId) + ".jsonl";
}
