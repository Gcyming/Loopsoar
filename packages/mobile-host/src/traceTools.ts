/**
 * 轨迹工具：trace_summary / trace_read。
 *
 * 手机上没接 PC 那套 trace 采集管线，但**事实源头本来就有**：宿主把每一轮事件写进
 * journal（<dataDir>/runs/<sessionId>.jsonl）。所以这里直接读 journal 现算统计，
 * 而不是再造一份采集器——两套采集只会互相打架。
 *
 * 用途很具体：跑完一个长任务，问"哪一步慢/哪一步失败"，不用翻几十张工具卡。
 */
import fs from "node:fs";
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "loopsoar-core/tools/registry";

export interface TraceStats {
  turns: number;
  toolCalls: number;
  failures: number;
  perTool: { name: string; calls: number; failures: number; maxMs: number; totalMs: number }[];
}

interface JournalRow {
  type?: string;
  ts?: number;
  data?: Record<string, unknown>;
}

/** 读 journal 并算统计（纯函数，测试可注入行）。 */
export function summarizeTrace(rows: readonly JournalRow[]): TraceStats {
  const stats: TraceStats = { turns: 0, toolCalls: 0, failures: 0, perTool: [] };
  const byTool = new Map<string, { calls: number; failures: number; maxMs: number; totalMs: number }>();
  /** tool/call 与 tool/result 用 callId 配对算耗时。 */
  const started = new Map<string, { name: string; at: number }>();

  for (const row of rows) {
    if (row.type === "turn/start") stats.turns += 1;
    if (row.type === "tool/call") {
      stats.toolCalls += 1;
      // journal 里的字段名是 toolCallId / toolName（不是 id / name）——
      // 按猜的名字读会全部落进 "unknown"，统计看着有数但没有任何信息量。
      const id = String((row.data?.toolCallId ?? row.data?.id ?? "") as string);
      const name = String((row.data?.toolName ?? row.data?.name ?? "") as string) || "unknown";
      const entry = byTool.get(name) ?? { calls: 0, failures: 0, maxMs: 0, totalMs: 0 };
      entry.calls += 1;
      byTool.set(name, entry);
      if (id) started.set(id, { name, at: typeof row.ts === "number" ? row.ts : Date.now() });
      continue;
    }
    if (row.type === "tool/result") {
      const id = String((row.data?.toolCallId ?? row.data?.id ?? "") as string);
      const name = String((row.data?.toolName ?? row.data?.name ?? "") as string) || started.get(id)?.name || "unknown";
      const entry = byTool.get(name) ?? { calls: 0, failures: 0, maxMs: 0, totalMs: 0 };
      // 内核把工具结果放在 data.result 里（{ok, content, error}），不是 data.ok——
      // 按外层读会把每次失败都算成成功。
      const result = row.data?.result as { ok?: boolean } | undefined;
      const ok = result?.ok !== false;
      if (!ok) {
        entry.failures += 1;
        stats.failures += 1;
      }
      const begin = started.get(id);
      if (begin && typeof row.ts === "number") {
        const ms = Math.max(0, row.ts - begin.at);
        entry.maxMs = Math.max(entry.maxMs, ms);
        entry.totalMs += ms;
      }
      byTool.set(name, entry);
    }
  }
  stats.perTool = [...byTool.entries()]
    .map(([name, value]) => ({ name, ...value }))
    .sort((a, b) => b.calls - a.calls);
  return stats;
}

function readJournal(file: string, limit = 4000): JournalRow[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const lines = text.split("\n");
  const rows: JournalRow[] = [];
  // 只取尾部若干行：长会话的 journal 可能几万行，全读没必要
  for (const line of lines.slice(Math.max(0, lines.length - limit))) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed) as JournalRow);
    } catch {
      // 半行/损坏：跳过
    }
  }
  return rows;
}

export interface TraceToolOptions {
  /** 某会话的 journal 文件路径；返回 undefined 表示还没有记录。 */
  journalOf: (sessionId: string) => string | undefined;
}

export function createTraceTools(opts: TraceToolOptions): ToolDefinition[] {
  return [
    {
      name: "trace_summary",
      description:
        "汇总本会话的工具调用轨迹：回合数、调用次数、失败数，以及每个工具的调用/失败/最慢耗时。" +
        "诊断「为什么慢、哪一步失败」时先看它；只读。",
      permissions: { read: true },
      schema: z.object({}).strict(),
      async execute(ctx: ToolContext): Promise<ToolResult> {
        const file = opts.journalOf(ctx.sessionId ?? "");
        if (!file) return { ok: true, content: "本会话还没有轨迹记录（从下一次工具调用开始）。" };
        const stats = summarizeTrace(readJournal(file));
        if (stats.toolCalls === 0 && stats.turns === 0) return { ok: true, content: "本会话还没有工具调用记录。" };
        const lines = stats.perTool.map((row) => {
          const avg = row.calls > 0 ? Math.round(row.totalMs / row.calls) : 0;
          return "  " + row.name.padEnd(20) + " 调用 " + row.calls + " · 失败 " + row.failures + " · 平均 " + avg + "ms · 最慢 " + row.maxMs + "ms";
        });
        return {
          ok: true,
          content:
            "回合 " + stats.turns + " · 工具调用 " + stats.toolCalls + " · 失败 " + stats.failures + "\n" + lines.join("\n"),
        };
      },
    },
    {
      name: "trace_read",
      description: "按工具名读最近的失败记录（最多 10 条），用于定位具体报错；只读。",
      permissions: { read: true },
      schema: z.object({ tool: z.string().max(80).optional() }).strict(),
      async execute(ctx: ToolContext): Promise<ToolResult> {
        const parsed = z.object({ tool: z.string().max(80).optional() }).safeParse(ctx.params);
        if (!parsed.success) return { ok: false, content: "参数错误", error: "invalid_params" };
        const file = opts.journalOf(ctx.sessionId ?? "");
        if (!file) return { ok: true, content: "本会话还没有轨迹记录。" };
        const rows = readJournal(file);
        const names = new Map<string, string>();
        const failures: string[] = [];
        for (const row of rows) {
          const id = String((row.data?.toolCallId ?? row.data?.id ?? "") as string);
          if (row.type === "tool/call" && id) names.set(id, String((row.data?.toolName ?? row.data?.name ?? "") as string));
          const failResult = row.data?.result as { ok?: boolean; content?: string } | undefined;
          if (row.type !== "tool/result" || failResult?.ok !== false) continue;
          const name = String((row.data?.toolName ?? row.data?.name ?? "") as string) || names.get(id) || "unknown";
          if (parsed.data.tool && name !== parsed.data.tool) continue;
          const detail = String(failResult?.content ?? row.data?.reason ?? "").slice(0, 200);
          failures.push(name + ": " + (detail || "（没有细节）"));
        }
        if (failures.length === 0) return { ok: true, content: "没有失败记录" + (parsed.data.tool ? "（工具 " + parsed.data.tool + "）" : "") + "。" };
        return { ok: true, content: "最近 " + Math.min(10, failures.length) + " 条失败：\n" + failures.slice(-10).join("\n") };
      },
    },
  ];
}
