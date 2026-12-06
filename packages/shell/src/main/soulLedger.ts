/**
 * 器魂成长账（壳层）：<dataDir>/soul-practice.json
 *
 * 与 core/soul/practice.ts 的分工与站点授权完全一致：
 *   · core —— 纯逻辑（结算反预测、算灵性分、解析/序列化）；
 *   · 这里 —— 落盘、损坏恢复、给工具层一个"读-改-写"的入口。
 *
 * 为什么必须落盘：规则账只在内存里的话，"这条规则上次被打过脸"这件事
 * 在进程重启后就消失了——她就永远在第一次犯同一个错，成长递归名存实亡。
 *
 * 失败策略：读失败 → 空账（功能可用，只是没有历史）；写失败 → 只回报不抛。
 */
import fs from "node:fs";
import path from "node:path";
import {
  addDoubt,
  divergences,
  emptyPractice,
  noteObservation,
  parsePractice,
  serializePractice,
  settleDoubts,
  type Divergence,
  type PendingDoubt,
  type PracticeState,
  type PraxisCard,
  type SettledDoubt,
} from "loopsoar-core/soul";
import type { PraxisRuleRow, PraxisVerdict } from "loopsoar-core/soul";

export interface SoulLedgerStoreOptions {
  dataDir: string;
  now?: () => number;
  fileName?: string;
}

export interface SoulLedgerStore {
  /** 当前状态（首次访问从磁盘加载）。 */
  state(): PracticeState;
  /** 落盘里的坏条目（UI/日志可提示"成长账有损坏"）。 */
  corrupt(): Array<{ index: number; reason: string }>;
  /** 结算反预测（本轮 verdict 来自 runPraxis）。 */
  settle(input: { target: string; verdicts: Map<string, PraxisVerdict> }): SettledDoubt[];
  /** 更新规则账（runPraxis 返回的新账整份写回）。 */
  saveLedger(ledger: Record<string, PraxisRuleRow>): { ok: boolean; error?: string };
  /** 账本里出现过的规则表达式（按被反驳次数降序：最该被提醒的排前面）。 */
  ledgerRules(): string[];
  /** 登记一条反预测。 */
  doubt(input: { rule: string; counterRule: string; expectCounter: boolean; target: string }): { ok: boolean; pending: PendingDoubt[]; error?: string };
  /** 待验证的反预测（UI 可展示"她正在质疑什么"）。 */
  pending(): PendingDoubt[];
  /** 记一次"这条规则在这个数据集上的结果"（跨数据集分歧靠它）。 */
  observe(input: { rule: string; dataset: string; verdict: PraxisVerdict }): void;
  /** 跨数据集不一致（同一条规则在 A 成立、在 B 不成立）。 */
  divergences(): Divergence[];
}

/**
 * chat 需要的三个 praxis 回调（组合根只写一行，它的体量有棘轮）。
 *
 * 三件事必须成套：卡片与规则给出去判、账本读进来承接、判完写回去。
 * 少任何一件，"同一条错规则下一轮还会被当成新规则"。
 */
export function praxisWiring(store: SoulLedgerStore, cards: () => { cards: PraxisCard[]; origin: string } | undefined) {
  return {
    getSoulPraxis: () => {
      const live = cards();
      return live
        ? { cards: live.cards, hypotheses: store.ledgerRules().slice(0, 8).map((expr) => ({ expr })) }
        : {};
    },
    getSoulPraxisLedger: () => store.state().ledger,
    setSoulPraxisLedger: (ledger: Parameters<SoulLedgerStore["saveLedger"]>[0]) => store.saveLedger(ledger),
  };
}

export function createSoulLedgerStore(opts: SoulLedgerStoreOptions): SoulLedgerStore {
  const now = opts.now ?? (() => Date.now());
  const file = path.join(opts.dataDir, opts.fileName ?? "soul-practice.json");
  let cached: PracticeState | null = null;
  let corruptList: Array<{ index: number; reason: string }> = [];

  const load = (): PracticeState => {
    if (cached) return cached;
    let text: string | null = null;
    try {
      text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    } catch {
      cached = emptyPractice();
      return cached;
    }
    const parsed = parsePractice(text);
    corruptList = parsed.corrupt;
    if (parsed.corrupt.some((item) => item.index === -1 && item.reason.includes("JSON"))) {
      // 整份文件不可解析：改名保留现场，空账启动（与 site grants 同一策略）。
      try {
        fs.renameSync(file, `${file}.corrupt-${now()}`);
      } catch {
        // 改名失败也继续：宁可没有备份，也不能让验证功能整体不可用。
      }
    }
    cached = parsed.state;
    return cached;
  };

  const persist = (next: PracticeState): { ok: boolean; error?: string } => {
    cached = next;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, serializePractice(next), "utf8");
      fs.renameSync(tmp, file);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  };

  return {
    state: () => load(),
    corrupt: () => corruptList,
    settle({ target, verdicts }) {
      const result = settleDoubts(load(), { target, verdicts, now: now() });
      if (result.settled.length > 0) persist(result.state);
      else cached = result.state;
      return result.settled;
    },
    ledgerRules() {
      const rows = Object.values(load().ledger ?? {});
      return rows
        .slice()
        .sort((a, b) => (b.refuted ?? 0) - (a.refuted ?? 0) || (b.trials ?? 0) - (a.trials ?? 0))
        .map((row) => row.expr)
        .filter((expr): expr is string => typeof expr === "string" && expr.trim().length > 0);
    },
    saveLedger(ledger) {
      const next: PracticeState = { ...load(), ledger };
      return persist(next);
    },
    doubt(input) {
      const next = addDoubt(load(), { ...input, now: now() });
      if (next === cached) return { ok: false, pending: [], error: "规则或反预测为空" };
      const written = persist(next);
      return { ok: written.ok, pending: next.pending, ...(written.error ? { error: written.error } : {}) };
    },
    pending: () => load().pending,
    observe({ rule, dataset, verdict }) {
      const next = noteObservation(load(), { rule, dataset, verdict, now: now() });
      if (next === cached) return;
      // 观测只是旁路信息：写盘失败时仍保留在内存，下一次成功写入会带走它。
      persist(next);
    },
    divergences: () => divergences(load()),
  };
}
