/**
 * delegate_child：把一个自成一体的子任务交给子代理去跑，主对话继续。
 *
 * 为什么手机端特别需要它：手机上真正稀缺的是**你的注意力**，不是算力。
 * 让子代理去翻文件、跑命令、查资料，主对话只拿回一段结论——
 * 你不用盯着一长串工具轮，也不用担心主上下文被几十个工具结果撑爆。
 *
 * 策略沿用 core 的 engine/subagent.ts（与 PC 同一份规则）：
 *   · 子代理拿到的工具**只减不增**（read 模式剔除一切副作用工具）；
 *   · 委派原语自身永不可被委派（防递归爆炸）；
 *   · 结果截断后才回灌（子代理的输出不能反向撑爆父上下文）。
 */
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "loopsoar-core/tools/registry";
import { runToolLoop } from "loopsoar-core/tool_loop";
import { SteerBus } from "loopsoar-core/steerBus";
import { clipSubagentResult, decideSubagent, deriveSubagentTools } from "loopsoar-core/engine";
import type { LlmClient } from "loopsoar-core/llm";
import type { ToolRegistry } from "loopsoar-core/tools/registry";

export const DELEGATE_TOOL_NAME = "delegate_child";

const params = z
  .object({
    task: z.string().min(1).max(4000).describe("交给子代理的完整任务描述（它看不到主对话，必须自足）"),
    mode: z.enum(["read", "write"]).optional().describe("read=只读调研（默认）；write=允许改动文件"),
  })
  .strict();

export interface DelegateToolOptions {
  registry: ToolRegistry;
  /** 子代理用的模型；返回 undefined 表示未配置。 */
  getLlm: (sessionId?: string) => LlmClient | undefined;
  /** 父剩余 token 预算（用于按份继承）。 */
  remainingTokens?: () => number | undefined;
}

export function createDelegateTool(opts: DelegateToolOptions): ToolDefinition {
  return {
    name: DELEGATE_TOOL_NAME,
    description:
      "把一个自成一体的子任务交给子代理执行，只拿回结论（它的中间工具轮不进主对话）。" +
      "适合：大范围翻文件、跑一段排查、独立调研。task 必须自足描述背景，子代理看不到主对话。",
    permissions: { read: true },
    schema: params,
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = params.safeParse(ctx.params);
      if (!parsed.success) {
        return { ok: false, content: "参数错误：" + (parsed.error.issues[0]?.message ?? "不合法"), error: "invalid_params" };
      }
      const llm = opts.getLlm(ctx.sessionId);
      if (!llm) return { ok: false, content: "[无法委派] 当前没有可用的模型客户端，请先在设置里配置供应商。", error: "no_llm" };

      const mode = parsed.data.mode ?? "read";
      const allTools = opts.registry.list();
      const permissionsOf = (name: string): ReturnType<ToolRegistry["get"]> extends infer T
        ? T extends { permissions: infer P }
          ? P | undefined
          : undefined
        : never => opts.registry.get(name)?.permissions as never;
      const tools = deriveSubagentTools(allTools.map((tool) => tool.name), permissionsOf, mode);
      // decideSubagent 自己会再算一遍工具面（纯函数，与上面同源），这里把父工具面一起传进去。
      const decision = decideSubagent(
        {
          depth: 0,
          mode,
          ...(opts.remainingTokens?.() !== undefined ? { parentRemainingTokens: opts.remainingTokens?.() } : {}),
        },
        allTools.map((tool) => tool.name),
        permissionsOf,
      );
      if (!decision.allowed) {
        return { ok: false, content: "[无法委派] " + (decision.reason ?? "策略拒绝"), error: "delegate_denied" };
      }
      const usable = tools.filter((name) => decision.tools.includes(name));
      if (usable.length === 0) {
        return { ok: false, content: "[无法委派] 当前没有任何可交给子代理的工具。", error: "no_tools" };
      }

      const allowed = new Set(usable);
      const budget = { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 };
      const outcome = await runToolLoop({
        llm,
        // tool_loop 只要 name/description/parameters 三元组；注册表里的 schema 由 registry 负责翻译。
        tools: () =>
          opts.registry
            .toolSchemas()
            .map((item) => item.function)
            .filter((item) => allowed.has(item.name)),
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
              "你是一个子代理，只负责完成交给你的这一个任务。" +
              "你看不到主对话，也不要有寒暄。完成后用简洁结论回复（含关键证据：文件路径、命令输出要点）。",
          },
          { role: "user", content: parsed.data.task },
        ],
      });

      const text = (outcome.finalText ?? "").trim();
      const clipped = clipSubagentResult(text.length > 0 ? text : "（子代理没有产出正文）", decision.maxResultChars);
      return {
        ok: outcome.status === "done",
        content: "[子代理结论]\n" + clipped + (outcome.status === "done" ? "" : "\n（未正常收束：" + outcome.status + "）"),
        ...(outcome.status === "done" ? {} : { error: outcome.status }),
      };
    },
  };
}
