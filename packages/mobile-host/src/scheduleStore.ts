/**
 * 定时任务（自动巡航）：存储 + 下次触发计算。
 *
 * 对齐 PC 的语义（契约见 loopsoar-contracts/schemas 的 ScheduleInput）：
 *   · 时间一律按**本机本地时间**解释，不存 UTC —— 避免 DST/时区迁移后任务漂移到陌生时刻；
 *   · 每种频率自己算 nextRunAt 并落盘，UI 只展示不猜；
 *   · 触发时创建**新会话**，不污染当前对话。
 *
 * 这里只做纯逻辑与落盘；真正跑对话在 scheduleRuntime.ts（依赖 ChatService）。
 */
import fs from "node:fs";
import path from "node:path";

export type ScheduleFrequency = "once" | "daily" | "weekdays" | "weekly";

export interface ScheduleTask {
  id: string;
  title: string;
  prompt: string;
  frequency: ScheduleFrequency;
  /** HH:mm（本地时间）。 */
  time: string;
  /** once 必填：YYYY-MM-DD。 */
  date?: string;
  /** weekly：1=周一 … 7=周日。 */
  weekdays?: number[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastRunAt?: number;
  nextRunAt?: number;
  lastStatus?: "ok" | "error" | "running" | "missed";
  lastSummary?: string;
  lastSessionId?: string;
  runCount?: number;
}

export interface ScheduleRun {
  id: string;
  taskId: string;
  taskTitle: string;
  startedAt: number;
  finishedAt?: number;
  status: "running" | "ok" | "error" | "missed";
  summary?: string;
  sessionId?: string;
}

const MAX_TASKS = 50;
const MAX_RUNS = 30;

/** 解析 "HH:mm" 成本地时间戳（当天）。 */
function atTime(day: Date, time: string): number {
  const [hour, minute] = time.split(":").map((part) => Number.parseInt(part, 10));
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour || 0, minute || 0, 0, 0).getTime();
}

/**
 * 算下一次触发时间；返回 undefined 表示"不会再触发"（once 已过期 / 配置不完整）。
 *
 * @param after 从什么时刻之后找（通常是 now）
 */
export function nextRunAt(task: Pick<ScheduleTask, "frequency" | "time" | "date" | "weekdays">, after = Date.now()): number | undefined {
  const from = new Date(after);
  if (task.frequency === "once") {
    if (!task.date) return undefined;
    const [year, month, day] = task.date.split("-").map((part) => Number.parseInt(part, 10));
    const at = atTime(new Date(year || 1970, (month || 1) - 1, day || 1), task.time);
    return at > after ? at : undefined;
  }
  if (task.frequency === "daily") {
    const today = atTime(from, task.time);
    return today > after ? today : atTime(new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1), task.time);
  }
  if (task.frequency === "weekdays") {
    for (let step = 0; step < 8; step += 1) {
      const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + step);
      const weekday = day.getDay(); // 0=周日, 6=周六
      if (weekday === 0 || weekday === 6) continue;
      const at = atTime(day, task.time);
      if (at > after) return at;
    }
    return undefined;
  }
  // weekly：ISO 1=周一 … 7=周日，JS 0=周日 → 换算
  const wanted = new Set((task.weekdays ?? []).map((value) => (value === 7 ? 0 : value)));
  for (let step = 0; step < 15; step += 1) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + step);
    if (!wanted.has(day.getDay())) continue;
    const at = atTime(day, task.time);
    if (at > after) return at;
  }
  return undefined;
}

function validId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id);
}

export class ScheduleStore {
  readonly file: string;
  private tasks: ScheduleTask[] = [];
  private runs: ScheduleRun[] = [];

