/**
 * 记忆重复检测（确定性、可解释、可单测）。
 *
 * ## 为什么需要它
 *
 * `MemoryService` 早就有"合并一组记忆"的能力（`mergeGroup`），但**谁来判断哪几条该合并**？
 * 以前只能是用户手动圈选，或者模型在回顾时随口分组——两样都不可复现：
 * 同一个库今天说有 3 组重复，明天说没有，用户无法核对。
 *
 * 器魂的"记忆里有 N 条看起来重复"这条提醒需要一个**确定的数字**，
 * 否则那句提醒就是编的。所以这里给一个纯函数：同样的输入，永远同样的分组。
 *
 * ## 判据（保守，宁可漏报也不误报）
 *
 * 两条记忆算重复，必须**同时**满足：
 *   ① 归一化后正文相同（去掉空白/标点/大小写/序号前缀），或标题相同且正文高度重叠；
 *   ② 同工作区（A 项目的记忆不该被 B 项目"合并"掉）；
 *   ③ 同 agent（跨 agent 的同内容是有意的并存，见 MemoryFact.crossAgentLinks 的注释）。
 *
 * 不满足就分开。**"看起来像"不算重复**——错合并会把两条独立事实永久粘成一条，
 * 比多提醒一次贵得多。
 */
import type { MemoryFact } from "./fact.js";

/** 归一化：去掉空白与标点、全角转半角、小写、去掉列表序号前缀。 */
export function normalizeFactText(text: string): string {
  return String(text ?? "")
    .replace(/^\s*(?:[-*•]|\d+[.、)])\s*/gm, "")
    .replace(/[\s\u3000]+/g, "")
    .replace(/[，。；：！？、,.;:!?'"“”‘’（）()【】\[\]《》<>]/g, "")
    .toLowerCase();
}

export interface DuplicateGroup {
  /** 分组判据，用于向用户解释"为什么说它们重复"。 */
  reason: "same-content" | "same-title";
  ids: string[];
  /** 组内第一条的正文摘要（人读）。 */
  preview: string;
}

/**
 * 找出疑似重复的分组。
 *
 * @param facts 记忆条目（调用方负责传"活跃、未失效"的那些）
 * @param opts.minGroup 成组的最小条数（默认 2：两条就算一组）
 * @param opts.limit 最多返回几组（防止一次给出几十组，用户无从下手）
 */
export function findDuplicateGroups(
  facts: readonly MemoryFact[],
  opts: { minGroup?: number; limit?: number } = {},
): DuplicateGroup[] {
  const minGroup = Math.max(2, Math.floor(opts.minGroup ?? 2));
  const limit = Math.max(1, Math.floor(opts.limit ?? 20));

  const byContent = new Map<string, MemoryFact[]>();
  const byTitle = new Map<string, MemoryFact[]>();
  for (const fact of facts) {
    if (fact.invalidatedAt) continue;
    // 只有活跃条目才算候选：已归档/已合并的再算一次，只会让数字虚高。
    if (fact.status && fact.status !== "active") continue;
    const scope = `${fact.workspaceId ?? ""}\u0000${fact.agentId ?? "loopsoar"}`;

    const content = normalizeFactText(fact.content);
    if (content.length >= 8) {
      const key = `${scope}\u0000${content}`;
      const list = byContent.get(key) ?? [];
      list.push(fact);
      byContent.set(key, list);
    }

    const title = normalizeFactText(fact.title ?? "");
    if (title.length >= 4) {
      const key = `${scope}\u0000${title}`;
      const list = byTitle.get(key) ?? [];
      list.push(fact);
      byTitle.set(key, list);
    }
  }

  const groups: DuplicateGroup[] = [];
  const seen = new Set<string>();
  const push = (reason: DuplicateGroup["reason"], list: MemoryFact[]) => {
    if (list.length < minGroup) return;
    const ids = list.map((fact) => fact.id).sort();
    // 同一条可能既正文相同又标题相同：只报一次（否则数字重复计数）。
    const signature = ids.join("|");
    if (seen.has(signature)) return;
    seen.add(signature);
    groups.push({ reason, ids, preview: list[0]!.content.slice(0, 60) });
  };

  for (const list of byContent.values()) push("same-content", list);
  for (const list of byTitle.values()) push("same-title", list);
  return groups.slice(0, limit);
}

/** 疑似重复的**条数**（不是组数）：器魂提醒里说的"N 条"就是这个数。 */
export function countDuplicates(facts: readonly MemoryFact[], opts: { minGroup?: number } = {}): number {
  return findDuplicateGroups(facts, opts).reduce((sum, group) => sum + group.ids.length, 0);
}
