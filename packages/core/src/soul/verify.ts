/**
 * 器魂的验收（soul/verify）——"做到什么算够"的核对。
 *
 * 为什么需要它：Loopsoar 现有的收束靠 `claims.ts` 的声称核验（"你说保存了，真保存了吗"），
 * 那是**事实核验**。器魂要的是**意图核验**："用户要的那件事，做到了吗。"
 * 两者互补：前者防伪，后者防"做了但没做到点上"。
 *
 * 三条纪律：
 *   1. **没有标准就返回 null**，绝不返回 true —— 不冒充通过。
 *   2. 每条检查都要能指出"依据是哪一句"，便于用户反驳。
 *   3. 只做**粗验收**（产物形态/覆盖/非空），不做语义判断——语义交给借来的 LLM 或用户。
 */
import type { LoopStageId } from "loopsoar-contracts/schemas";

export interface SoulVerifyInput {
  /** decide() 给出的验收标准；null/空 = 没有标准。 */
  acceptance: string | null | undefined;
  /** 执行结果（脚本 loop 收尾时把真实产出/摘要传进来）。 */
  result: string;
  /** 本次实际开了哪几路，用于追加"这一路该有产物"的检查。 */
  stages?: LoopStageId[];
}

export interface SoulVerifyCheck {
  check: string;
  ok: boolean;
  /** 依据：为什么判成这个结果。 */
  evidence: string;
}

export interface SoulVerifyOutcome {
  /** true=做到；false=没做到；null=没有标准，无法判断（既不算通过也不算失败）。 */
  ok: boolean | null;
  checks: SoulVerifyCheck[];
  note: string;
}

/** 产物形态 → 在结果里应当出现的痕迹。 */
const ARTIFACT_TRACES: readonly { match: RegExp; traces: readonly string[]; label: string }[] = [
  { match: /表格/, traces: [".xlsx", ".csv", "表头", "|"], label: "结果里出现表格形态" },
  { match: /文档/, traces: [".docx", ".md", "#"], label: "结果里出现文档形态" },
  { match: /PDF/i, traces: [".pdf"], label: "结果里出现 PDF 路径" },
  { match: /JSON/i, traces: [".json", "{", "["], label: "结果里出现 JSON 形态" },
  { match: /图片/, traces: [".png", ".jpg", ".jpeg", "截图"], label: "结果里出现图片" },
  { match: /可运行/, traces: [".py", ".ts", ".js", ".sh", "运行"], label: "结果里出现可运行文件" },
];

/** 覆盖面约束的痕迹词。 */
const COVERAGE_WORDS: readonly string[] = ["全部", "所有", "每个", "完整", "覆盖"];

/**
 * 对着 acceptance 核 result。逐条给依据，任何一条不过即 ok=false。
 */
export function verify(input: SoulVerifyInput): SoulVerifyOutcome {
  const acceptance = (input.acceptance ?? "").trim();
  const result = (input.result ?? "").trim();

  if (!acceptance) {
    return {
      ok: null,
      checks: [],
      note: "没有验收标准，我无法判断够不够；这不算通过，也不算失败。",
    };
  }

  const checks: SoulVerifyCheck[] = [];

  // ① 结果非空 —— 最基本的
  checks.push({
    check: "结果非空",
    ok: result.length > 0,
    evidence: result.length > 0 ? `结果 ${result.length} 字` : "结果为空",
  });

  if (result.length > 0) {
    // ② 产物形态：acceptance 里提到的每种形态，结果里都要有痕迹
    for (const rule of ARTIFACT_TRACES) {
      if (!rule.match.test(acceptance)) continue;
      const hit = rule.traces.find((t) => result.includes(t));
      checks.push({
        check: rule.label,
        ok: Boolean(hit),
        evidence: hit ? `命中「${hit}」` : `未见 ${rule.traces.join(" / ")}`,
      });
    }

    // ③ 落地路径：做文件类的事，结果里通常要有一个路径
    const mentionsFile = /文件|导出|落成|保存|生成/.test(acceptance);
    if (mentionsFile) {
      const pathHit = /[A-Za-z]:\\|\/[\w.-]+\/|\.\w{2,5}\b/.test(result);
      checks.push({
        check: "有落地文件路径",
        ok: pathHit,
        evidence: pathHit ? "结果里出现路径或扩展名" : "结果里没有可定位的文件",
      });
    }

    // ④ 覆盖约束：acceptance 要求"全部/所有"，结果里要能看出数量或"全部"
    const needsCoverage = COVERAGE_WORDS.some((w) => acceptance.includes(w));
    if (needsCoverage) {
      const numHit = /\d+\s*(条|项|行|个|页)/.test(result);
      const allHit = COVERAGE_WORDS.some((w) => result.includes(w));
      checks.push({
        check: "覆盖全部而不是抽样",
        ok: numHit || allHit,
        evidence: numHit ? "结果里报了条数" : allHit ? "结果里声明覆盖全部" : "结果里看不出覆盖范围",
      });
    }
  }

  const failed = checks.filter((c) => !c.ok);
  const ok = failed.length === 0;
  return {
    ok,
    checks,
    note: ok
      ? `对着 ${checks.length} 条验收标准核过，都满足。`
      : `有 ${failed.length} 条没满足：${failed.map((c) => c.check).join("、")}。`,
  };
}
