/**
 * 器魂·排序的三个量：`reach` / `accuracy` / `strength`。
 *
 * 这组断言对应三个**已经被实测踩过**的失败方式：
 *
 *   ① 一条**条条都错**的规则覆盖率也是 1.0，排第一
 *      （`is(subject,cellular_organisms)` 在 19 张卡上判了 19 张、只对 11 张）
 *   ② 「读不到这条特征」（unavailable）与「读到了、而且相反」（refuted）
 *      进了同一个分母——前者是**这条规则不管它**，后者是**管它、而且错了**
 *   ③ 门槛是拍的 30%，不随这批卡的规模变
 */
import { describe, expect, it } from "vitest";
import {
  MAX_CARDS,
  MIN_JUDGED_ABS,
  MIN_REACH,
  RULE_START,
  runPraxis,
  type PraxisCard,
} from "loopsoar-core/soul";

/**
 * 造一张卡。
 *
 * `mark` 是给这张卡一个**自己的**特征键（如 `is(s0,self)`）——
 * 不能空着 features，`cardGate` 会拒收"没有特征的卡"（那确实无从求值）。
 * 但它和被测规则读的键不同，所以规则在这些卡上仍然是 unavailable。
 */
const card = (
  id: string,
  expected: boolean,
  mark?: string,
  layer = "t",
  over: Partial<PraxisCard> = {},
): PraxisCard => ({
  id,
  subject: id,
  features: mark ? { [`is(${id},${mark})`]: true } : { [`is(${id},self)`]: true },
  expected,
  source: "external_observation",
  layer,
  ...over,
});

/** n 张 expected=true、m 张 false，并且**全部**带 `is(x,tag)`。 */
function flaggedBatch(n: number, m: number, tag: string, layer = "t"): PraxisCard[] {
  const out: PraxisCard[] = [];
  for (let i = 0; i < n; i += 1) out.push(card(`t${i}`, true, tag, layer));
  for (let i = 0; i < m; i += 1) out.push(card(`f${i}`, false, tag, layer));
  return out;
}

describe("reach / accuracy / strength：三个量各答一个问题", () => {
  it("一条条条都错的规则：reach 很高，但 strength 很低", () => {
    // 10 张卡全部带这个特征、而且全部与 expected 相反 → refuted 10
    const cards = Array.from({ length: 10 }, (_, i) => card(`s${i}`, false, "bad"));
    const { results } = runPraxis({ cards, hypotheses: [{ expr: "is(subject,bad)", layer: "t" }] });
    const r = results[0]!;
    expect(r.refuted).toBe(10);
    expect(r.reach).toBe(1); // 它确实对每张卡都说了话
    expect(r.accuracy).toBe(0); // 但一句都没说对
    expect(r.strength).toBeLessThan(0.1); // 平滑后也压得很低
  });

  it("**旧 bug 的回归**：全错的规则不能靠 coverage 排到前面", () => {
    // bad：覆盖 10/10，全错；good：覆盖 6/10，全对
    const cards = [
      ...Array.from({ length: 10 }, (_, i) => card(`b${i}`, false, "bad")),
      ...Array.from({ length: 6 }, (_, i) => card(`g${i}`, true, "good")),
      ...Array.from({ length: 4 }, (_, i) => card(`x${i}`, false)),
    ];
    const { results } = runPraxis({
      cards,
      hypotheses: [
        { expr: "is(subject,bad)", layer: "t" },
        { expr: "is(subject,good)", layer: "t" },
      ],
    });
    expect(results[0]!.expr).toBe("is(subject,good)");
    expect(results[0]!.strength).toBeGreaterThan(results[1]!.strength);
  });

  it("unavailable 不进「对/错」的分子分母", () => {
    // good 只在 4 张卡上有特征；另外 6 张能求值但读不到这个键 → unavailable
    const cards = [
      ...Array.from({ length: 4 }, (_, i) => card(`g${i}`, true, "good")),
      ...Array.from({ length: 6 }, (_, i) => card(`n${i}`, false, "other")),
    ];
    const { results } = runPraxis({ cards, hypotheses: [{ expr: "is(subject,good)", layer: "t" }] });
    const r = results[0]!;
    expect(r.verified).toBe(4);
    expect(r.refuted).toBe(0);
    expect(r.unavailableCount).toBe(6);
    // 说过的 4 张全对 → accuracy 1.0；读不到的 6 张不参与
    expect(r.accuracy).toBe(1);
    // reach 只反映"覆盖了全部 10 张里的 4 张"
    expect(r.reach).toBeCloseTo(0.4, 6);
  });

  it("strength 随样本量收紧：2 张全对 < 20 张全对", () => {
    const small = runPraxis({
      cards: Array.from({ length: 2 }, (_, i) => card(`s${i}`, true, "t")),
      hypotheses: [{ expr: "is(subject,t)", layer: "t" }],
    }).results[0]!;
    const big = runPraxis({
      cards: Array.from({ length: 20 }, (_, i) => card(`b${i}`, true, "t")),
      hypotheses: [{ expr: "is(subject,t)", layer: "t" }],
    }).results[0]!;
    expect(small.strength).toBeLessThan(big.strength);
    expect(big.strength).toBeGreaterThan(0.9);
  });
});

