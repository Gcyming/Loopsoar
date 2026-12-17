/**
 * 会话运行态（会话列表呼吸灯的数据源）。
 *
 * 为什么单独成模块而不是塞进 App：
 *   · 判定是**纯逻辑**（事件 → 状态迁移），必须能脱离 React 单测（见 tests/ui/sessionRunState.spec.ts）；
 *   · App 已有 1400+ 行，再挂一套迁移规则会让「谁在改运行态」变成第二个黑箱；
 *   · 三处渲染（会话列表 / 收起竖条 / 未来移动端）需要同一份口径。
 *
 * 状态语义（用户 m00001 的需求）：
 *   running  青/橙色呼吸灯 —— 该会话正在生成；
 *   waiting  黄色呼吸灯 —— Agent 在提问或等权限确认，必须用户应答才会消（红灯/绿灯点击打开即消）；
 *   done     绿色常亮 —— 上一轮成功结束，点开该会话后清除；
 *   failed   红色常亮 —— 上一轮异常结束，点开该会话后清除。
 *
 * 已看过 = 不需要提示：**当前正在查看的会话**不显示 done/failed 灯
 * （用户已经看到了结果，再亮一盏"打开我"的灯只会制造噪音）。
 */

export type SessionRunPhase = "running" | "waiting" | "done" | "failed";

export interface SessionRunEntry {
  phase: SessionRunPhase;
  /** 最近一次状态变化时间（排序/超时清理用）。 */
  at: number;
  /** waiting 的来源：Agent 提问（ask_user）还是工具权限确认。 */
  waitingKind?: "ask" | "perm";
}

export type SessionRunMap = Record<string, SessionRunEntry>;

export const RUN_PHASE_LABEL: Record<SessionRunPhase, string> = {
  running: "正在运行",
  waiting: "等待你的选择",
  done: "上一轮已完成",
  failed: "上一轮失败",
};

/** 标记为运行中；已处于 waiting 时保持 waiting（Agent 还在等用户，不该被流事件冲掉）。 */
export function markRunning(map: SessionRunMap, sessionId: string, now: number = Date.now()): SessionRunMap {
  if (!sessionId) return map;
  const current = map[sessionId];
  if (current?.phase === "waiting") return map;
  if (current?.phase === "running") return map;
  return { ...map, [sessionId]: { phase: "running", at: now } };
}

/** 标记为等待用户；同一会话重复提问只刷新时间。 */
export function markWaiting(
  map: SessionRunMap,
  sessionId: string,
  kind: "ask" | "perm",
  now: number = Date.now(),
): SessionRunMap {
  if (!sessionId) return map;
  return { ...map, [sessionId]: { phase: "waiting", at: now, waitingKind: kind } };
}

/** 等待结束（用户已应答 / 请求过期）：回到运行中，下一轮事件会自然接管。 */
export function clearWaiting(map: SessionRunMap, sessionId: string, now: number = Date.now()): SessionRunMap {
  if (!sessionId) return map;
  const current = map[sessionId];
  if (current?.phase !== "waiting") return map;
  return { ...map, [sessionId]: { phase: "running", at: now } };
}

/**
 * 回合结束：ok=true 绿灯、false 红灯、null 表示「用户主动停止」→ 直接熄灭。
 * 当前正在查看的会话不点灯（见文件头）。
 */
export function markSettled(
  map: SessionRunMap,
  sessionId: string,
  outcome: "done" | "failed" | "stopped",
  watchingSessionId: string | null,
  now: number = Date.now(),
): SessionRunMap {
  if (!sessionId) return map;
  const next = { ...map };
  if (outcome === "stopped" || sessionId === watchingSessionId) {
    delete next[sessionId];
    return next;
  }
  next[sessionId] = { phase: outcome, at: now };
  return next;
}

/** 点开会话 / 用户已经处理：清掉该会话的绿灯与红灯（waiting 不清，必须真的应答）。 */
export function clearSettled(map: SessionRunMap, sessionId: string): SessionRunMap {
  const current = map[sessionId];
  if (!current || (current.phase !== "done" && current.phase !== "failed")) return map;
  const next = { ...map };
  delete next[sessionId];
  return next;
}

/**
 * 主进程推送的运行中会话快照（渲染器重载 / 窗口重开时补推）。
 * 只覆盖 running：列表里没出现的 running 视为已结束并清掉；waiting/done/failed 保留。
 */
export function applyRunningSnapshot(map: SessionRunMap, sessionIds: readonly string[], now: number = Date.now()): SessionRunMap {
  const alive = new Set(sessionIds);
  const next: SessionRunMap = {};
  for (const [id, entry] of Object.entries(map)) {
    if (entry.phase === "running" && !alive.has(id)) continue;
    next[id] = entry;
  }
  for (const id of alive) {
    const current = next[id];
    if (current?.phase === "waiting") continue;
    next[id] = { phase: "running", at: current?.at ?? now };
  }
  return next;
}
