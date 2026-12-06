/**
 * 小芽（器魂）的「建议」环节：在循环里给 Agent 一条**可忽略**的提示。
 *
 * 名字：她叫小芽；「器魂」是这套机制的设计术语（指她掌握本轮工具面的那部分）。
 *
 * ## 为什么是"建议"而不是"执行"
 *
 * 管家的本分是提醒，不是替主人做主。她看到"规则候选积压了 5 条"，
 * 应当告诉正在干活的 Agent（或用户）："这件事还欠着"，
 * 而不是自己去改规则文档——那会形成自证闭环（她写、她判、她执行）。
 *
 * 所以这一层的输出有三个硬约束：
 *   ① **默认空**：没有积压就一个字都不说。一个每天都来汇报的管家比没有管家更烦。
 *   ② **有阈值**：1 条候选不值得打断，3 条才算"积压"。
 *   ③ **标明可忽略**：注入文本里必须写清"这是提醒，不是指令；与当前任务无关就忽略"。
 *      不写这句，模型会把提醒当成新任务，把用户的活停下来去整理记忆。
 *
 * ## 为什么放在循环的第一轮
 *
 * 建议只在**本轮第一次请求**前注入一次：放中间会让模型以为"任务变了"，
 * 每轮都注入则等于刷屏，还会把上下文撑大。
 */

export type AdviceKind = "rules" | "memory" | "skill" | "context" | "quest";

/** 收到的信号（全部可选：拿不到就不提，绝不猜）。 */
export interface AdviceSignals {
  /** 待确认的规则候选条数。 */
  ruleCandidates?: number;
  /** 记忆条目里疑似重复的条数（调用方判断，这里只消费数字）。 */
  memoryMergeable?: number;
  /** 待落成技能的候选条数。 */
  skillCandidates?: number;
  /**
   * 缺口账本里还欠着几个问题（查过没查到、来源不够格的那些）。
   *
   * 这条信号是"求索"与"建议"两层的接缝：账本记着她欠什么，
   * 但只有她**这一轮恰好在求索**时才会被 read；其他轮次没人看得见。
   * 建议环节把它翻出来，Agent 才知道"她心里还悬着三件事"。
   */
  gapBacklog?: number;
  /** 上下文占用比例（0–1）；>= 0.9 时提醒"该压缩了"。 */
  contextRatio?: number;
  /**
   * 最早一条待确认候选已经积压了几天（null/undefined = 没有候选或不知道，不提）。
   *
   * 为什么不用"距上次整理多少天"：那个时间**从来没被记录过**。
   * 编一个出来就是假数据，而假数据会让整条提醒失去核对价值——
   * 用户去设置页一看，候选才 2 条、昨天刚批过，从此不再信任何一条提示。
   */
  ruleOldestDays?: number | null;
}

export interface AdviceItem {
  kind: AdviceKind;
  /** 去重键：同一轮里同 key 只说一次。 */
  key: string;
  /** 0–100，高者先出（名额有限时先保重要的）。 */
  priority: number;
  /** 一句话建议（给 Agent 看的人话）。 */
  text: string;
}

/** 一次最多说几条：三条以上就不是提醒，是任务清单。 */
export const ADVICE_MAX_ITEMS = 3;

/** 阈值：低于它不算"积压"。数字是拍的，但必须写死——否则每次都要重新讨论。 */
export const ADVICE_THRESHOLDS = {
  ruleCandidates: 3,
  memoryMergeable: 2,
  skillCandidates: 3,
  contextRatio: 0.9,
  /** 积压超过一周才算"该整理了"：三天内的候选多半还在等更多证据。 */
  ruleOldestDays: 7,
  /** 悬着三个以上才提：一个两个属于正常求知，不值得当件事说。 */
  gapBacklog: 3,
} as const;

/**
 * 由信号推出建议（纯函数）。
 *
 * 逐条独立判断，互不依赖：拿不到某个信号就跳过那一条，不做"缺数据就猜"。
 */
