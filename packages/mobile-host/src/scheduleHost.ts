/**
 * 定时任务的宿主装配：store + runtime + 路由，一处创建，组合根只拿一个对象。
 *
 * 为什么单独成文件：server.ts 是组合根且有体量天花板，而这三件东西天然是一套
 * （store 落盘、runtime 定时触发、routes 读写）。放一起读起来也更像一件事。
 */
import type { ServerResponse } from "node:http";
import type { ChatService } from "loopsoar-services";
import { ScheduleStore } from "./scheduleStore.js";
import { createScheduleRuntime, type ScheduleRuntime } from "./scheduleRuntime.js";
import { handleScheduleRoutes } from "./scheduleRoutes.js";

export interface ScheduleHostOptions {
  dataDir: string;
  /** 惰性取 chat（chat 依赖 registry/kernel，构造顺序在 hosts 之后）。 */
  chat: () => ChatService;
  newSessionId: () => string;
  onRun?: (taskTitle: string, sessionId: string) => void;
}

export interface ScheduleHost {
  store: ScheduleStore;
  runtime: ScheduleRuntime;
  start: () => void;
  stop: () => void;
  /** 由 server 在请求管线里调用；返回 true 表示已处理。 */
  handle: (input: {
    pathname: string;
    method: string;
    readBody: () => Promise<Record<string, unknown>>;
    sendJson: (res: ServerResponse, status: number, body: unknown) => void;
    res: ServerResponse;
  }) => Promise<boolean>;
}

export function createScheduleHost(opts: ScheduleHostOptions): ScheduleHost {
  const store = new ScheduleStore(opts.dataDir);
  const runtime = createScheduleRuntime({
    store,
    chat: opts.chat,
    newSessionId: opts.newSessionId,
    ...(opts.onRun ? { onRun: (task, sessionId) => opts.onRun?.(task.title, sessionId) } : {}),
  });
  return {
    store,
    runtime,
    start: () => runtime.start(),
    stop: () => runtime.stop(),
    handle: (input) => handleScheduleRoutes({ ...input, store, runtime }),
  };
}
