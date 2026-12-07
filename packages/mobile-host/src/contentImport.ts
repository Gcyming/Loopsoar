/**
 * 把设备上的文件"装"进正确位置。
 *
 * 手机上没有"拖进目录"这回事，用户能做的只有"在文件管理器里选中一个文件"。
 * 所以每条导入路径都要自己判断：这个文件属于哪一类内容、应该落到哪里、要不要改名。
 *
 * 三类落点：
 *   · 技能 —— <workspace>/.loopsoar/skills/<名字>/SKILL.md（名字取自 front-matter 或文件名）
 *   · 规则 —— <workspace>/AGENTS.md（已存在时备份成 AGENTS.md.bak-<时间戳>，不静默覆盖）
 *   · 扩展 —— <dataDir>/extensions/<id>/（只接受 .json 清单或 zip 包，其它拒绝）
 */
import fs from "node:fs";
import path from "node:path";
import { parseSkillMarkdown } from "loopsoar-core/skill";

export interface ImportResult {
  ok: boolean;
  kind: string;
  target?: string;
  error?: string;
}

function sanitizeName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export interface ImportContext {
  workspaceRoot: string;
  dataDir: string;
}

export function importContentFile(ctx: ImportContext, kind: string, filePath: string): ImportResult {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return { ok: false, kind, error: "文件不存在：" + filePath };
  }
  if (!stat.isFile()) return { ok: false, kind, error: "只能导入文件" };
  // 读前限额：技能/规则是文本，超过 1MB 基本是选错了文件
  if (stat.size > 1024 * 1024) return { ok: false, kind, error: "文件太大（上限 1MB）" };

  if (kind === "skill") {
    const text = fs.readFileSync(filePath, "utf8");
    // 用与运行时同一个解析器：导入的东西必须和"已经能跑"的技能格式完全一致，
    // 否则会出现"导入成功但技能列表里没有"这种最难查的状态。
    const parsed = parseSkillMarkdown(text);
    const name = sanitizeName(parsed?.frontmatter?.name ?? path.basename(filePath, path.extname(filePath)));
    if (!name) return { ok: false, kind, error: "无法确定技能名字（文件里没有 name，文件名也不可用）" };
    const dir = path.join(ctx.workspaceRoot, ".loopsoar", "skills", name);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, "SKILL.md");
    fs.writeFileSync(target, text, "utf8");
    return { ok: true, kind, target };
  }

  if (kind === "rule") {
    const text = fs.readFileSync(filePath, "utf8");
    if (text.trim().length === 0) return { ok: false, kind, error: "文件是空的" };
    const target = path.join(ctx.workspaceRoot, "AGENTS.md");
    // 已有规则先备份：覆盖用户的约束文件是不可逆的破坏
    if (fs.existsSync(target)) {
      fs.copyFileSync(target, target + ".bak-" + Date.now());
    }
    fs.writeFileSync(target, text, "utf8");
    return { ok: true, kind, target };
  }

  if (kind === "extension") {
    const ext = path.extname(filePath).toLowerCase();
    if (ext !== ".json") {
      return {
        ok: false,
        kind,
        error: "扩展导入只接受 loopsoar.extension.json（zip 包请在电脑上解压后整目录拷入）",
      };
    }
    let manifest: { id?: unknown; name?: unknown; main?: unknown };
    try {
      manifest = JSON.parse(fs.readFileSync(filePath, "utf8")) as typeof manifest;
    } catch {
      return { ok: false, kind, error: "不是合法 JSON" };
    }
    const rawId = typeof manifest.id === "string" ? manifest.id : typeof manifest.name === "string" ? manifest.name : "";
    const id = sanitizeName(rawId);
    if (!id) return { ok: false, kind, error: "清单里没有 id 或 name" };
    const dir = path.join(ctx.dataDir, "extensions", id);
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, "loopsoar.extension.json");
    fs.copyFileSync(filePath, target);
    // 清单里声明了 main 但目录里没有那个文件：明确告知（否则扩展会静默起不来）
    const mainRel = typeof manifest.main === "string" ? manifest.main : "";
    if (mainRel && !fs.existsSync(path.join(dir, mainRel))) {
      return {
        ok: true,
        kind,
        target,
        error: "清单已装入，但缺少入口文件 " + mainRel + "：请把它一起放进 " + dir,
      };
    }
    return { ok: true, kind, target };
  }

  return { ok: false, kind, error: "未知的导入类型：" + kind };
}
