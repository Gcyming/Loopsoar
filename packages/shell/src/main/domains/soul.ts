/**
 * soul 域：器魂的成长账（只读）。
 *
 * 为什么需要 IPC：成长账落盘在 `<dataDir>/soul-practice.json`，
 * 但用户只能通过"问她"才知道里面有什么——那等于把"她学到了什么"变成了黑箱。
 * 这个通道让设置页能把规则历史、待验证反预测、跨数据集分歧摊开。
 *
 * 约束：只读、只回纯数据；不提供"改账"入口——账本只能由验证过程写入，
 * 手工编辑会让"她学到的东西"失去可追溯性。
 */
import { handleTrusted, type TrustedIpcDeps } from "../trustedIpc.js";
import type { SoulLedgerStore } from "../soulLedger.js";
import { insightOf, type Divergence, type PendingDoubt, type SettledDoubt } from "loopsoar-core/soul";

export interface SoulDomainDeps extends TrustedIpcDeps {
  soulLedger?: SoulLedgerStore;
}

export interface SoulRuleView {
  expr: string;
  trials: number;
  verified: number;
  refuted: number;
  confidence: number;
  lastVerdict: string;
}

export interface SoulStateView {
  ok: boolean;
  /** 灵性分（反预测命中率）；样本不足为 null（不是 0）。 */
  insight: number | null;
  /** 反预测总次数（insight 的分母）。 */
  doubtCount: number;
  rules: SoulRuleView[];
  pending: PendingDoubt[];
  divergences: Divergence[];
  /** 最近结算的反预测（新→旧）。 */
  recentDoubts: SettledDoubt[];
  /** 落盘文件里的坏条目（UI 应提示"成长账有损坏"）。 */
  corrupt: Array<{ index: number; reason: string }>;
  reason?: string;
}

export function registerSoulDomain(deps: SoulDomainDeps): void {
  handleTrusted(deps, "soul:state", (payload) => {
    const { limit = 50 } = (payload ?? {}) as { limit?: number };
    if (!deps.soulLedger) {
      return { ok: false as const, insight: null, doubtCount: 0, rules: [], pending: [], divergences: [], recentDoubts: [], corrupt: [], reason: "成长账未装配" } satisfies SoulStateView;
    }
    const state = deps.soulLedger.state();
    // 规则账按"验过的次数"排序：没验过的规则排在后面（它们还没产生任何信息）。
    const rules = Object.values(state.ledger)
      .sort((a, b) => (b.trials ?? 0) - (a.trials ?? 0))
      .slice(0, Math.max(1, Math.floor(limit)))
      .map((row) => ({
        expr: row.expr,
        trials: row.trials ?? 0,
        verified: row.verified ?? 0,
        refuted: row.refuted ?? 0,
        confidence: row.confidence ?? 0,
        lastVerdict: row.lastVerdict ?? "",
      }));
    // insight 走 core 的算法（样本 < 2 返回 null，不是 0）：不在页面里另算一份，
    // 否则「样本不足」会被显示成「命中率 0%」，看起来像她每次都猜错。
    return {
      ok: true as const,
      insight: insightOf(state),
      doubtCount: state.doubts.length,
      rules,
      pending: state.pending,
      divergences: deps.soulLedger.divergences(),
      recentDoubts: state.doubts.slice(-10).reverse(),
      corrupt: deps.soulLedger.corrupt(),
    } satisfies SoulStateView;
  });
}
