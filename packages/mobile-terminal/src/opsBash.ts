/**
 * ops_bash：手机端命令执行工具（名称固定，RepeatGuard key 天然稳定）。
 * schema 与 harness bash 对齐：description 必填 + workdir/timeoutMs 同名 + shell 选择器。
 * 单一执行源：路由到 ExecEngine，与用户终端共用 profile/env/cwd/截断/杀树语义。
 */
import { z } from "zod";

import type { ToolContext, ToolDefinition, ToolResult } from "loopsoar-core/tools/registry";

import { ExecEngineError, type ExecEngine } from "./execEngine.js";
import { execResultToToolResult } from "./execFormat.js";
import { PROFILE_KEYS, type ShellKey } from "./shellProfiles.js";

export const OPS_BASH_TOOL_NAME = "ops_bash";

export const opsBashParameters = z
  .object({
    /** 与 harness bash 同名同义：命令意图说明（审计与防滥用锚点，必填）。 */
    description: z.string().min(1).max(2_000),
    command: z.string().min(1).max(8_000),
    workdir: z.string().min(1).max(1_024).optional(),
    timeoutMs: z.number().int().min(1_000).max(120_000).optional(),
    /** 从已探测 profile 中显式选择 shell；缺省用会话默认 shell。 */
    shell: z.enum(PROFILE_KEYS as unknown as [ShellKey, ...ShellKey[]]).optional(),
  })
  .strict();

export type OpsBashParams = z.infer<typeof opsBashParameters>;

export interface OpsBashToolOptions {
  engine: ExecEngine;
  name?: string;
}

export function createOpsBashTool(opts: OpsBashToolOptions): ToolDefinition {
  return {
    name: opts.name ?? OPS_BASH_TOOL_NAME,
    description:
      "在本机 shell 中执行一条命令（手机/桌面同一引擎）。返回合并输出；超过 20k 字符会截断并落盘。",
    permissions: { terminal: true },
    schema: opsBashParameters,
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = opsBashParameters.safeParse(ctx.params);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return {
          ok: false,
          content: `参数错误：${issue?.path.join(".") ?? ""} ${issue?.message ?? "不合法"}`,
          error: "invalid_params",
        };
      }
      try {
        const result = await opts.engine.run({
          sessionId: ctx.sessionId ?? ctx.agentId,
          command: parsed.data.command,
          ...(parsed.data.workdir ? { cwd: parsed.data.workdir } : {}),
          ...(parsed.data.timeoutMs ? { timeoutMs: parsed.data.timeoutMs } : {}),
          ...(parsed.data.shell ? { profile: parsed.data.shell } : {}),
          ...(ctx.signal ? { signal: ctx.signal } : {}),
          toolName: OPS_BASH_TOOL_NAME,
        });
        return execResultToToolResult(result);
      } catch (err) {
        return toErrorResult(err);
      }
    },
  };
}

export function toErrorResult(err: unknown): ToolResult {
  if (err instanceof ExecEngineError) {
    const suggestion = err.suggestion ? `\n建议：${err.suggestion}` : "";
    return { ok: false, content: `[已拒绝] ${err.message}${suggestion}`, error: err.code };
  }
  return { ok: false, content: `[执行失败] ${err instanceof Error ? err.message : String(err)}`, error: "internal_error" };
}
