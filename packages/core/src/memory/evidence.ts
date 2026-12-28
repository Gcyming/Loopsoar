/**
 * 失败证据 ↔ 技能关联（纯逻辑，零依赖）。
 *
 * 为什么单独成模块：toolEvidence 只负责「同一工具连续失败 N 次 → 写 lesson」，
 * 它不知道技能目录；MemoryService 负责持久化与注入。这里把两步之间的匹配/标注
 * 抽成纯函数，壳层与测试共用一套规则，且不反向依赖 toolEvidence / skillHost。
 */
import type { MemoryCandidate } from "./store.js";

/** 技能目录的最小只读投影（壳层可从 SkillHost/SkillRegistry 适配；缺省不启用）。 */
export interface MemorySkillRef {
  id: string;
  name?: string;
  description?: string;
  tags?: readonly string[];
  enabled?: boolean;
}

export interface ToolFailureEvidence {
  toolName: string;
  count?: number;
  error?: string;
  sessionId?: string;
  workspaceId?: string;
}

const STOP_TOKENS = new Set([
  "使用", "用户", "可以", "需要", "进行", "问题", "系统", "工具", "功能", "项目", "一个",
  "这个", "以及", "通过", "如果", "我们", "你的", "支持", "当前", "相关", "时候", "没有",
  "the", "and", "for", "with", "that", "this", "from", "your", "when", "use", "using", "into",
]);

/** 归一化词项：ASCII 词（≥2）+ 中文 bigram（过滤高频停用片断）。 */
export function evidenceTokens(text: string): string[] {
  const lower = text.toLowerCase();
  const out: string[] = [];
  for (const word of lower.match(/[a-z0-9][a-z0-9_-]*/g) ?? []) {
    if (word.length >= 2 && !STOP_TOKENS.has(word)) out.push(word);
  }
  for (const run of lower.match(/[\u4e00-\u9fff]+/g) ?? []) {
    for (let i = 0; i + 1 < run.length; i += 1) {
      const gram = run.slice(i, i + 2);
      if (!STOP_TOKENS.has(gram)) out.push(gram);
    }
  }
  return [...new Set(out)];
}

function skillTokens(skill: MemorySkillRef): Set<string> {
  return new Set(
    evidenceTokens(
      `${skill.name ?? ""} ${skill.description ?? ""} ${(skill.tags ?? []).join(" ")}`,
    ),
  );
}

function directToolMention(skill: MemorySkillRef, toolName: string): boolean {
  const tool = toolName.trim().toLowerCase();
  if (tool.length < 2) return false;
  const name = (skill.name ?? "").toLowerCase();
  const id = skill.id.toLowerCase();
  const tags = (skill.tags ?? []).map((tag) => tag.toLowerCase());
  return (
    name.includes(tool) ||
    id.includes(tool) ||
    tags.some((tag) => tag === tool || tag.includes(tool) || tool.includes(tag))
  );
}

/**
 * 给一次工具失败匹配最相关的技能（最多 3 个）。
 * 规则保守：工具名出现在技能名/id/tags 里是强信号；描述/标签与错误文本共享 ≥2 个实词才补充关联。
 */
export function matchSkillsForFailure(
  toolName: string,
  error: string | undefined,
  skills: readonly MemorySkillRef[],
): MemorySkillRef[] {
  if (!toolName.trim()) return [];
  const errorTokens = evidenceTokens(error ?? "");
  const scored: { skill: MemorySkillRef; score: number }[] = [];
  for (const skill of skills) {
    if (skill.enabled === false) continue;
    let score = 0;
    const direct = directToolMention(skill, toolName);
    if (direct) score += 5;
    const description = (skill.description ?? "").toLowerCase();
    if (description.includes(toolName.trim().toLowerCase())) score += 1;
    const tokens = skillTokens(skill);
    let overlap = 0;
    for (const token of errorTokens) if (tokens.has(token)) overlap += 1;
    if (overlap >= 2) score += Math.min(4, overlap * 0.75);
    if (score >= 2 || (direct && score >= 1)) scored.push({ skill, score });
  }
  scored.sort((a, b) => b.score - a.score || a.skill.id.localeCompare(b.skill.id));
  return scored.slice(0, 3).map((item) => item.skill);
}

/** 是否像「工具失败证据」候选（toolEvidence 写的 source/tags，或显式连续失败 lesson）。 */
export function isFailureCandidate(candidate: MemoryCandidate): boolean {
  if (candidate.source === "tool-evidence") return true;
  if (candidate.category === "lesson" && /连续失败/.test(candidate.content)) return true;
  return false;
}

