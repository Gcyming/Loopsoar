/**
 * 数据驱动的候选规则（soul/mining）——填的是「反预测从哪来」这个坑。
 *
 * ## 为什么这不是"自己出题自己答"
 *
 * `praxis.ts` 否掉的是：她**凭空想**一条规则、再**用自己的叙述**判它的分。
 * 这里做的是另一件事：从**外生数据**里统计出"哪几个取值和结论相关得异常明显"，
 * 把候选摆在桌上。候选的产生过程不看她的任何说法，只看数据。
 *
 * 是否采纳、怎么质疑、交不交反预测，仍然是她的决定——
 * 工具只负责"把数据里最值得问的几个点指出来"，不替她下判断。
 *
 * ## 判据（都是统计，不是因果）
 *
 * 对每一列（目标列除外）的每个取值 v，算：
 *   · `inRate`  —— 该值下的通过率
 *   · `outRate` —— 其余行的通过率
 *   · `lift`    —— inRate - outRate（区分度）
 *   · 最小值     —— 两组各自至少要有 `MIN_GROUP` 行，否则是噪声
 *
 * **通过率与区分度都不是"规则成立"**：1% 的样本里 100% 通过什么也说明不了。
 * 所以输出里三样都摆出来，并明确写"这是相关性，不是验证结果"。
 */

export interface MinedCandidate {
  /** 单条件规则：`is(列,值)`。 */
  rule: string;
  column: string;
  value: string;
  /** 该值下的行数 / 通过率。 */
  inCount: number;
  inRate: number;
  /** 其余行的行数 / 通过率。 */
  outCount: number;
  outRate: number;
  /** 区分度（inRate - outRate，可能为负：说明这个值与"不通过"相关）。 */
  lift: number;
}

export interface MineOptions {
  /** 目标列（结论）。 */
  target: string;
  /** 哪些取值算通过（已小写化）。 */
  trueValues: readonly string[];
  /** 单列取值域上限（超过只取前 N，按样本数）。 */
  maxValuesPerColumn?: number;
  /** 每组最少行数：低于它一律当噪声丢掉。 */
  minGroup?: number;
  /** 最多给几条候选。 */
  limit?: number;
}

const DEFAULT_MIN_GROUP = 2;
const DEFAULT_LIMIT = 6;

function isTruthy(value: string | undefined, trueValues: readonly string[]): boolean | null {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return null;
  if (trueValues.includes(text)) return true;
  if (["false", "0", "no", "n", "否", "假", "fail", "失败", "failed"].includes(text)) return false;
  return null;
}

/**
 * 找出区分度最高的「单列单值 → 结论」候选。
 *
 * 刻意只做**单条件**：两列组合的候选数量是单列平方级，在几十行数据上必然过拟合，
 * 而且她拿去验的时候几乎都会被反驳——那不是帮她，是制造噪声。
 */
export function mineCandidates(rows: readonly Record<string, string>[], opts: MineOptions): MinedCandidate[] {
  const trueValues = opts.trueValues;
  const minGroup = Math.max(1, Math.floor(opts.minGroup ?? DEFAULT_MIN_GROUP));
  const maxValues = Math.max(1, Math.floor(opts.maxValuesPerColumn ?? 40));
  const limit = Math.max(1, Math.floor(opts.limit ?? DEFAULT_LIMIT));

  // 先算出每行的结论（判不出来的行不参与统计——不替用户猜）。
  const usable = rows
    .map((row) => ({ row, truth: isTruthy(row[opts.target], trueValues) }))
    .filter((item): item is { row: Record<string, string>; truth: boolean } => item.truth !== null);
  if (usable.length === 0) return [];
  const totalPass = usable.filter((item) => item.truth).length;

  // 收集每列的取值（目标列除外）。
  const columns = new Map<string, Map<string, number>>();
  for (const { row } of usable) {
    for (const [column, value] of Object.entries(row)) {
      if (column === opts.target || !value) continue;
      const values = columns.get(column) ?? new Map<string, number>();
      values.set(value, (values.get(value) ?? 0) + 1);
      columns.set(column, values);
    }
  }

  const candidates: MinedCandidate[] = [];
  for (const [column, values] of columns) {
    // 取值太多（例如 ID 列）不参与：每次出现都只有 1 行，全是噪声。
    if (values.size > maxValues) continue;
    for (const [value, count] of values) {
      if (count < minGroup) continue;
      let inPass = 0;
      for (const item of usable) if (item.row[column] === value && item.truth) inPass += 1;
      const outCount = usable.length - count;
      if (outCount < minGroup) continue;
      const outPass = totalPass - inPass;
      const inRate = inPass / count;
      const outRate = outPass / outCount;
      candidates.push({
        rule: atom(column, value),
        column,
        value,
        inCount: count,
        inRate: round(inRate),
        outCount,
        outRate: round(outRate),
        lift: round(inRate - outRate),
      });
    }
  }

  // 区分度绝对值大的优先；同分时样本多的优先（更可信）。
  return candidates
    .sort((a, b) => Math.abs(b.lift) - Math.abs(a.lift) || b.inCount - a.inCount)
    .slice(0, limit);
}

function atom(column: string, value: string): string {
  return `is(${column.replace(/\s+/g, "_")},${value.replace(/\s+/g, "_")})`;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 候选的一句话说明（给模型看：相关 ≠ 因果 ≠ 已验证）。 */
export function describeCandidate(candidate: MinedCandidate): string {
  const direction = candidate.lift >= 0 ? "偏高" : "偏低";
  return (
    `${candidate.rule}：该值下通过率 ${Math.round(candidate.inRate * 100)}%（${candidate.inCount} 行），` +
    `其余 ${Math.round(candidate.outRate * 100)}%（${candidate.outCount} 行）→ 通过率${direction} ${Math.abs(Math.round(candidate.lift * 100))} 个百分点`
  );
}
