/**
 * 子代理运行记录 + 并行委派。
 *
 * PC 的 subagentTools 把"委派"拆成了五个工具（child/parallel/research/tree/work）加三个
 * 回查工具（tasks/read/resume）。手机上把它们收敛成一套：
 *   · 每个子代理运行都登记在 SubagentRuns 里（id / goal / 状态 / 结论 / 耗时）；
 *   · delegate_parallel 并行跑只读调研，结果按任务顺序回灌；
 *   · subagent_tasks / subagent_read 回查（PC 同名工具）；
 *   · delegate_research / delegate_work 是 delegate_child 的语义别名（只读 / 可写），
 *     保留是因为模型在长任务里会按名字挑模式，硬删会让它找不到"该用哪个"。
 *
 * 规则仍然复用 core 的 engine/subagent.ts：工具面只减不增、深度上限、结果截断。
 */
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolRegistry, ToolResult } from "loopsoar-core/tools/registry";
import { runToolLoop } from "loopsoar-core/tool_loop";
import { SteerBus } from "loopsoar-core/steerBus";
import { clipSubagentResult, decideSubagent, deriveSubagentTools, parallelConcurrency, type SubagentMode } from "loopsoar-core/engine";
import type { LlmClient } from "loopsoar-core/llm";

export interface SubagentRun {
  id: string;
  parentSessionId?: string;
  goal: string;
  mode: SubagentMode;
  status: "running" | "ok" | "error";
  startedAt: number;
  finishedAt?: number;
  result?: string;
  error?: string;
}

const MAX_RUNS = 40;

export class SubagentRuns {
  private readonly runs = new Map<string, SubagentRun>();

  add(run: SubagentRun): void {
    this.runs.set(run.id, run);
    if (this.runs.size > MAX_RUNS) {
      const oldest = [...this.runs.values()].sort((a, b) => a.startedAt - b.startedAt)[0];
      if (oldest) this.runs.delete(oldest.id);
    }
  }

  list(parentSessionId?: string): SubagentRun[] {
    return [...this.runs.values()]
      .filter((run) => !parentSessionId || run.parentSessionId === parentSessionId)
      .sort((a, b) => b.startedAt - a.startedAt);
  }

  get(id: string): SubagentRun | undefined {
    return this.runs.get(id);
  }
}

export interface SubagentToolOptions {
  registry: ToolRegistry;
  getLlm: (sessionId?: string) => LlmClient | undefined;
  runs: SubagentRuns;
}

interface SpawnInput {
  goal: string;
  context?: string;
  mode: SubagentMode;
}

