/**
 * 定时任务 API（与 PC 的 schedules 域同语义，走 HTTP）。
 */
import type { HostHttp } from "./http.js";
import { asBoolean, asNumber, asRecord, asString } from "./frames.js";

export type ScheduleFrequency = "once" | "daily" | "weekdays" | "weekly";

export interface ScheduleTask {
  id: string;
  title: string;
  prompt: string;
  frequency: ScheduleFrequency;
  time: string;
  date?: string;
  weekdays?: number[];
  enabled: boolean;
  nextRunAt?: number;
  lastRunAt?: number;
  lastStatus?: "ok" | "error" | "running" | "missed";
  lastSummary?: string;
  lastSessionId?: string;
  runCount?: number;
}

export interface SchedulesApi {
  list: () => Promise<ScheduleTask[]>;
  save: (task: Partial<ScheduleTask> & { title: string; prompt: string }) => Promise<{ ok: boolean; error?: string }>;
  remove: (id: string) => Promise<boolean>;
  runNow: (id: string) => Promise<{ accepted: boolean; sessionId?: string; error?: string }>;
}

function asTask(value: unknown): ScheduleTask | null {
  const row = asRecord(value);
  const id = asString(row?.id);
  const title = asString(row?.title);
  if (!id || !title) return null;
  const frequency = asString(row?.frequency);
  const task: ScheduleTask = {
    id,
    title,
    prompt: asString(row?.prompt) ?? "",
    frequency: (frequency === "once" || frequency === "weekly" || frequency === "weekdays" ? frequency : "daily") as ScheduleFrequency,
    time: asString(row?.time) ?? "09:00",
    enabled: asBoolean(row?.enabled) ?? true,
  };
  const date = asString(row?.date);
  if (date) task.date = date;
  if (Array.isArray(row?.weekdays)) task.weekdays = row.weekdays.filter((n): n is number => typeof n === "number");
  const nextRunAt = asNumber(row?.nextRunAt);
  if (nextRunAt !== undefined) task.nextRunAt = nextRunAt;
  const lastRunAt = asNumber(row?.lastRunAt);
  if (lastRunAt !== undefined) task.lastRunAt = lastRunAt;
  const status = asString(row?.lastStatus);
  if (status === "ok" || status === "error" || status === "running" || status === "missed") task.lastStatus = status;
  const summary = asString(row?.lastSummary);
  if (summary) task.lastSummary = summary;
  const sessionId = asString(row?.lastSessionId);
  if (sessionId) task.lastSessionId = sessionId;
  const runCount = asNumber(row?.runCount);
  if (runCount !== undefined) task.runCount = runCount;
  return task;
}

export function createSchedulesApi(http: HostHttp): SchedulesApi {
  return {
    list: async () => {
      const data = await http.getJson<unknown>("/api/schedules");
      const rows = asRecord(data)?.tasks;
      if (!Array.isArray(rows)) return [];
      return rows.map(asTask).filter((task): task is ScheduleTask => task !== null);
    },
    save: async (task) => {
      const data = asRecord(await http.postJson<unknown>("/api/schedules/save", task));
      const error = asString(data?.error);
      return { ok: asBoolean(data?.ok) ?? false, ...(error ? { error } : {}) };
    },
    remove: async (id) => {
      const data = asRecord(await http.postJson<unknown>("/api/schedules/remove", { id }));
      return asBoolean(data?.ok) ?? false;
    },
    runNow: async (id) => {
      const data = asRecord(await http.postJson<unknown>("/api/schedules/run", { id }));
      const error = asString(data?.error);
      const sessionId = asString(data?.sessionId);
      return {
        accepted: asBoolean(data?.accepted) ?? false,
        ...(error ? { error } : {}),
        ...(sessionId ? { sessionId } : {}),
      };
    },
  };
}
