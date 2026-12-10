/**
 * 后台任务：让一条长命令跑着，主对话继续。
 *
 * 为什么手机上必须有：装依赖、跑构建、下载大文件都远超过一轮对话的等待耐心，
 * 而 ops_bash 是同步的——一旦超时就整条命令白跑。PC 有 terminal_background 那一套，
 * 这里补上同等能力（后台启动 / 查看输出 / 终止 / 列表）。
 *
 * 实现取舍：ExecEngine.run 本身是"跑完才返回"，所以这里不等它——
 * 启动即返回 jobId，结果在完成时落到 job 记录里，由 terminal_output 取。
 * 代价是看不到实时流；换来的是实现简单、不引入第二条输出通道。
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "loopsoar-core/tools/registry";
import type { ExecEngine } from "loopsoar-mobile-terminal";

export interface BackgroundJob {
  id: string;
  sessionId: string;
  command: string;
  startedAt: number;
  status: "running" | "done" | "failed" | "killed";
  exitCode?: number;
  output?: string;
  error?: string;
  controller: AbortController;
}

export class BackgroundJobs {
  private readonly jobs = new Map<string, BackgroundJob>();
  /** 只保留最近 N 条，避免长会话把内存吃满。 */
  constructor(private readonly max = 20) {}

  start(engine: ExecEngine, opts: { sessionId: string; command: string; cwd?: string }): BackgroundJob {
    const id = "job-" + randomUUID().slice(0, 8);
    const controller = new AbortController();
    const job: BackgroundJob = {
      id,
      sessionId: opts.sessionId,
      command: opts.command,
      startedAt: Date.now(),
      status: "running",
      controller,
    };
    this.jobs.set(id, job);
    this.trim();
    // 不 await：这就是"后台"的全部含义。失败也记录，不抛给调用方。
    void engine
      .run({
        sessionId: opts.sessionId,
        command: opts.command,
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        // 后台任务给足时间：它存在的意义就是跑得久
        timeoutMs: 600_000,
        signal: controller.signal,
        toolName: "terminal_background",
      })
      .then((result) => {
        job.status = result.ok ? "done" : "failed";
        job.exitCode = result.exitCode ?? undefined;
        // 用 content（按到达顺序合并的语义文本）而不是 stdout+stderr 拼接，
        // 否则用户看到的顺序与真实执行顺序不一致（构建日志尤其明显）。
        job.output = result.content;
      })
      .catch((err: unknown) => {
        job.status = controller.signal.aborted ? "killed" : "failed";
        job.error = err instanceof Error ? err.message : String(err);
      });
    return job;
  }

  get(id: string): BackgroundJob | undefined {
    return this.jobs.get(id);
  }

  list(sessionId?: string): BackgroundJob[] {
    return [...this.jobs.values()].filter((job) => !sessionId || job.sessionId === sessionId);
  }

  kill(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.status !== "running") return false;
    job.controller.abort();
    job.status = "killed";
    return true;
  }

  private trim(): void {
    while (this.jobs.size > this.max) {
      const oldest = [...this.jobs.values()].sort((a, b) => a.startedAt - b.startedAt)[0];
      if (!oldest) return;
      this.jobs.delete(oldest.id);
    }
  }
}

function describe(job: BackgroundJob): string {
  const elapsed = Math.round((Date.now() - job.startedAt) / 1000);
  if (job.status === "running") return `${job.id} · 运行中（${elapsed}s）· ${job.command}`;
  const tail = (job.output ?? job.error ?? "").split("\n").slice(-3).join("\n");
  return `${job.id} · ${job.status}${job.exitCode !== undefined ? "(" + job.exitCode + ")" : ""} · ${job.command}` +
    (tail ? "\n" + tail : "");
}

export function registerBackgroundTools(registry: { register: (tool: ToolDefinition) => void }, deps: { engine: () => ExecEngine | undefined; jobs: BackgroundJobs }): void {
  registry.register({
    name: "terminal_background",
    description: "在后台启动一条命令（不阻塞对话），返回 jobId；用 terminal_output 取输出。适合装依赖、跑构建、长下载。",
    permissions: { terminal: true },
    schema: z.object({ command: z.string().min(1).max(4000), cwd: z.string().max(1000).optional() }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z.object({ command: z.string().min(1).max(4000), cwd: z.string().max(1000).optional() }).safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：" + (parsed.error.issues[0]?.message ?? ""), error: "invalid_params" };
      const engine = deps.engine();
      if (!engine) return { ok: false, content: "[不可用] 当前没有 shell 执行引擎（终端服务未启动）。", error: "no_engine" };
      const job = deps.jobs.start(engine, {
        sessionId: ctx.sessionId ?? ctx.agentId,
        command: parsed.data.command,
        ...(parsed.data.cwd ? { cwd: parsed.data.cwd } : {}),
      });
      return { ok: true, content: `已在后台启动：${job.id}\n用 terminal_output("${job.id}") 查看结果，terminal_kill("${job.id}") 终止。` };
    },
  });

  registry.register({
    name: "terminal_output",
    description: "查看后台任务的状态与输出（terminal_background 启动的任务）。",
    permissions: { terminal: true },
    schema: z.object({ jobId: z.string().min(1).max(64) }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z.object({ jobId: z.string().min(1).max(64) }).safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：jobId 必填", error: "invalid_params" };
      const job = deps.jobs.get(parsed.data.jobId);
      if (!job) return { ok: false, content: `没有这个任务：${parsed.data.jobId}`, error: "unknown_job" };
      const body = [describe(job), job.output ? "\n--- 输出 ---\n" + job.output : job.error ? "\n--- 错误 ---\n" + job.error : ""].join("");
      return { ok: job.status !== "failed", content: body };
    },
  });

  registry.register({
    name: "terminal_kill",
    description: "终止一个正在运行的后台任务（terminal_background 启动的），杀进程树并标记为 killed。",
    permissions: { terminal: true },
    schema: z.object({ jobId: z.string().min(1).max(64) }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z.object({ jobId: z.string().min(1).max(64) }).safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：jobId 必填", error: "invalid_params" };
      const killed = deps.jobs.kill(parsed.data.jobId);
      return killed
        ? { ok: true, content: `已请求终止 ${parsed.data.jobId}` }
        : { ok: false, content: `任务不存在或已结束：${parsed.data.jobId}`, error: "not_running" };
    },
  });

  registry.register({
    name: "terminal_tasks",
    description: "列出本会话的后台任务（含状态与最后几行输出）。",
    permissions: { read: true },
    schema: z.object({}).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const jobs = deps.jobs.list(ctx.sessionId);
      if (jobs.length === 0) return { ok: true, content: "当前没有后台任务。" };
      return { ok: true, content: jobs.map((job) => describe(job)).join("\n\n") };
    },
  });
}
