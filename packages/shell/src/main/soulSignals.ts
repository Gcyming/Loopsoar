/**
 * 器魂建议的信号源（壳层）：把"程序里已经存在、但她看不到"的积压读出来。
 *
 * ## 为什么用模块级安装，而不是构造参数
 *
 * 信号要读 `RuleCandidateStore`，而它在组合根里创建得比 `ChatService` 晚；
 * 把它塞进 ChatService 的构造参数会逼着调换初始化顺序（风险大、收益零）。
 * 这里用"安装一次、之后只读"的形态：`installSoulSignals` 在 store 就绪后调一次，
 * `readSoulSignals` 供服务层随时读——读的时候 store 一定已经在了。
 *
 * ## 为什么每个信号都要 try/catch
 *
 * 读候选数失败、记忆库损坏……这些都不该让"提醒"变成一个抛错的坑。
 * 拿不到就当没有：宁可少提醒一次，也不能打断正在跑的任务。
 */
import type { AdviceSignals } from "loopsoar-core/soul";
import { countDuplicates, type MemoryFact } from "loopsoar-core/memory";

export interface SoulSignalSources {
  /** 待确认规则候选数。 */
  ruleCandidateCount?: () => number;
  /** 疑似重复的记忆条数。 */
  memoryMergeableCount?: () => number;
  /** 可落成技能的候选数。 */
  skillCandidateCount?: () => number;
  /** 最早一条待确认候选积压了几天（null = 没有候选 / 不知道）。 */
  oldestCandidateDays?: () => number | null;
  /** 缺口账本里欠着几个问题。 */
  gapBacklogCount?: () => number;
}

let installed: SoulSignalSources | null = null;

/** 一次性安装的便捷入口：组合根只写一行（它的体量有棘轮）。 */
export function installSoulSignalsFrom(sources: {
  rules?: { list: () => { createdAt?: number }[] };
  skills?: { list: () => { frontmatter: { tags?: string[] } }[] };
  /**
   * 记忆服务：只需要它的 `reviewCandidates`（活跃、未失效的高重要度条目）。
   *
   * 为什么不要求它给个 "duplicateCount"：那要给 MemoryService 加方法、加导入，
   * 而"哪几条算重复"的判据应该**只有一份**（在 core 的 duplicates.ts）。
   * 这里只取候选集，判定留给 core —— 服务层因此一行都不用改。
   */
  memory?: { reviewCandidates: (limit?: number) => unknown[] };
  /** 缺口账本：只读它的条目数（欠着几个问题）。 */
  gaps?: { ledger: () => { entries: unknown[] } };
  now?: () => number;
}): void {
  const now = sources.now ?? (() => Date.now());
  const DAY = 24 * 60 * 60 * 1000;
  installSoulSignals({
    ...(sources.rules ? { ruleCandidateCount: () => sources.rules!.list().length } : {}),
    // 自动沉淀的技能草稿带 auto-candidate 标记，等人过目。
    ...(sources.skills
      ? {
          skillCandidateCount: () =>
            sources.skills!.list().filter((item) => item.frontmatter.tags?.includes("auto-candidate")).length,
        }
      : {}),
    // 疑似重复条数：确定性检测（同输入同结果），不是"看起来像"。
    // 欠着的问题：只数条目，不判断"该不该查"（那是 planQueries 的事）。
    ...(sources.gaps ? { gapBacklogCount: () => sources.gaps!.ledger().entries.length } : {}),
    // 取 500 条活跃记忆做样本：一条会话积累的记忆量级远低于这个数，够用且不慢。
    ...(sources.memory
      ? { memoryMergeableCount: () => countDuplicates(sources.memory!.reviewCandidates(500) as MemoryFact[]) }
      : {}),
    // 「积压多久」用**最早的候选**算，而不是假装知道"上次整理时间"：
    // 我们从来没记录过那个时间，编一个出来就是假的。
    ...(sources.rules
      ? {
          oldestCandidateDays: () => {
            const items = sources.rules!.list();
            const oldest = items.reduce<number | null>((min, item) => {
              const at = typeof item.createdAt === "number" ? item.createdAt : null;
              if (at === null) return min;
              return min === null || at < min ? at : min;
            }, null);
            if (oldest === null) return null;
            return Math.max(0, Math.floor((now() - oldest) / DAY));
          },
        }
      : {}),
  });
}

/** 安装信号源（组合根在 store 就绪后调一次）。重复安装以最后一次为准。 */
export function installSoulSignals(sources: SoulSignalSources): void {
  installed = sources;
}

/** 供测试：清空已安装的信号源。 */
export function __resetSoulSignalsForTests(): void {
  installed = null;
}

function safeCount(read: (() => number) | undefined): number | undefined {
  if (!read) return undefined;
  try {
    const value = read();
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined;
  } catch {
    // 读不到就当没有：提醒缺一条不痛，抛错会打断任务。
    return undefined;
  }
}

/**
 * 读当前信号。
 *
 * 没安装 = 空对象 = 一条建议都不出（`decideAdvice` 对 undefined 全部跳过）。
 * 这正是想要的默认：装了才有提醒。
 */
export function readSoulSignals(): AdviceSignals {
  if (!installed) return {};
  const signals: AdviceSignals = {};
  const rules = safeCount(installed.ruleCandidateCount);
  if (rules !== undefined) signals.ruleCandidates = rules;
  const memory = safeCount(installed.memoryMergeableCount);
  if (memory !== undefined) signals.memoryMergeable = memory;
  const skills = safeCount(installed.skillCandidateCount);
  if (skills !== undefined) signals.skillCandidates = skills;
  const gaps = safeCount(installed.gapBacklogCount);
  if (gaps !== undefined) signals.gapBacklog = gaps;
  if (installed.oldestCandidateDays) {
    try {
      const days = installed.oldestCandidateDays();
      if (typeof days === "number" && Number.isFinite(days)) signals.ruleOldestDays = days;
    } catch {
      // 同上：拿不到就不提。
    }
  }
  return signals;
}
