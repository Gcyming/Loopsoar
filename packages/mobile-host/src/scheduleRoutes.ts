/**
 * 定时任务路由：列表 / 保存 / 删除 / 立即运行。
 *
 * 与 PC 的 schedules 域同语义，只是走 HTTP（移动端没有 IPC）。
 */
import type { ServerResponse } from "node:http";
import type { ScheduleRuntime } from "./scheduleRuntime.js";
import type { ScheduleStore, ScheduleTask } from "./scheduleStore.js";

export interface ScheduleRouteDeps {
  pathname: string;
  method: string;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  res: ServerResponse;
  store: ScheduleStore;
  runtime: ScheduleRuntime;
}

function asTaskPatch(body: Record<string, unknown>): Parameters<ScheduleStore["save"]>[0] | null {
  const title = body.title;
  const prompt = body.prompt;
  if (typeof title !== "string" || typeof prompt !== "string") return null;
  const patch: Parameters<ScheduleStore["save"]>[0] = { title, prompt };
  if (typeof body.id === "string") patch.id = body.id;
  if (typeof body.time === "string") patch.time = body.time;
  if (typeof body.date === "string") patch.date = body.date;
  if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
  if (body.frequency === "once" || body.frequency === "daily" || body.frequency === "weekdays" || body.frequency === "weekly") {
    patch.frequency = body.frequency;
  }
  if (Array.isArray(body.weekdays)) {
    patch.weekdays = body.weekdays.filter((value): value is number => typeof value === "number");
  }
  return patch;
}

export async function handleScheduleRoutes(deps: ScheduleRouteDeps): Promise<boolean> {
  const { pathname, method, readBody, sendJson, res } = deps;
  if (!pathname.startsWith("/api/schedules")) return false;

  if (pathname === "/api/schedules" && method === "GET") {
    sendJson(res, 200, {
      tasks: deps.store.list(),
      runs: deps.store.runsFor().slice(0, 30),
      timezoneOffsetMinutes: -new Date().getTimezoneOffset(),
    });
    return true;
  }

  if (pathname === "/api/schedules/save" && method === "POST") {
    const body = await readBody();
    const patch = asTaskPatch(body);
    if (!patch) {
      sendJson(res, 400, { error: "缺少 title / prompt" });
      return true;
    }
    const result = deps.store.save(patch);
    if (!result.ok) {
      sendJson(res, 400, { error: result.error });
      return true;
    }
    sendJson(res, 200, { ok: true, task: result.task as ScheduleTask });
    return true;
  }

  if (pathname === "/api/schedules/remove" && method === "POST") {
    const body = await readBody();
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) {
      sendJson(res, 400, { error: "缺少 id" });
      return true;
    }
    sendJson(res, 200, { ok: deps.store.remove(id), id });
    return true;
  }

  if (pathname === "/api/schedules/run" && method === "POST") {
    const body = await readBody();
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) {
      sendJson(res, 400, { error: "缺少 id" });
      return true;
    }
    const result = deps.runtime.runNow(id);
    sendJson(res, result.accepted ? 200 : 409, result);
    return true;
  }

  sendJson(res, 404, { error: "未知的定时任务操作" });
  return true;
}
