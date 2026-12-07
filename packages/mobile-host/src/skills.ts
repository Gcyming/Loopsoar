/**
 * 技能（SKILL.md）加载：扫描 <dataDir>/skills 与 <workspace>/.loopsoar/skills。
 *
 * 为什么只注入文本不提供工具：与桌面一致——技能是「给模型看的做法」，
 * 真正的能力仍走工具与权限链；把技能当代码执行会把授权绕过成「跑个脚本」。
 */
import fs from "node:fs";
import path from "node:path";
import { parseSkillMarkdown } from "loopsoar-core/skill";

export interface SkillEntry {
  name: string;
  description: string;
  source: "data" | "workspace";
  path: string;
  body: string;
}

const MAX_FILE_BYTES = 128 * 1024;

function readSkillsIn(dir: string, source: "data" | "workspace"): SkillEntry[] {
  const out: SkillEntry[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(dir, entry.name, "SKILL.md");
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
      const raw = fs.readFileSync(file, "utf8");
      const parsed = parseSkillMarkdown(raw, entry.name);
      out.push({
        name: parsed.frontmatter.name || entry.name,
        description: parsed.frontmatter.description ?? "",
        source,
        path: file,
        body: parsed.body,
      });
    } catch {
      // 坏技能跳过，不影响其它技能
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export class SkillHost {
  constructor(
    private readonly dataDir: string,
    private readonly workspaceRoot: string,
  ) {}

  list(): SkillEntry[] {
    return [
      ...readSkillsIn(path.join(this.dataDir, "skills"), "data"),
      ...readSkillsIn(path.join(this.workspaceRoot, ".loopsoar", "skills"), "workspace"),
    ];
  }

  get(name: string): SkillEntry | undefined {
    const target = name.trim().toLowerCase();
    return this.list().find((entry) => entry.name.toLowerCase() === target);
  }

  /** 按用户消息挑最多 2 条技能，拼成提示词段（没有命中返回空串）。 */
  promptFor(userText: string): string {
    const text = userText.toLowerCase();
    if (!text.trim()) return "";
    const hits = this.list()
      .map((entry) => {
        const name = entry.name.toLowerCase();
        let score = 0;
        if (text.includes(name)) score += 5;
        for (const token of name.split(/[-_.\s]+/)) {
          if (token.length >= 3 && text.includes(token)) score += 2;
        }
        if (entry.description && text.includes(entry.description.slice(0, 8).toLowerCase())) score += 1;
        return { entry, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);
    if (hits.length === 0) return "";
    // 每条技能只给"名字 + 一句话"，正文靠 skill_read 按需取。
    // 之前直接把 body 前 600 字塞进来，两条技能就是 1200 字——每轮都付这份钱，
    // 而用户九成时间只用到其中一条。
    return [
      "【可用技能】以下做法与本轮相关；需要完整步骤时调用 skill_read 取正文：",
      ...hits.map(({ entry }) => {
        const desc = (entry.description || entry.body.replace(/\s+/g, " ")).trim();
        return `— ${entry.name} — ${desc.length > 90 ? desc.slice(0, 90) + "…" : desc}`;
      }),
    ].join("\n");
  }
}
