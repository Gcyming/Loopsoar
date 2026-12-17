/**
 * 会话运行态订阅（会话列表呼吸灯）。
 *
 * 为什么单独成 hook：
 *   · App.tsx 已经 1400+ 行，把「哪个会话在跑/在等用户」再塞进去会把状态来源变成黑箱；
 *   · 迁移规则全在纯函数 sessionRunState.ts 里，本文件只做事件接线（可单测，也便于将来移动端复用）。
 *
 * 事件来源（主进程 → 渲染层，均带 sessionId）：
 *   chat:stream:chunk|reasoning|tool|tool_start|progress  开始/持续生成
 *   chat:stream:done                                     正常结束（content 是 JSON，含 interrupted）
 *   chat:stream:error                                    异常结束
 *   ask:user / ask:resolved                              Agent 提问（黄灯，必须应答）
 *   perm:request / perm:resolved                         工具权限确认（黄灯，必须应答）
 *   chat:running                                         渲染器重载后的运行中快照
 */
import { useEffect, useRef, useState } from "react";
import type { LoopsoarAPI } from "./types.js";
import {
  applyRunningSnapshot,
  clearSettled,
  clearWaiting,
  markRunning,
  markSettled,
  markWaiting,
  type SessionRunMap,
} from "./sessionRunState.js";

/** 从 done 事件的 content（JSON 字符串）里判断这一轮是怎么结束的。 */
function settleOutcomeOf(content: string | undefined): "done" | "failed" | "stopped" {
  if (!content) return "done";
  try {
    const parsed = JSON.parse(content) as {
      status?: unknown;
      interrupted?: { status?: unknown } | null;
    };
    const interrupted = parsed?.interrupted;
    const status = typeof parsed?.status === "string" ? parsed.status : "";
    const interruptStatus = typeof interrupted?.status === "string" ? interrupted.status : "";
    if (interruptStatus === "aborted" || status === "aborted" || status === "stopped") return "stopped";
    if (status === "error" || interruptStatus === "error") return "failed";
    return "done";
  } catch {
    return "done";
  }
}

function sessionIdOf(payload: unknown): string {
  const id = (payload as { sessionId?: unknown } | null)?.sessionId;
  return typeof id === "string" ? id : "";
}

export function useSessionRunState(api: LoopsoarAPI | null, watchingSessionId: string | null): SessionRunMap {
  const [map, setMap] = useState<SessionRunMap>({});
  /** 用户正在看哪个会话（切过去就算已读：绿灯/红灯不该留在自己眼前的会话上）。 */
  const watchingRef = useRef<string | null>(watchingSessionId);
  watchingRef.current = watchingSessionId;

  // 切会话 = 已读：清掉该会话的「完成/失败」灯（yellow 灯不清，必须真的应答）。
  useEffect(() => {
    if (!watchingSessionId) return;
    setMap((prev) => clearSettled(prev, watchingSessionId));
  }, [watchingSessionId]);

  useEffect(() => {
    if (!api) return;
    const subs: Array<() => void> = [];
    const on = (event: Parameters<LoopsoarAPI["on"]>[0], cb: (payload: unknown) => void): void => {
      try {
        subs.push(api.on(event, cb));
      } catch {
        // 事件不在契约白名单（旧壳层）：跳过，不阻断其它订阅。
      }
    };

    const markRunningEvent = (payload: unknown): void => {
      const sid = sessionIdOf(payload);
      if (!sid) return;
      setMap((prev) => markRunning(prev, sid));
    };
    for (const event of [
      "chat:stream:chunk",
      "chat:stream:reasoning",
      "chat:stream:tool",
      "chat:stream:tool_start",
      "chat:stream:progress",
    ] as const) {
      on(event, markRunningEvent);
    }

    /**
     * 失败落灯的去抖窗口。
     *
     * 用户主动停止时，服务端会先 emit done(aborted) 再冒泡一条 error（abort 的常见形状），
     * 两条事件谁先到不确定。若 error 先到就立刻亮红灯，用户会看到「我自己按了停止，
     * 会话却变红了」。这里把红灯延后一小段时间落，窗口内收到任何 done 都取消它。
     */
    const FAIL_DEBOUNCE_MS = 600;
    const failTimers = new Map<string, number>();
    const cancelFail = (sessionId: string): void => {
      const timer = failTimers.get(sessionId);
      if (timer === undefined) return;
      window.clearTimeout(timer);
      failTimers.delete(sessionId);
    };

    on("chat:stream:done", (payload) => {
      const p = payload as { sessionId?: unknown; content?: unknown } | null;
      const sid = typeof p?.sessionId === "string" ? p.sessionId : "";
      if (!sid) return;
      // done 先到 = 这一轮的真实结论，撤掉待落的红灯。
      cancelFail(sid);
      const outcome = settleOutcomeOf(typeof p?.content === "string" ? p.content : undefined);
      setMap((prev) => markSettled(prev, sid, outcome, watchingRef.current));
    });

    on("chat:stream:error", (payload) => {
      const sid = sessionIdOf(payload);
      if (!sid) return;
      cancelFail(sid);
      const timer = window.setTimeout(() => {
        failTimers.delete(sid);
        setMap((prev) => markSettled(prev, sid, "failed", watchingRef.current));
      }, FAIL_DEBOUNCE_MS);
      failTimers.set(sid, timer);
    });

    /**
     * 结算事件（ask:resolved / perm:resolved）只带 requestId，不带 sessionId：
     * 先在本地记住「这个待确认属于哪个会话」，结算时才能把黄灯准确收回。
     */
    const waitingOwners = new Map<string, string>();
    const requestIdOf = (payload: unknown): string => {
      const id = (payload as { requestId?: unknown } | null)?.requestId;
      return typeof id === "string" ? id : "";
    };
    const beginWaiting = (kind: "ask" | "perm") => (payload: unknown): void => {
      const sid = sessionIdOf(payload);
      if (!sid) return;
      const requestId = requestIdOf(payload);
      if (requestId) waitingOwners.set(requestId, sid);
      setMap((prev) => markWaiting(prev, sid, kind));
    };
    const endWaiting = (payload: unknown): void => {
      const requestId = requestIdOf(payload);
      const sid = requestId ? waitingOwners.get(requestId) ?? "" : "";
      if (requestId) waitingOwners.delete(requestId);
      if (!sid) return;
      setMap((prev) => clearWaiting(prev, sid));
    };

    on("ask:user", beginWaiting("ask"));
    on("ask:resolved", endWaiting);
    on("perm:request", beginWaiting("perm"));
    on("perm:resolved", endWaiting);

    // 渲染器重载/窗口重开：主进程补推「当前真正在跑」的会话集合。
    on("chat:running", (payload) => {
      const list = (payload as { sessionIds?: unknown } | null)?.sessionIds;
      if (!Array.isArray(list)) return;
      const ids = list.filter((id): id is string => typeof id === "string" && id.length > 0);
      setMap((prev) => applyRunningSnapshot(prev, ids));
    });

    return () => {
      for (const off of subs) off();
      for (const timer of failTimers.values()) window.clearTimeout(timer);
      failTimers.clear();
    };
  }, [api]);

  return map;
}
