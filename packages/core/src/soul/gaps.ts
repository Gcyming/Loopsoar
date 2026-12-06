/**
 * 求索的**缺口账本**（纯逻辑）。
 *
 * ## 为什么需要它
 *
 * `quest.ts` 早有完整的一套：`worthQuerying` 挡碎片、`termOf` 抽词、
 * `planQueries` 排优先级、`acceptAnswer` 粗判答案够不够、`questFailNote` 说"没查到"。
 * 但它的输入 `SoulGaps` 由宿主注入，而**壳层从来没有注入过**——
 * 于是 `planQueries({})` 永远返回空数组，求索退化成一句"这一轮是补知识缺口"的通用提示。
 *
 * 也就是说：她从来不知道自己缺什么。这一层补的就是那个账本，并且由 Loopsoar 自己长出来——
 *
 *   · **查不到**（来源核验 ok=false / 明确说没找到）→ 记一条缺口，count+1
 *   · **又问了一次**（同一 term 再次出现）→ count+1（问两次说明真没答到）
 *   · **查到并带上可核验来源** → 关掉这条缺口
 *
 * ## 边界
 *
 * 这里只维护"她还欠着哪些问题"，**不判断答案对不对**（那是 verify/sources 的事）。
 * 也不去自动查——查是老规矩：由 Agent 这一轮执行，她只提供"该查什么"。
 */
import type { SoulGaps } from "./quest.js";

/** 同一个缺口最多记多少次（防刷屏：连问 5 次已经说明这条路走不通了）。 */
export const MAX_GAP_COUNT = 5;
/** 账本最多保留多少条（超了丢最久没被问到的）。 */
export const MAX_GAPS = 60;

export interface GapEntry {
  term: string;
  count: number;
  /** 最近一次记下的时间；用于淘汰与排序。 */
  at: number;
  /** 来源标记：宁可粗糙也要能倒查。 */
  source: "quest-failed" | "repeated-question" | "answer-rejected";
}

export interface GapLedger {
  version: 1;
  entries: GapEntry[];
}

export function emptyGaps(): GapLedger {
  return { version: 1, entries: [] };
}

/**
 * 记一条缺口（已存在则 count+1 并刷新时间）。
 *
 * 为什么合并而不是各记一条：同一件事被记三次会让它看起来"特别重要"，
 * 于是在下一轮求索里排到最前——而她其实只是多问了两次同一句话。
 */
export function noteGap(
  ledger: GapLedger,
  input: { term: string; source: GapEntry["source"]; now: number },
): GapLedger {
  const term = String(input.term ?? "").trim();
  if (!term) return ledger;
  const existing = ledger.entries.find((entry) => entry.term === term);
  const entries = existing
    ? ledger.entries.map((entry) =>
        entry.term === term
          ? { ...entry, count: Math.min(MAX_GAP_COUNT, entry.count + 1), at: input.now, source: input.source }
          : entry,
      )
    : [...ledger.entries, { term, count: 1, at: input.now, source: input.source }];
  // 超容量时丢最久没被问到的：近期问题更值得拿来求索。
  const trimmed = entries.length > MAX_GAPS ? entries.slice().sort((a, b) => b.at - a.at).slice(0, MAX_GAPS) : entries;
  return { version: 1, entries: trimmed };
}

/** 查到了 → 关掉这条缺口（删掉，而不是留个 count=0 的墓碑）。 */
export function closeGap(ledger: GapLedger, term: string): GapLedger {
  const key = String(term ?? "").trim();
  if (!key) return ledger;
  const entries = ledger.entries.filter((entry) => entry.term !== key);
  return entries.length === ledger.entries.length ? ledger : { version: 1, entries };
}

/** 想查的东西（按次数与新鲜度排；给 planQueries 用）。 */
export function gapsToSoulGaps(ledger: GapLedger): SoulGaps {
  if (ledger.entries.length === 0) return {};
  const sorted = ledger.entries.slice().sort((a, b) => b.count - a.count || b.at - a.at);
  return {
    unknown_terms: sorted.map((entry) => ({ term: entry.term, count: entry.count, source: entry.source })),
  };
}

/** 解析（坏条目跳过并回报，不整份丢弃）。 */
export function parseGaps(text: string | null | undefined): {
  ledger: GapLedger;
  corrupt: { index: number; reason: string }[];
} {
  if (!text || !text.trim()) return { ledger: emptyGaps(), corrupt: [] };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ledger: emptyGaps(), corrupt: [{ index: -1, reason: "JSON 解析失败" }] };
  }
  const entries: unknown = (raw as { entries?: unknown })?.entries;
  if (!Array.isArray(entries)) return { ledger: emptyGaps(), corrupt: [{ index: -1, reason: "缺少 entries 数组" }] };
  const out: GapEntry[] = [];
  const corrupt: { index: number; reason: string }[] = [];
  entries.forEach((item, index) => {
    const value = item as Partial<GapEntry>;
    if (!value || typeof value.term !== "string" || !value.term.trim()) {
      corrupt.push({ index, reason: "term 缺失" });
      return;
    }
    out.push({
      term: value.term.trim(),
      count: typeof value.count === "number" && value.count > 0 ? Math.min(MAX_GAP_COUNT, Math.floor(value.count)) : 1,
      at: typeof value.at === "number" ? value.at : 0,
      source: value.source === "quest-failed" || value.source === "repeated-question" || value.source === "answer-rejected"
        ? value.source
        : "quest-failed",
    });
  });
  return { ledger: { version: 1, entries: out.slice(0, MAX_GAPS) }, corrupt };
}

export function serializeGaps(ledger: GapLedger): string {
  return JSON.stringify({ version: 1, entries: ledger.entries }, null, 2);
}