  constructor(private readonly dataDir: string) {
    this.file = path.join(dataDir, "schedules.json");
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as { tasks?: ScheduleTask[]; runs?: ScheduleRun[] };
      this.tasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
      this.runs = Array.isArray(parsed.runs) ? parsed.runs : [];
    } catch {
      // 首次启动或文件损坏：从空开始
    }
  }

  list(): ScheduleTask[] {
    return [...this.tasks].sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity));
  }

  get(id: string): ScheduleTask | undefined {
    return this.tasks.find((task) => task.id === id);
  }

  runsFor(id?: string): ScheduleRun[] {
    const rows = id ? this.runs.filter((run) => run.taskId === id) : this.runs;
    return [...rows].sort((a, b) => b.startedAt - a.startedAt);
  }

  /** 保存（新建或更新）；返回校验错误字符串。 */
  save(input: Partial<ScheduleTask> & { title: string; prompt: string }): { ok: boolean; task?: ScheduleTask; error?: string } {
    const title = String(input.title ?? "").trim();
    const prompt = String(input.prompt ?? "").trim();
    if (!title) return { ok: false, error: "任务名称不能为空" };
    if (!prompt) return { ok: false, error: "任务内容不能为空" };
    const time = String(input.time ?? "").trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return { ok: false, error: "时间必须是 HH:mm" };
    const frequency = input.frequency ?? "daily";
    if (frequency === "once" && !input.date) return { ok: false, error: "单次任务必须选择日期" };
    if (frequency === "weekly" && (input.weekdays ?? []).length === 0) return { ok: false, error: "每周任务至少选择一天" };

    const now = Date.now();
    const existing = input.id ? this.get(input.id) : undefined;
    const id = existing?.id ?? "task-" + Math.random().toString(36).slice(2, 10);
    if (!validId(id)) return { ok: false, error: "任务 id 不合法" };
    const task: ScheduleTask = {
      id,
      title,
      prompt,
      frequency,
      time,
      ...(input.date ? { date: input.date } : {}),
      ...(input.weekdays ? { weekdays: [...new Set(input.weekdays)].sort((a, b) => a - b) } : {}),
      enabled: input.enabled ?? existing?.enabled ?? true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(existing?.lastRunAt !== undefined ? { lastRunAt: existing.lastRunAt } : {}),
      ...(existing?.lastStatus ? { lastStatus: existing.lastStatus } : {}),
      ...(existing?.lastSummary ? { lastSummary: existing.lastSummary } : {}),
      ...(existing?.lastSessionId ? { lastSessionId: existing.lastSessionId } : {}),
      ...(existing?.runCount !== undefined ? { runCount: existing.runCount } : {}),
    };
    const next = nextRunAt(task, now);
    if (next !== undefined) task.nextRunAt = next;

    this.tasks = existing ? this.tasks.map((row) => (row.id === id ? task : row)) : [task, ...this.tasks].slice(0, MAX_TASKS);
    this.flush();
    return { ok: true, task };
  }

  remove(id: string): boolean {
    const before = this.tasks.length;
    this.tasks = this.tasks.filter((task) => task.id !== id);
    if (this.tasks.length === before) return false;
    this.runs = this.runs.filter((run) => run.taskId !== id);
    this.flush();
    return true;
  }

  /** 记录一次运行结果并重算下次触发。 */
  recordRun(run: ScheduleRun, outcome: { status: "ok" | "error" | "missed"; summary?: string; sessionId?: string }): void {
    this.runs = [{ ...run, ...outcome, finishedAt: Date.now() }, ...this.runs].slice(0, MAX_RUNS);
    const task = this.get(run.taskId);
    if (task) {
      task.lastRunAt = run.startedAt;
      task.lastStatus = outcome.status;
      if (outcome.summary) task.lastSummary = outcome.summary.slice(0, 600);
      if (outcome.sessionId) task.lastSessionId = outcome.sessionId;
      task.runCount = (task.runCount ?? 0) + 1;
      task.updatedAt = Date.now();
      const next = nextRunAt(task, Date.now());
      if (next !== undefined) task.nextRunAt = next;
      else delete task.nextRunAt;
    }
    this.flush();
  }

  /** 到点该跑的任务（只取已启用且有 nextRunAt 的）。 */
  due(now = Date.now()): ScheduleTask[] {
    return this.tasks.filter((task) => task.enabled && typeof task.nextRunAt === "number" && task.nextRunAt <= now);
  }

  /** 重新计算所有任务的下次触发（启动/改时间后调用）。 */
  refresh(now = Date.now()): void {
    for (const task of this.tasks) {
      const next = nextRunAt(task, now);
      if (next !== undefined) task.nextRunAt = next;
      else delete task.nextRunAt;
    }
    this.flush();
  }

  private flush(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ version: 1, tasks: this.tasks, runs: this.runs }, null, 2));
    } catch {
      // 落盘失败不致命：内存里仍然可用，下次保存再试
    }
  }
}