/** 跑一个子代理；返回结论文本（已截断）。 */
async function spawn(
  opts: SubagentToolOptions,
  ctx: ToolContext,
  input: SpawnInput,
): Promise<{ ok: boolean; text: string; runId: string; error?: string }> {
  const llm = opts.getLlm(ctx.sessionId);
  if (!llm) return { ok: false, text: "[无法委派] 当前没有可用的模型客户端，请先在设置里配置供应商。", runId: "", error: "no_llm" };

  const allTools = opts.registry.list();
  const permissionsOf = (name: string) => opts.registry.get(name)?.permissions;
  const decision = decideSubagent({ depth: 0, mode: input.mode }, allTools.map((tool) => tool.name), permissionsOf);
  if (!decision.allowed) return { ok: false, text: "[无法委派] " + (decision.reason ?? "策略拒绝"), runId: "", error: "delegate_denied" };

  const runId = "sub-" + Math.random().toString(36).slice(2, 10);
  const run: SubagentRun = {
    id: runId,
    ...(ctx.sessionId ? { parentSessionId: ctx.sessionId } : {}),
    goal: input.goal.slice(0, 200),
    mode: input.mode,
    status: "running",
    startedAt: Date.now(),
  };
  opts.runs.add(run);

  const allowed = new Set(decision.tools);
  const budget = { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 };
  try {
    const outcome = await runToolLoop({
      llm,
      tools: () =>
        opts.registry.toolSchemas().map((item) => item.function).filter((item) => allowed.has(item.name)),
      executeTool: {
        invoke: async (call) => {
          const tool = opts.registry.get(call.name);
          if (!tool) return { ok: false, content: "子代理没有这个工具：" + call.name, error: "unknown_tool" };
          return tool.execute({
            agentId: (ctx.agentId ?? "delegate") + "-child",
            ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
            platform: ctx.platform,
            params: call.args,
            ...(ctx.signal ? { signal: ctx.signal } : {}),
          });
        },
      },
      limits: { maxRounds: 12, maxToolCalls: 40, maxWallClockMs: decision.timeoutMs },
      budget,
      sink: () => {},
      steers: new SteerBus(),
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      messages: [
        {
          role: "system",
          content:
            "你是一个子代理，只负责完成交给你的这一个任务。你看不到主对话，也不要寒暄。" +
            "完成后用简洁结论回复（含关键证据：文件路径、命令输出要点）。",
        },
        { role: "user", content: input.context ? input.context + "\n\n任务：" + input.goal : input.goal },
      ],
    });
    const text = (outcome.finalText ?? "").trim();
    const clipped = clipSubagentResult(text.length > 0 ? text : "（子代理没有产出正文）", decision.maxResultChars);
    run.status = outcome.status === "done" ? "ok" : "error";
    run.finishedAt = Date.now();
    run.result = clipped;
    if (outcome.status !== "done") run.error = outcome.status;
    return { ok: outcome.status === "done", text: clipped, runId, ...(outcome.status === "done" ? {} : { error: outcome.status }) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    run.status = "error";
    run.finishedAt = Date.now();
    run.error = message;
    return { ok: false, text: "[子代理失败] " + message, runId, error: "delegate_failed" };
  }
}

const goalSchema = z.object({ goal: z.string().min(4).max(4000), context: z.string().max(8000).optional() }).strict();

export function createSubagentTools(opts: SubagentToolOptions): ToolDefinition[] {
  const asResult = (r: { ok: boolean; text: string; runId: string; error?: string }, label = "子代理结论"): ToolResult => ({
    ok: r.ok,
    content: "[" + label + "]" + (r.runId ? " " + r.runId : "") + "\n" + r.text,
    ...(r.error ? { error: r.error } : {}),
  });

  const child = (name: string, mode: SubagentMode, description: string): ToolDefinition => ({
    name,
    description,
    permissions: { read: true },
    schema: goalSchema,
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = goalSchema.safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：" + (parsed.error.issues[0]?.message ?? ""), error: "invalid_params" };
      return asResult(await spawn(opts, ctx, { goal: parsed.data.goal, ...(parsed.data.context ? { context: parsed.data.context } : {}), mode }));
    },
  });

  const parallel: ToolDefinition = {
    name: "delegate_parallel",
    description:
      "并行委派 2–4 个只读调研任务（独立上下文、同一只读工具面）。" +
      "适合互不依赖的读代码/查资料；需要写文件或跑命令时改用 delegate_work。结果按任务顺序回灌。",
    permissions: { read: true },
    schema: z.object({ tasks: z.array(goalSchema).min(2).max(4) }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z.object({ tasks: z.array(goalSchema).min(2).max(4) }).safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：需要 2–4 个任务（每个含 goal）", error: "invalid_params" };
      const { concurrency } = parallelConcurrency(parsed.data.tasks.length);
      const results: { ok: boolean; text: string; runId: string; error?: string }[] = new Array(parsed.data.tasks.length);
      let cursor = 0;
      const worker = async (): Promise<void> => {
        for (;;) {
          const index = cursor++;
          const task = parsed.data.tasks[index];
          if (!task) return;
          results[index] = await spawn(opts, ctx, {
            goal: task.goal,
            ...(task.context ? { context: task.context } : {}),
            mode: "read",
          });
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, parsed.data.tasks.length) }, worker));
      const okCount = results.filter((row) => row?.ok).length;
      const body = results
        .map((row, index) => "── 任务 " + (index + 1) + " ──\n" + (row?.text ?? "（没有结果）"))
        .join("\n\n");
      return {
        ok: okCount > 0,
        content: "[并行委派 " + okCount + "/" + results.length + " 成功]\n\n" + body,
        ...(okCount === results.length ? {} : { error: "partial_failure" }),
      };
    },
  };

  const tasks: ToolDefinition = {
    name: "subagent_tasks",
    description: "列出本会话最近的子代理运行（id / 目标 / 状态 / 耗时）。",
    permissions: { read: true },
    schema: z.object({}).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const rows = opts.runs.list(ctx.sessionId);
      if (rows.length === 0) return { ok: true, content: "本会话还没有子代理运行记录。" };
      return {
        ok: true,
        content: rows
          .map((run) => {
            const cost = run.finishedAt ? Math.round((run.finishedAt - run.startedAt) / 1000) + "s" : "进行中";
            return run.id + " · " + run.status + " · " + run.mode + " · " + cost + " · " + run.goal;
          })
          .join("\n"),
      };
    },
  };

  const read: ToolDefinition = {
    name: "subagent_read",
    description: "按 id 读取某个子代理的完整结论（subagent_tasks 里能看到 id）。",
    permissions: { read: true },
    schema: z.object({ id: z.string().min(1).max(64) }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z.object({ id: z.string().min(1).max(64) }).safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：id 必填", error: "invalid_params" };
      const run = opts.runs.get(parsed.data.id);
      if (!run) return { ok: false, content: "没有这个子代理运行：" + parsed.data.id, error: "not_found" };
      if (run.status === "running") return { ok: true, content: run.id + " 还在运行中（目标：" + run.goal + "）" };
      return {
        ok: run.status === "ok",
        content: run.id + " · " + run.status + " · " + run.goal + "\n\n" + (run.result ?? run.error ?? "（没有结论）"),
      };
    },
  };

  return [
    child("delegate_child", "read", "把一个自成一体的子任务交给子代理，只拿回结论（只读模式）。适合大范围翻文件、独立调研。"),
    child("delegate_research", "read", "同 delegate_child 的只读调研别名（PC 同名工具）。"),
    child("delegate_work", "write", "同 delegate_child 但允许改动文件（write 模式）。需要它真的落地修改时用这个。"),
    parallel,
    tasks,
    read,
  ];
}
