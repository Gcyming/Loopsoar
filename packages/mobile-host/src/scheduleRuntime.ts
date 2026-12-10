/**
 * 定时任务运行时：到点创建**新会话**跑一轮，结果写回任务。
 *
 * 三条与 PC 对齐的语义：
 *   · 调度在宿主进程里（App 切后台/页面重载都不影响）；
 *   · 每次触发是独立新会话，不污染当前对话，用户点开就能看全过程；
 *   · 错过窗口（手机息屏/被杀）恢复后 2 小时内补跑一次，避免"睡一晚少一天"。
 */
import type { ChatService } from "loopsoar-services";
import type { ScheduleStore, ScheduleTask } from "./scheduleStore.js";

const TICK_MS = 20_000;
const CATCHUP_MS = 2 * 60 * 60 * 1000;

export interface ScheduleRuntimeOptions {
  store: ScheduleStore;
  chat: () => ChatService;
  /** 生成新会话 id（与 /api/chat/send 同前缀，便于 UI 一致展示）。 */
  newSessionId: () => string;
  /** 触发通知（可选）：宿主用它广播，UI 刷新列表。 */
  onRun?: (task: ScheduleTask, sessionId: string) => void;
  now?: () => number;
}

export interface ScheduleRuntime {
  start: () => void;
  stop: () => void;
  /** 立即跑一次（手动"现在运行"）。 */
  runNow: (id: string) => { accepted: boolean; sessionId?: string; error?: string };
}

export function createScheduleRuntime(opts: ScheduleRuntimeOptions): ScheduleRuntime {
  const now = opts.now ?? Date.now;
  const running = new Set<string>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const execute = (task: ScheduleTask): { accepted: boolean; sessionId?: string; error?: string } => {
    if (running.has(task.id)) return { accepted: false, error: "上一次还没跑完" };
    running.add(task.id);
    const sessionId = opts.newSessionId();
    const run = {
      id: "run-" + Math.random().toString(36).slice(2, 10),
      taskId: task.id,
      taskTitle: task.title,
      startedAt: now(),
      status: "running" as const,
      sessionId,
    };
    try {
      opts.onRun?.(task, sessionId);
    } catch {
      // 通知失败不影响执行
    }
    // 后台自主会话：普通工具确认直接放行，敏感步骤仍拒绝（ChatInput.autonomous）。
    void opts
      .chat()
      .stream({ message: task.prompt, sessionId, mode: "build", autonomous: true })
      .then((result) => {
        const summary = String(result?.finalText ?? "").trim().slice(0, 400);
        opts.store.recordRun(run, { status: "ok", ...(summary ? { summary } : {}), sessionId });
      })
      .catch((err: unknown) => {
        opts.store.recordRun(run, {
          status: "error",
          summary: err instanceof Error ? err.message : String(err),
          sessionId,
        });
      })
      .finally(() => running.delete(task.id));
    return { accepted: true, sessionId };
  };

  const tick = (): void => {
    const at = now();
    for (const task of opts.store.due(at)) {
      // 超过补跑窗口的：只记 missed，不真的去跑（避免开机瞬间连跑一堆积压任务）。
      const late = at - (task.nextRunAt ?? at);
      if (late > CATCHUP_MS) {
        opts.store.recordRun(
          {
            id: "run-" + Math.random().toString(36).slice(2, 10),
            taskId: task.id,
            taskTitle: task.title,
            startedAt: at,
            status: "missed",
          },
          { status: "missed", summary: "错过触发窗口（" + Math.round(late / 60_000) + " 分钟），已跳过" },
        );
        continue;
      }
      execute(task);
    }
  };

  return {
    start: () => {
      if (timer) return;
      opts.store.refresh(now());
      timer = setInterval(tick, TICK_MS);
      timer.unref?.();
    },
    stop: () => {
      if (timer) clearInterval(timer);
      timer = null;
    },
    runNow: (id: string) => {
      const task = opts.store.get(id);
      if (!task) return { accepted: false, error: "任务不存在" };
      return execute(task);
    },
  };
}
