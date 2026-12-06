/**
 * 候选挖掘 + 跨数据集分歧。
 *
 * 两条纪律在这组用例里各钉一根桩：
 *   ① 候选来自**数据统计**，不来自她的叙述——所以"相关 ≠ 因果 ≠ 已验证"必须写进输出；
 *   ② 同一条规则在 A 成立、B 不成立是**第三种结论**（不普适），不能算命中也不能算落空。
 */
import { describe, expect, it } from "vitest";
import { describeCandidate, mineCandidates } from "../../packages/core/src/soul/mining.ts";
import {
  divergences,
  emptyPractice,
  noteObservation,
  parsePractice,
  serializePractice,
} from "../../packages/core/src/soul/practice.ts";

const rows = [
  { city: "上海", tier: "gold", result: "pass" },
  { city: "上海", tier: "gold", result: "pass" },
  { city: "北京", tier: "silver", result: "fail" },
  { city: "北京", tier: "silver", result: "fail" },
  { city: "上海", tier: "silver", result: "pass" },
  { city: "北京", tier: "gold", result: "fail" },
];
const opts = { target: "result", trueValues: ["pass"] };

describe("mineCandidates", () => {
  it("找出区分度最高的单列单值（tier=gold 全对、silver 全错）", () => {
    const found = mineCandidates(rows, opts);
    // city=上海 是这批数据里最干净的判据：上海 3 行全通过，北京 3 行全失败。
    const shanghai = found[0]!;
    expect(shanghai.rule).toBe("is(city,上海)");
    expect(shanghai.inRate).toBe(1);
    expect(shanghai.outRate).toBe(0);
    expect(shanghai.lift).toBe(1);
    // tier=gold 只对上 2/3（北京那行 gold 也失败了）——这正是"候选不是结论"的证据。
    const gold = found.find((item) => item.rule === "is(tier,gold)");
    expect(gold!.inCount).toBe(3);
    expect(gold!.inRate).toBe(0.67);
  });

  it("区分度为负也要给（那个值与「不通过」相关）", () => {
    const found = mineCandidates(rows, opts);
    const silver = found.find((item) => item.rule === "is(tier,silver)");
    expect(silver!.lift).toBeLessThan(0);
  });

  it("样本太少的值被当噪声丢掉（minGroup）", () => {
    const sparse = [
      { a: "x", result: "pass" },
      { a: "y", result: "fail" },
      { a: "y", result: "fail" },
      { a: "y", result: "pass" },
    ];
    const found = mineCandidates(sparse, { target: "result", trueValues: ["pass"], minGroup: 2 });
    expect(found.some((item) => item.value === "x")).toBe(false);
  });

  it("取值太多的列（ID 类）整体不参与", () => {
    const ids = Array.from({ length: 20 }, (_, i) => ({ id: `u${i}`, result: i % 2 === 0 ? "pass" : "fail" }));
    const found = mineCandidates(ids, { target: "result", trueValues: ["pass"], maxValuesPerColumn: 5 });
    expect(found.some((item) => item.column === "id")).toBe(false);
  });

  it("结论列无法判定的行不参与统计（不替用户猜）", () => {
    // 多加一行"也许"：它判不出真假，不能进统计（否则会被当成"不通过"拉低通过率）。
    const messy = [...rows, { city: "上海", tier: "gold", result: "也许" }];
    const found = mineCandidates(messy, opts);
    expect(found.find((item) => item.rule === "is(tier,gold)")?.inCount).toBe(3);
    expect(found.find((item) => item.rule === "is(city,上海)")?.inCount).toBe(3);
  });

  it("describeCandidate 写清「相关不是验证」的语境（给模型看）", () => {
    const text = describeCandidate(mineCandidates(rows, opts)[0]!);
    expect(text).toMatch(/通过率/);
    expect(text).toMatch(/个百分点/);
  });

  it("空数据 → 空候选，不抛错", () => {
    expect(mineCandidates([], opts)).toEqual([]);
  });
});

describe("跨数据集观测与分歧", () => {
  const now = 1;

  it("同数据集重复写只留最新（不自己造分歧）", () => {
    let state = noteObservation(emptyPractice(), { rule: "is(a,1)", dataset: "A", verdict: "verified", now });
    state = noteObservation(state, { rule: "is(a,1)", dataset: "A", verdict: "refuted", now: now + 1 });
    expect(state.observations).toHaveLength(1);
    expect(divergences(state)).toEqual([]);
  });

  it("两个数据集结论相反 → 记为分歧（不普适）", () => {
    let state = noteObservation(emptyPractice(), { rule: "is(a,1)", dataset: "A", verdict: "verified", now });
    state = noteObservation(state, { rule: "is(a,1)", dataset: "B", verdict: "refuted", now: now + 1 });
    expect(divergences(state)).toEqual([{ rule: "is(a,1)", verifiedOn: ["A"], refutedOn: ["B"] }]);
  });

  it("partial / unavailable 不进观测（说不清的不算证据）", () => {
    const state = noteObservation(emptyPractice(), { rule: "r", dataset: "A", verdict: "partial", now });
    expect(state.observations).toEqual([]);
  });

  it("观测随账本落盘往返（重启后仍能认出分歧）", () => {
    let state = noteObservation(emptyPractice(), { rule: "is(a,1)", dataset: "A", verdict: "verified", now });
    state = noteObservation(state, { rule: "is(a,1)", dataset: "B", verdict: "refuted", now });
    const parsed = parsePractice(serializePractice(state)).state;
    expect(divergences(parsed)).toHaveLength(1);
  });
});
