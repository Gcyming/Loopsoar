/** 工具结果格式化：合并输出 + 退出码/超时注记（ops_bash 与 ops_run_code 共用）。 */
import type { ToolResult } from "loopsoar-core/tools/registry";

import type { ExecResult } from "./execEngine.js";

export function execResultToToolResult(result: ExecResult): ToolResult {
  const parts: string[] = [];
  if (result.content) parts.push(result.content);
  if (result.timedOut) parts.push(`[超时 ${result.durationMs}ms，已终止]`);
  else if (result.exitCode !== null && result.exitCode !== 0) parts.push(`[退出码 ${result.exitCode}]`);
  if (result.aborted) parts.push("[执行已取消]");
  if (result.truncatedByBytes) parts.push("[输出超过捕获上限，已丢弃部分]");
  const content = parts.join("\n").trimEnd() || "(无输出)";
  if (result.ok) return { ok: true, content };
  const error = result.timedOut
    ? "timeout"
    : result.aborted
      ? "aborted"
      : result.exitCode === null
        ? "signal"
        : `exit_code_${result.exitCode}`;
  return { ok: false, content, error };
}
