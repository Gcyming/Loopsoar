/**
 * ops_run_code：语言运行时执行工具（schema 固定为 {runtime, code}）。
 * 语义：临时文件 → 解释器 → 流式事件 → 20k 截断 + spill → 超时杀进程树。
 */
import { z } from "zod";

import type { ToolContext, ToolDefinition } from "loopsoar-core/tools/registry";

import type { ExecEngine } from "./execEngine.js";
import { execResultToToolResult } from "./execFormat.js";
import { toErrorResult } from "./opsBash.js";

export const OPS_RUN_CODE_TOOL_NAME = "ops_run_code";

export const opsRunCodeParameters = z
  .object({
    runtime: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,31}$/),
    code: z.string().min(1).max(200_000),
    workdir: z.string().min(1).max(1_024).optional(),
    timeoutMs: z.number().int().min(1_000).max(120_000).optional(),
  })
  .strict();

export type OpsRunCodeParams = z.infer<typeof opsRunCodeParameters>;

export interface OpsRunCodeToolOptions {
  engine: ExecEngine;
  name?: string;
}

export function createOpsRunCodeTool(opts: OpsRunCodeToolOptions): ToolDefinition {
  return {
    name: opts.name ?? OPS_RUN_CODE_TOOL_NAME,
    description:
      "用指定语言运行时执行一段代码（node/python3 等，按已探测注册的运行时）。输出超过 20k 字符会截断并落盘。",
    permissions: { terminal: true },
    schema: opsRunCodeParameters,
    async execute(ctx: ToolContext) {
      const parsed = opsRunCodeParameters.safeParse(ctx.params);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return {
          ok: false,
          content: `参数错误：${issue?.path.join(".") ?? ""} ${issue?.message ?? "不合法"}`,
          error: "invalid_params",
        };
      }
      try {
        const result = await opts.engine.runCode({
          sessionId: ctx.sessionId ?? ctx.agentId,
          runtime: parsed.data.runtime,
          code: parsed.data.code,
          ...(parsed.data.workdir ? { cwd: parsed.data.workdir } : {}),
          ...(parsed.data.timeoutMs ? { timeoutMs: parsed.data.timeoutMs } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
        });
        return execResultToToolResult(result);
      } catch (err) {
        return toErrorResult(err);
      }
    },
  };
}
