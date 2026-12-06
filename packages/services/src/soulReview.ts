/**
 * 器魂的核验接线（从 chat.ts 抽出，因为它已经占了 40+ 行而 chat.ts 有体量预算）。
 *
 * 三段核验按「可核对象」分工，顺序即优先级：
 *   ① 交付验收（delegate）：对着 acceptance 核产物形态——有没有表格、路径存不存在。
 *   ② 来源核验（quest）：核的是依据而不是形态——有没有给来源、是不是同一来源、有没有标"未核实"。
 *   ③ 声称核验（任何轮）：声称"已保存"但文件不存在 → 逼它实际核实（原有机制）。
 *
 * 为什么 ①② 先于 ③：③ 只能发现"说了没做"，发现不了"做了但没做到点上"。
 * 三层都为 null 时不接线（`shouldVerify` 返回 false），避免给人"核过了没问题"的错觉。
 */
import {
  verify as verifySoul,
  verifySources as verifySoulSources,
  type SoulDecision,
  type SoulVerifyOutcome,
} from "loopsoar-core/soul";

export type SoulOutcome = SoulVerifyOutcome | ReturnType<typeof verifySoulSources>;

export interface SoulReviewInput {
  /** 这一轮该不该核（三层任一可核就为 true）。 */
  needed: boolean;
  check(info: { round: number; finalText: string; usedAnyTool: boolean }): { ok: boolean; note?: string } | null;
  /** 收束时的最终快照（强制修正轮用完后仍不合规，要让用户看见）。 */
  snapshot(finalText: string): SoulOutcome | null;
}

/**
 * 求索闭环的回写（把"查过什么、结果如何"变成账本动作）。
 *
 * 三种结果对应三种处理：
 *   · ok === true  → answered：关闭缺口（这次真的查到并带上了可核验来源）
 *   · ok === null  → not-found：**也要记**。那是"诚实地说没查到"，正是最该下一轮再查的缺口
 *   · ok === false → rejected：来源不够格，同样算还欠着
 *
 * 中止的轮次整段跳过：用户按了停止，这一轮没查完，不该据此判定她会了什么。
 */
export function reportQuestOutcome(input: {
  terms: readonly string[];
  ok: boolean | null | undefined;
  outcome: string;
  onOutcome?: (input: { terms: string[]; outcome: "answered" | "not-found" | "rejected" }) => void;
  onError?: (message: string) => void;
}): void {
  if (!input.onOutcome) return;
  if (input.terms.length === 0) return;
  if (input.outcome === "aborted") return;
  try {
    input.onOutcome({
      terms: [...input.terms],
      outcome: input.ok === true ? "answered" : input.ok === null ? "not-found" : "rejected",
    });
  } catch (err) {
    input.onError?.(err instanceof Error ? err.message : String(err));
  }
}

/** 用本轮决策拼一个核验器；不需要核时返回 null（调用方据此不接 verifyRound）。 */
export function createSoulReview(input: {
  decision: SoulDecision | null;
  hasPlatform: boolean;
  /** 事实核验（文件存在性）；只在 hasPlatform 时传入。 */
  claimCheck?: (text: string) => Promise<{ ok: boolean; note?: string }>;
  onError?: (note: string) => void;
}): SoulReviewInput | null {
  const decision = input.decision;
  const isDelegate = Boolean(decision?.acceptance && decision.mode === "delegate");
  const isQuest = decision?.mode === "quest";
  if (!isDelegate && !isQuest && !input.hasPlatform) return null;

  const checkAcceptance = (text: string): { ok: boolean; note?: string } | null => {
    if (!isDelegate || !decision?.acceptance) return null;
    try {
      const outcome = verifySoul({ acceptance: decision.acceptance, result: text, stages: decision.stages });
      if (outcome.ok !== false) return null;
      const failed = outcome.checks.filter((c) => !c.ok).map((c) => `${c.check}（${c.evidence}）`);
      return { ok: false, note: `交付未达到验收标准：${failed.slice(0, 3).join("；")}` };
    } catch (err) {
      input.onError?.(`验收核对异常（本轮已跳过）：${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };

  const checkSources = (text: string): { ok: boolean; note?: string } | null => {
    if (!isQuest) return null;
    try {
      const outcome = verifySoulSources({ text, mode: decision?.mode, stages: decision?.stages });
      if (outcome.ok !== false) return null;
      const failed = outcome.checks.filter((c) => !c.ok).map((c) => `${c.check}（${c.evidence}）`);
      return { ok: false, note: `求索结论的来源不够格：${failed.slice(0, 3).join("；")}` };
    } catch (err) {
      input.onError?.(`来源核验异常（本轮已跳过）：${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };

  return {
    needed: true,
    check(info) {
      const acceptance = checkAcceptance(info.finalText);
      if (acceptance) return acceptance;
      const sources = checkSources(info.finalText);
      if (sources) return sources;
      return null;
    },
    snapshot(finalText) {
      // 快照优先给"不通过"的那一层；都通过时给交付验收（它带更细的判定依据）。
      if (isQuest) {
        try {
          const sources = verifySoulSources({ text: finalText, mode: decision?.mode, stages: decision?.stages });
          if (sources.ok === false) return sources;
        } catch {
          // 快照失败不影响收束
        }
      }
      if (isDelegate && decision?.acceptance) {
        try {
          return verifySoul({ acceptance: decision.acceptance, result: finalText, stages: decision.stages });
        } catch {
          return null;
        }
      }
      return null;
    },
  };
}
