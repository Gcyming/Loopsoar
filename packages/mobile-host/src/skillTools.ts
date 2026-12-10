/**
 * 技能导入与沉淀：skill_import / skill_candidate。
 *
 * 与 PC 同名同语义：
 *   · skill_import：把一个含 SKILL.md 的目录导入技能库（不跟随符号链接、默认不覆盖）；
 *   · skill_candidate：把一段经验写成**候选**草稿（不自动启用），用户可以看过再决定。
 *
 * 为什么候选不自动启用：自动沉淀的技能会悄悄改变之后每一轮的行为，
 * 用户看不到它从哪来、为什么生效——那是最难排查的一类问题。
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "loopsoar-core/tools/registry";

const MAX_SKILL_BYTES = 512 * 1024;

/** 技能 id 规约：小写字母/数字/连字符（与 PC 一致）。 */
function safeId(raw: string): string | null {
  const id = raw.trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return id.length > 0 && id.length <= 64 ? id : null;
}

export interface SkillToolOptions {
  /** 技能库根目录（<dataDir>/skills）。 */
  skillsDir: string;
  /** 工作区根（导入源必须在这里面，避免把任意系统目录搬进来）。 */
  workspaceRoot: () => string;
}

export function createSkillTools(opts: SkillToolOptions): ToolDefinition[] {
  const importTool: ToolDefinition = {
    name: "skill_import",
    description:
      "把工作区内一个含 SKILL.md 的目录导入技能库。默认不覆盖同名技能；不跟随符号链接。写操作需要权限确认。",
    permissions: { read: true, write: true },
    schema: z.object({ path: z.string().min(1).max(1000), id: z.string().max(120).optional(), overwrite: z.boolean().optional() }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z
        .object({ path: z.string().min(1).max(1000), id: z.string().max(120).optional(), overwrite: z.boolean().optional() })
        .safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：" + (parsed.error.issues[0]?.message ?? ""), error: "invalid_params" };
      const root = path.resolve(opts.workspaceRoot());
      const source = path.resolve(parsed.data.path);
      if (source !== root && !source.startsWith(root + path.sep)) {
        return { ok: false, content: "[拒绝] 只能导入工作区内的目录（" + parsed.data.path + "）", error: "outside_workspace" };
      }
      const skillFile = path.join(source, "SKILL.md");
      if (!fs.existsSync(skillFile)) {
        return { ok: false, content: "[错误] 这不是技能目录：缺少 SKILL.md", error: "not_skill" };
      }
      const stat = fs.statSync(skillFile);
      if (stat.size > MAX_SKILL_BYTES) return { ok: false, content: "[错误] SKILL.md 过大", error: "too_large" };
      const id = safeId(parsed.data.id ?? path.basename(source));
      if (!id) return { ok: false, content: "[错误] 技能 id 不合法（只允许小写字母/数字/连字符）", error: "invalid_id" };
      const target = path.join(opts.skillsDir, id);
      if (fs.existsSync(target) && parsed.data.overwrite !== true) {
        return { ok: false, content: "[已存在] 技能 " + id + " 已存在；确认要覆盖请传 overwrite: true", error: "exists" };
      }
      try {
        fs.mkdirSync(opts.skillsDir, { recursive: true });
        // 逐文件复制，跳过符号链接（防止把工作区外的内容带进技能库）
        fs.cpSync(source, target, { recursive: true, dereference: false, force: parsed.data.overwrite === true });
      } catch (err) {
        return { ok: false, content: "[错误] 导入失败：" + (err instanceof Error ? err.message : String(err)), error: "import_failed" };
      }
      return { ok: true, content: "已导入技能 " + id + " → " + target };
    },
  };

  const candidateTool: ToolDefinition = {
    name: "skill_candidate",
    description:
      "把一段可复用的经验写成技能候选草稿（存到技能库的 candidates 下，不自动启用）。" +
      "适合「这次这么做有效」的复盘沉淀；用户确认后才会变成正式技能。",
    permissions: { read: true, write: true },
    schema: z.object({ name: z.string().min(2).max(80), when: z.string().min(4).max(400), steps: z.array(z.string().max(400)).min(1).max(20) }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z
        .object({ name: z.string().min(2).max(80), when: z.string().min(4).max(400), steps: z.array(z.string().max(400)).min(1).max(20) })
        .safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：" + (parsed.error.issues[0]?.message ?? ""), error: "invalid_params" };
      const id = safeId(parsed.data.name);
      if (!id) return { ok: false, content: "[错误] 名称不合法（只允许小写字母/数字/连字符）", error: "invalid_id" };
      const dir = path.join(opts.skillsDir, "candidates");
      try {
        fs.mkdirSync(dir, { recursive: true });
        const body = [
          "---",
          "name: " + id,
          "status: candidate",
          "---",
          "",
          "## 何时使用",
          parsed.data.when,
          "",
          "## 步骤",
          ...parsed.data.steps.map((step, index) => index + 1 + ". " + step),
          "",
        ].join("\n");
        const file = path.join(dir, id + ".md");
        fs.writeFileSync(file, body);
        return { ok: true, content: "已写入技能候选：" + file + "\n（还不是正式技能；确认后可移到 " + opts.skillsDir + " 下）" };
      } catch (err) {
        return { ok: false, content: "[错误] 写入失败：" + (err instanceof Error ? err.message : String(err)), error: "write_failed" };
      }
    },
  };

  return [importTool, candidateTool];
}