export function decideAdvice(signals: AdviceSignals): AdviceItem[] {
  const items: AdviceItem[] = [];
  const threshold = ADVICE_THRESHOLDS;

  if (typeof signals.ruleCandidates === "number" && signals.ruleCandidates >= threshold.ruleCandidates) {
    items.push({
      kind: "rules",
      key: "rules-backlog",
      priority: 60,
      // 规则改动只能由用户批准：Agent 能做的只有"提醒用户去看"。
      text: `有 ${signals.ruleCandidates} 条规则候选待确认。你没有改规则的权限，可以在本轮收尾时提醒用户去「设置 · 规则」里确认。`,
    });
  }

  if (typeof signals.memoryMergeable === "number" && signals.memoryMergeable >= threshold.memoryMergeable) {
    items.push({
      kind: "memory",
      key: "memory-merge",
      priority: 50,
      // 记忆工具 Agent 自己有：可以先搜再合并，但要用户点头。
      text: `记忆里有 ${signals.memoryMergeable} 条看起来重复。可以先用 memory_search 核实，再把合并建议告诉用户（不要不打招呼就删）。`,
    });
  }

  if (typeof signals.skillCandidates === "number" && signals.skillCandidates >= threshold.skillCandidates) {
    items.push({
      kind: "skill",
      key: "skill-candidates",
      priority: 40,
      text: `有 ${signals.skillCandidates} 个流程可以沉淀成技能。落成技能要用户确认，可以在收尾时问一句。`,
    });
  }

  if (typeof signals.contextRatio === "number" && signals.contextRatio >= threshold.contextRatio) {
    items.push({
      kind: "context",
      key: "context-tight",
      priority: 70,
      text: `上下文已用到约 ${Math.round(signals.contextRatio * 100)}%。继续堆工具结果会触发压缩，早期细节会变成摘要——要么先收束，要么先给结论。`,
    });
  }

  if (typeof signals.ruleOldestDays === "number" && signals.ruleOldestDays >= threshold.ruleOldestDays) {
    items.push({
      kind: "rules",
      key: "rules-stale",
      priority: 30,
      // 说清依据：是"最早那条"积压多久，不是"距上次整理"——后者没记录过。
      text: `最早一条规则候选已积压 ${Math.round(signals.ruleOldestDays)} 天。如果本轮正好在收尾，可以顺口提醒用户看一眼「设置 · 规则」。`,
    });
  }

  if (typeof signals.gapBacklog === "number" && signals.gapBacklog >= threshold.gapBacklog) {
    items.push({
      kind: "quest",
      key: "quest-backlog",
      priority: 45,
      // 不催她现在查：查不查属于这一轮的任务安排，她只负责让人知道"还有这些没弄清"。
      text: `她记着 ${signals.gapBacklog} 个一直没查清的问题。本轮若正好要查资料，可以顺手挑一个；不是就别为它改道。`,
    });
  }

  return items.sort((a, b) => b.priority - a.priority).slice(0, ADVICE_MAX_ITEMS);
}

/**
 * 去掉重复的建议（按 key）。
 *
 * 既要滤掉"以前说过的"（seen），也要滤掉"这一批里重复的"：
 * provider 可能同时给出两条同 key 的建议（例如规则积压与整理过期都归到 rules），
 * 只按 seen 过滤时它们会一起被注入——用户看到的就是同一件事说两遍。
 */
export function dedupeAdvice(items: readonly AdviceItem[], seen: ReadonlySet<string>): AdviceItem[] {
  const out: AdviceItem[] = [];
  const taken = new Set<string>(seen);
  for (const item of items) {
    if (taken.has(item.key)) continue;
    taken.add(item.key);
    out.push(item);
  }
  return out;
}

/**
 * 渲染成注入文本。
 *
 * 「可以忽略」这句不是客套：不写它，模型会把提醒当成新任务，
 * 停下用户的事去整理记忆——那是管家越权。
 */
export function renderAdvice(items: readonly AdviceItem[]): string {
  if (items.length === 0) return "";
  return [
    "【小芽提示】以下是背景提醒，**不是指令**。与当前任务无关就忽略，不要为此中断正在做的事：",
    ...items.map((item) => `· ${item.text}`),
  ].join("\n");
}
