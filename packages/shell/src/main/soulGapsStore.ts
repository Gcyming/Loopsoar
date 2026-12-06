/**
 * 求索缺口账本（壳层）：<dataDir>/soul-gaps.json
 *
 * 与成长账（soulLedger）同一套落盘纪律：原子写、坏文件改名保留现场、
 * 读失败 fail-open 到空账、写失败只回报不抛。
 *
 * 为什么要落盘：缺口是"跨轮、跨会话"的——她今天没查到的东西，
 * 明天再想起来查才有意义。只存内存等于每次重启都失忆。
 */
import fs from "node:fs";
import path from "node:path";
import {
  closeGap,
  emptyGaps,
  gapsToSoulGaps,
  noteGap,
  parseGaps,
  serializeGaps,
  type GapEntry,
  type GapLedger,
} from "loopsoar-core/soul";
import type { SoulGaps } from "loopsoar-core/soul";

export interface SoulGapsStoreOptions {
  dataDir: string;
  now?: () => number;
  fileName?: string;
}

export interface SoulGapsStore {
  /** 当前账本（只读副本）。 */
  ledger(): GapLedger;
  /** 给器魂用的 SoulGaps（planQueries 的输入）。 */
  gaps(): SoulGaps;
  /** 记一条缺口（查不到 / 又被问一次 / 答案没被采信）。 */
  note(input: { term: string; source: GapEntry["source"] }): void;
  /** 查到了 → 关掉这条缺口。 */
  close(term: string): void;
  /** 坏条目（UI/日志可提示"缺口账本有损坏"）。 */
  corrupt(): { index: number; reason: string }[];
}

/**
 * 服务层要的两个回调（组合根只写一行，它的体量有棘轮）。
 *
 * 放在这里而不是 index.ts：这段逻辑（读完→关/累积）属于账本自身，
 * 散在组合根里既不好测，也会随着别的装配一起变长。
 */
export function soulGapsWiring(store: SoulGapsStore): {
  getSoulGaps: () => SoulGaps;
  onSoulQuestOutcome: (input: { terms: string[]; outcome: "answered" | "not-found" | "rejected" }) => void;
} {
  return {
    getSoulGaps: () => store.gaps(),
    onSoulQuestOutcome({ terms, outcome }) {
      for (const term of terms) {
        // 「查到并能核验」才关掉；说查不到、来源不够格都算还欠着。
        if (outcome === "answered") store.close(term);
        else store.note({ term, source: outcome === "not-found" ? "quest-failed" : "answer-rejected" });
      }
    },
  };
}

export function createSoulGapsStore(opts: SoulGapsStoreOptions): SoulGapsStore {
  const now = opts.now ?? (() => Date.now());
  const file = path.join(opts.dataDir, opts.fileName ?? "soul-gaps.json");
  let cached: GapLedger | null = null;
  let corruptList: { index: number; reason: string }[] = [];

  const load = (): GapLedger => {
    if (cached) return cached;
    let text: string | null = null;
    try {
      text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    } catch {
      cached = emptyGaps();
      return cached;
    }
    const parsed = parseGaps(text);
    corruptList = parsed.corrupt;
    if (parsed.corrupt.some((item) => item.index === -1)) {
      // 整份文件不可用：改名保留现场，空账启动（她只是"暂时不记得欠什么"，不是坏掉）。
      try {
        fs.renameSync(file, `${file}.corrupt-${now()}`);
      } catch {
        // 改名失败也继续：宁可没有备份，也不能让求索整体不可用。
      }
    }
    cached = parsed.ledger;
    return cached;
  };

  const persist = (next: GapLedger): void => {
    cached = next;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, serializeGaps(next), "utf8");
      fs.renameSync(tmp, file);
    } catch {
      // 写失败只记账不抛：缺口丢了是遗憾，打断对话是事故。
    }
  };

  return {
    ledger: () => load(),
    gaps: () => gapsToSoulGaps(load()),
    note({ term, source }) {
      const current = load();
      const next = noteGap(current, { term, source, now: now() });
      if (next !== current) persist(next);
    },
    close(term) {
      const current = load();
      const next = closeGap(current, term);
      if (next !== current) persist(next);
    },
    corrupt: () => corruptList,
  };
}
