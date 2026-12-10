/**
 * 文件检查点：改坏之前留一份，随时能整体撤回。
 *
 * 为什么手机端更需要它：屏幕上误触的代价更高，而"让模型改一堆文件"之后
 * 想回到十分钟前的状态，靠记忆逐个改回去不现实。PC 有 checkpoint_*，这里对齐。
 *
 * 存储：<dataDir>/checkpoints/<sessionId>/<id>/，每条一个 manifest + 文件副本。
 * 不留 git 依赖（手机上不一定有 git），也不做全量快照（会撑爆存储）：
 * 只存**被工具写过**的文件，且同一路径只保留最近一次内容。
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "loopsoar-core/tools/registry";

export interface CheckpointEntry {
  id: string;
  sessionId: string;
  label: string;
  createdAt: number;
  /** 相对工作区的路径 → 该文件在检查点目录里的副本名。 */
  files: Record<string, string>;
}

export class CheckpointStore {
  constructor(
    private readonly dataDir: string,
    private readonly rootOf: (sessionId?: string) => string,
    private readonly maxPerSession = 10,
  ) {}

  private dirOf(sessionId: string): string {
    return path.join(this.dataDir, "checkpoints", sessionId);
  }

  private manifestPath(sessionId: string, id: string): string {
    return path.join(this.dirOf(sessionId), id, "manifest.json");
  }

  list(sessionId: string): CheckpointEntry[] {
    const dir = this.dirOf(sessionId);
    let names: string[] = [];
    try { names = fs.readdirSync(dir); } catch { return []; }
    const out: CheckpointEntry[] = [];
    for (const name of names) {
      try {
        out.push(JSON.parse(fs.readFileSync(path.join(dir, name, "manifest.json"), "utf8")) as CheckpointEntry);
      } catch { /* 跳过坏条目 */ }
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  /** 保存当前这些文件的快照（由调用方给出相对路径清单）。 */
  save(sessionId: string, label: string, relPaths: readonly string[]): CheckpointEntry {
    const id = "cp-" + Date.now().toString(36);
    const dir = path.join(this.dirOf(sessionId), id);
    fs.mkdirSync(dir, { recursive: true });
    const root = this.rootOf(sessionId);
    const files: Record<string, string> = {};
    let index = 0;
    for (const rel of relPaths) {
      const abs = path.resolve(root, rel);
      // 只快照工作区内的普通文件；越界/不存在/目录一律跳过（检查点不是备份盘）。
      if (abs !== root && !abs.startsWith(root + path.sep)) continue;
      try {
        if (!fs.statSync(abs).isFile()) continue;
        const copyName = String(index++) + (path.extname(abs) || "");
        fs.copyFileSync(abs, path.join(dir, copyName));
        files[rel] = copyName;
      } catch { /* 读不到就跳过 */ }
    }
    const entry: CheckpointEntry = { id, sessionId, label, createdAt: Date.now(), files };
    fs.writeFileSync(this.manifestPath(sessionId, id), JSON.stringify(entry, null, 2));
    this.trim(sessionId);
    return entry;
  }

  /** 恢复：写回所有仍有副本的文件，返回实际恢复的路径。 */
  restore(sessionId: string, id: string): { restored: string[]; missing: string[] } {
    const entry = this.list(sessionId).find((row) => row.id === id);
    if (!entry) return { restored: [], missing: [] };
    const root = this.rootOf(sessionId);
    const dir = path.join(this.dirOf(sessionId), id);
    const restored: string[] = [];
    const missing: string[] = [];
    for (const [rel, copyName] of Object.entries(entry.files)) {
      const target = path.resolve(root, rel);
      if (target !== root && !target.startsWith(root + path.sep)) continue;
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(dir, copyName), target);
        restored.push(rel);
      } catch {
        missing.push(rel);
      }
    }
    return { restored, missing };
  }

  private trim(sessionId: string): void {
    const all = this.list(sessionId);
    for (const entry of all.slice(this.maxPerSession)) {
      try { fs.rmSync(path.join(this.dirOf(sessionId), entry.id), { recursive: true, force: true }); } catch { /* 忽略 */ }
    }
  }
}

export function registerCheckpointTools(
  registry: { register: (tool: ToolDefinition) => void },
  deps: { store: CheckpointStore },
): void {
  registry.register({
    name: "checkpoint_save",
    description: "给一组文件留快照（改坏之前先存一份）。paths 缺省 = 本轮最近写过的文件。",
    permissions: { write: true },
    schema: z.object({ label: z.string().max(120).optional(), paths: z.array(z.string()).max(200).optional() }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z
        .object({ label: z.string().max(120).optional(), paths: z.array(z.string()).max(200).optional() })
        .safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误", error: "invalid_params" };
      const sessionId = ctx.sessionId ?? ctx.agentId;
      const paths = parsed.data.paths ?? [];
      if (paths.length === 0) {
        return { ok: false, content: "请给出要快照的文件路径（paths）；不猜「本轮写过什么」，猜错比没说更糟。", error: "no_paths" };
      }
      const entry = deps.store.save(sessionId, parsed.data.label ?? "手动检查点", paths);
      const count = Object.keys(entry.files).length;
      return { ok: true, content: `已保存检查点 ${entry.id}（${count}/${paths.length} 个文件）` };
    },
  });

  registry.register({
    name: "checkpoint_list",
    description: "列出本会话保存过的文件检查点（id、标签、涉及文件数、保存时间），用于决定恢复到哪一个。",
    permissions: { read: true },
    schema: z.object({}).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const rows = deps.store.list(ctx.sessionId ?? ctx.agentId);
      if (rows.length === 0) return { ok: true, content: "本会话还没有检查点。" };
      return {
        ok: true,
        content: rows
          .map((row) => `${row.id} · ${row.label} · ${Object.keys(row.files).length} 个文件 · ${new Date(row.createdAt).toLocaleString()}`)
          .join("\n"),
      };
    },
  });

  registry.register({
    name: "checkpoint_restore",
    description: "把文件恢复到某个检查点（只覆盖该检查点里记过的文件）。",
    permissions: { write: true },
    schema: z.object({ checkpointId: z.string().min(1).max(64) }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z.object({ checkpointId: z.string().min(1).max(64) }).safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：checkpointId 必填", error: "invalid_params" };
      const result = deps.store.restore(ctx.sessionId ?? ctx.agentId, parsed.data.checkpointId);
      if (result.restored.length === 0) {
        return { ok: false, content: `没有可恢复的文件（检查点 ${parsed.data.checkpointId} 不存在或副本丢失）`, error: "not_found" };
      }
      return {
        ok: true,
        content: `已恢复 ${result.restored.length} 个文件：${result.restored.slice(0, 10).join(", ")}` +
          (result.missing.length > 0 ? `\n失败 ${result.missing.length} 个：${result.missing.slice(0, 5).join(", ")}` : ""),
      };
    },
  });
}
