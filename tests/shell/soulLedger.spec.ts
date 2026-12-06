/**
 * 成长账落盘 + 网页表格源（页面声称 vs 用户文件）。
 *
 * 守护三件事：
 *   ① 规则账要真的落盘——不落盘，"这条规则上次被打过脸"重启即忘，成长递归名存实亡；
 *   ② 坏文件保留现场（改名 .corrupt-）后空账启动，不阻断验证；
 *   ③ 网页表格转 CSV 时，页面返回的脏数据不能让 join 抛错。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, readdirSync as listDir, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSoulLedgerStore } from "../../packages/shell/src/main/soulLedger.ts";
import { tableToCsv } from "../../packages/shell/src/main/soulToolsRuntime.ts";
import type { PraxisRuleRow } from "../../packages/core/src/soul/praxis.ts";

function store(opts: { now?: number; seed?: string } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "soul-ledger-"));
  if (opts.seed !== undefined) writeFileSync(path.join(dir, "soul-practice.json"), opts.seed);
  return { dir, store: createSoulLedgerStore({ dataDir: dir, now: () => opts.now ?? 1_000 }) };
}

const row = (expr: string, extra: Partial<PraxisRuleRow> = {}): PraxisRuleRow => ({
  expr,
  why: "",
  trials: 1,
  verified: 0,
  refuted: 1,
  partial: 0,
  unavailable: 0,
  confidence: 0.3,
  lastVerdict: "refuted",
  evidence: [],
  counterexamples: [],
  ...extra,
});

describe("createSoulLedgerStore", () => {
  it("规则账落盘并可重读（重启后仍记得这条被打过脸）", () => {
    const { dir, store: s } = store();
    expect(s.saveLedger({ "is(a,1)": row("is(a,1)") }).ok).toBe(true);
    const again = createSoulLedgerStore({ dataDir: dir });
    expect(again.state().ledger["is(a,1)"]?.refuted).toBe(1);
    expect(readFileSync(path.join(dir, "soul-practice.json"), "utf8").endsWith("\n")).toBe(true);
  });

  it("登记/结算反预测：落盘后重读仍在", () => {
    const { dir, store: s } = store();
    expect(s.doubt({ rule: "r", counterRule: "c", expectCounter: true, target: "t" }).ok).toBe(true);
    expect(createSoulLedgerStore({ dataDir: dir }).pending()).toHaveLength(1);

    const settled = s.settle({ target: "t", verdicts: new Map([["c", "verified" as const]]) });
    expect(settled).toHaveLength(1);
    expect(s.pending()).toHaveLength(0);
    expect(createSoulLedgerStore({ dataDir: dir }).state().doubts).toHaveLength(1);
  });

  it("空规则/反预测 → 可读失败，不写盘", () => {
    const { dir, store: s } = store();
    const result = s.doubt({ rule: "  ", counterRule: "c", expectCounter: true, target: "t" });
    expect(result.ok).toBe(false);
    expect(() => readFileSync(path.join(dir, "soul-practice.json"), "utf8")).toThrow();
  });

  it("坏 JSON：空账启动 + 保留现场副本", () => {
    const { dir, store: s } = store({ seed: "{ broken" });
    expect(s.state().ledger).toEqual({});
    expect(s.corrupt().length).toBeGreaterThan(0);
    const backups = listDir(dir).filter((name) => name.startsWith("soul-practice.json.corrupt-"));
    expect(backups).toHaveLength(1);
    expect(readFileSync(path.join(dir, backups[0]!), "utf8")).toBe("{ broken");
  });

  it("部分坏条目：好条目仍生效", () => {
    const seed = JSON.stringify({
      version: 1,
      ledger: { good: row("is(x,1)"), bad: { trials: 1 } },
      pending: [],
      doubts: [],
    });
    const { store: s } = store({ seed });
    expect(s.state().ledger.good?.expr).toBe("is(x,1)");
    expect(s.state().ledger.bad).toBeUndefined();
    expect(s.corrupt()).toHaveLength(1);
  });
});

describe("tableToCsv", () => {
  it("普通表格转 CSV", () => {
    expect(tableToCsv([["城市", "结果"], ["上海", "pass"]])).toBe("城市,结果\n上海,pass");
  });

  it("含逗号/引号/换行的格子要转义（否则解析会错列）", () => {
    expect(tableToCsv([["a", 'b,c'], ['say "hi"', "x\ny"]])).toBe('a,"b,c"\n"say ""hi""","x\ny"');
  });

  it("空行被跳过", () => {
    expect(tableToCsv([["a"], [], ["b"]])).toBe("a\nb");
  });
});