describe("门槛随规模缩放（不再拍 30%）", () => {
  it("10 张卡：minJudged = max(2, ceil(1)) = 2", () => {
    const { results } = runPraxis({
      cards: flaggedBatch(5, 5, "t"),
      hypotheses: [{ expr: "is(subject,t)", layer: "t" }],
    });
    expect(results[0]!.minJudged).toBe(MIN_JUDGED_ABS);
  });

  it("50 张卡：minJudged = ceil(0.1×50) = 5", () => {
    const { results } = runPraxis({
      cards: flaggedBatch(25, 25, "t"),
      hypotheses: [{ expr: "is(subject,t)", layer: "t" }],
    });
    expect(results[0]!.minJudged).toBe(Math.ceil(MIN_REACH * 50));
  });

  it(`批次不会超过 MAX_CARDS（${MAX_CARDS}）——门槛按**实际参与**的张数算`, () => {
    const { results } = runPraxis({
      cards: flaggedBatch(40, 40, "t"), // 80 张，会被截到 MAX_CARDS
      hypotheses: [{ expr: "is(subject,t)", layer: "t" }],
    });
    expect(results[0]!.minJudged).toBe(Math.ceil(MIN_REACH * MAX_CARDS));
  });

  it("只覆盖 2 张的规则在 50 张的批次里不算「有话说」", () => {
    const cards = [
      ...Array.from({ length: 2 }, (_, i) => card(`s${i}`, true, "narrow")),
      ...Array.from({ length: 48 }, (_, i) => card(`o${i}`, i % 2 === 0, "other")),
    ];
    const { results } = runPraxis({ cards, hypotheses: [{ expr: "is(subject,narrow)", layer: "t" }] });
    expect(results[0]!.applicable).toBe(false);
  });
});

describe("规则绑层：分母只算这一层", () => {
  it("混载两层时，生物规则不会因为分母含数学卡而被判「没话说」", () => {
    const bio = flaggedBatch(5, 5, "aves", "biology");
    const math = Array.from({ length: 40 }, (_, i) => card(`m${i}`, i % 2 === 0, "increasing", "math"));
    const { results } = runPraxis({
      cards: [...bio, ...math],
      hypotheses: [{ expr: "is(subject,aves)", layer: "biology" }],
    });
    const r = results[0]!;
    // 分母是 10 张生物卡，不是 50
    expect(r.minJudged).toBe(MIN_JUDGED_ABS);
    expect(r.applicable).toBe(true);
    expect(r.verified + r.refuted).toBe(10);
  });

  it("规则声明的层里没有卡 → 这条规则直接跳过（不是判它错）", () => {
    const { results } = runPraxis({
      cards: flaggedBatch(5, 5, "aves", "biology"),
      hypotheses: [{ expr: "is(subject,aves)", layer: "math" }],
    });
    expect(results).toHaveLength(0);
  });
});

describe("排序总原则", () => {
  it("置信度不再是唯一主键：本轮表现更好的规则能排到前面", () => {
    // 给 bad 一个很高的历史置信度，但它这一轮全错
    const cards = [
      ...Array.from({ length: 8 }, (_, i) => card(`b${i}`, false, "bad")),
      ...Array.from({ length: 8 }, (_, i) => card(`g${i}`, true, "good")),
    ];
    const { results } = runPraxis({
      cards,
      hypotheses: [
        { expr: "is(subject,bad)", layer: "t" },
        { expr: "is(subject,good)", layer: "t" },
      ],
      ledger: {
        "is(subject,bad)": {
          expr: "is(subject,bad)",
          why: "",
          trials: 9,
          verified: 9,
          refuted: 0,
          partial: 0,
          unavailable: 0,
          confidence: 0.9,
          lastVerdict: "verified",
          evidence: [],
          counterexamples: [],
        },
      },
    });
    expect(results[0]!.expr).toBe("is(subject,good)");
    expect(results[1]!.prior).toBeGreaterThan(RULE_START);
  });
});