/** 从候选 tags/正文提取失败工具名。 */
export function failureToolName(candidate: MemoryCandidate): string | undefined {
  const toolTag = candidate.tags?.find((tag) => tag.startsWith("tool:"));
  if (toolTag && toolTag.length > 5) return toolTag.slice(5);
  const tags = candidate.tags ?? [];
  const toolIndex = tags.findIndex((tag) => tag === "tool");
  if (toolIndex >= 0 && tags[toolIndex + 1] && tags[toolIndex + 1] !== "tool") return tags[toolIndex + 1];
  const match = candidate.content.match(/工具\s+([^\s：:]+)\s+连续失败/);
  return match?.[1];
}

/** 给失败候选补 `skill:<id>` 标签；不修改原对象；没有匹配则原样返回。 */
export function annotateFailureCandidate(
  candidate: MemoryCandidate,
  skills: readonly MemorySkillRef[],
): MemoryCandidate {
  if (!isFailureCandidate(candidate) || skills.length === 0) return candidate;
  const toolName = failureToolName(candidate);
  if (!toolName) return candidate;
  const matched = matchSkillsForFailure(toolName, candidate.content, skills);
  if (matched.length === 0) return candidate;
  const tags = [...new Set([...(candidate.tags ?? []), ...matched.map((skill) => `skill:${skill.id}`)])];
  return { ...candidate, tags };
}

/** 构造失败证据 lesson 候选（可选；用于抽取管线或测试）。 */
export function failureLessonCandidate(
  evidence: ToolFailureEvidence,
  skills: readonly MemorySkillRef[] = [],
): MemoryCandidate {
  const count = Math.max(1, Math.floor(evidence.count ?? 1));
  const detail = evidence.error?.trim();
  const content = `工具 ${evidence.toolName} 连续失败 ${count} 次${detail ? `：${detail}` : ""}`;
  const matched = matchSkillsForFailure(evidence.toolName, detail ?? content, skills);
  const tags = [
    "tool",
    evidence.toolName,
    "failure-evidence",
    ...matched.map((skill) => `skill:${skill.id}`),
  ];
  return {
    content,
    category: "lesson",
    tags: [...new Set(tags)],
    importance: 6,
    source: "tool-evidence",
    layer: "episodic",
    ...(evidence.workspaceId ? { workspaceId: evidence.workspaceId } : {}),
    ...(evidence.sessionId
      ? { provenance: { sessionId: evidence.sessionId, trust: "tool" as const, capturedBy: "tool" } }
      : {}),
  };
}

/** 查询与技能匹配：名称/id 直接出现是强信号；否则需与名称/标签/描述共享 ≥2 个实词。 */
export function matchSkillsForQuery(
  query: string,
  skills: readonly MemorySkillRef[],
): MemorySkillRef[] {
  const lower = query.toLowerCase();
  if (!lower.trim()) return [];
  const queryTokens = evidenceTokens(query);
  const scored: { skill: MemorySkillRef; score: number }[] = [];
  for (const skill of skills) {
    if (skill.enabled === false) continue;
    const name = (skill.name ?? "").toLowerCase();
    const id = skill.id.toLowerCase();
    let score = 0;
    if (name.length >= 2 && lower.includes(name)) score += 5;
    if (id.length >= 2 && lower.includes(id)) score += 5;
    const tokens = skillTokens(skill);
    let overlap = 0;
    for (const token of queryTokens) if (tokens.has(token)) overlap += 1;
    if (overlap >= 2) score += Math.min(4, overlap * 0.75);
    if (score >= 2) scored.push({ skill, score });
  }
  scored.sort((a, b) => b.score - a.score || a.skill.id.localeCompare(b.skill.id));
  return scored.slice(0, 3).map((item) => item.skill);
}

/**
 * 召回查询增强：当用户话里提到技能/命中技能描述时追加 `skill:<id>`，
 * 让之前带该标签的失败 lesson 因 tagHit 被召回（不改变未匹配技能时的原查询）。
 */
export function boostQueryWithSkills(
  query: string,
  skills: readonly MemorySkillRef[],
): { query: string; matched: MemorySkillRef[] } {
  const matched = matchSkillsForQuery(query, skills);
  if (matched.length === 0) return { query, matched };
  const extra = matched
    .map((skill) => `skill:${skill.id}`)
    .filter((tag) => !query.includes(tag));
  return { query: extra.length > 0 ? `${query} ${extra.join(" ")}` : query, matched };
}
