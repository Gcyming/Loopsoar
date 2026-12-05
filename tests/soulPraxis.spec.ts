/**
 * 器魂·实践层的测试：解释器当第三者。
 *
 * 每一组断言对应一个**已经被实测踩过的失败方式**，不是照着实现抄一遍：
 *   · 自证卡（她用自己的事实出题）→ 循环论证，整套机制退化成自欺
 *   · 只在训练卡过就说「对」→ 用自己挑的例子证明自己
 *   · 条件缺失当成假 → 把「我不知道」说成「不是」，那是编造
 *   · 按本轮证据条数排序 → 一条错规则凑够卡就能排到前面
 *   · refuted 只记日志不降权 → 我知道错了但我不改
 */
import { describe, expect, it } from "vitest";
import {
  GAIN_VERIFIED,
  PENALTY_REFUTED,
  RULE_START,
  cardGate,
  evalChx,
  parseChx,
  praxisDirective,
  praxisSelfCheck,
  praxisVerdictText,
  runPraxis,
  type PraxisCard,
} from "loopsoar-core/soul";

const card = (over: Partial<PraxisCard> = {}): PraxisCard => ({
  id: "a",
  subject: "eagle",
  features: { "is(eagle,bird)": true },
  expected: true,
  source: "external_observation",
  ...over,
});

/** 三张卡：鹰与麻雀会飞（训练），企鹅不会飞（留出）。 */
const BIRDS: PraxisCard[] = [
  card({ id: "eagle", subject: "eagle", features: { "is(eagle,bird)": true, "lives(eagle,antarctic)": false } }),
  card({ id: "sparrow", subject: "sparrow", features: { "is(sparrow,bird)": true, "lives(sparrow,antarctic)": false } }),
  card({
    id: "penguin",
    subject: "penguin",
    features: { "is(penguin,bird)": true, "lives(penguin,antarctic)": true },
    expected: false,
    holdout: true,
  }),
];

describe("CHX 受限语言", () => {
  it("解析五谓词与三个组合子", () => {
    expect(() => parseChx("and(is(subject,bird), not(lives(subject,antarctic)))")).not.toThrow();
    expect(() => parseChx("if(can(subject,fly), has(subject,wings), happens(subject,fall))")).not.toThrow();
  });

  it("拒绝任意代码执行（这是安全边界，不是风格问题）", () => {
    for (const bad of [
      "__import__('os').system('id')",
      "open('x')",
      "eval('1')",
      "is(subject,bird); print(1)",
      "is(subject,bird,extra)",
      "is(subject.__class__,bird)",
      "unknown_predicate(subject,x)",
    ]) {
      expect(() => parseChx(bad), bad).toThrow();
    }
  });

  it("三值逻辑：条件缺失传 unknown，不当成假", () => {
    const node = parseChx("is(subject,bird)");
    expect(evalChx(node, { "is(eagle,bird)": true }, "eagle")).toBe(true);
    expect(evalChx(node, {}, "eagle")).toBe(null);
    // false 与 unknown 在 and 下的区别就是「反例」与「覆盖不到」的区别
    expect(evalChx(parseChx("and(is(subject,bird), is(subject,fish))"), { "is(eagle,bird)": true }, "eagle")).toBe(null);
    expect(evalChx(parseChx("and(is(subject,bird), is(subject,fish))"), { "is(eagle,bird)": true, "is(eagle,fish)": false }, "eagle")).toBe(false);
  });

  it("键规范化：can(eagle, fly) 与 can(eagle,fly) 是同一个键", () => {
    const node = parseChx("can(subject, fly)");
    expect(evalChx(node, { "can(eagle,fly)": true }, "eagle")).toBe(true);
  });
});

describe("卡源守门：自证不算验证", () => {
  it("外生观测的卡收下，rank 高", () => {
    const g = cardGate(card({ source: "external_observation" }));
    expect(g.ok).toBe(true);
    expect(g.rank).toBeGreaterThanOrEqual(3);
  });

  it("声明来自她自己的卡一律拒收", () => {
    for (const src of ["her_facts", "her_own_beliefs", "初芽自己的信念", "self", "herself"]) {
      expect(cardGate(card({ source: src })).ok, src).toBe(false);
    }
  });

  it("没有布尔 expected 的卡不能当裁判", () => {
    expect(cardGate({ ...card(), expected: undefined as unknown as boolean }).ok).toBe(false);
    expect(cardGate({ ...card(), expected: "true" as unknown as boolean }).ok).toBe(false);
  });

  it("没有 features 的卡不能求值", () => {
    expect(cardGate(card({ features: {} })).ok).toBe(false);
  });

  it("全是自证卡时：一条结论都不产生，但拒收留痕", () => {
    const out = runPraxis({
      cards: [card({ id: "her", source: "her_own" })],
      hypotheses: [{ expr: "is(subject,bird)" }],
    });
    expect(out.results).toHaveLength(1);
    expect(out.results[0]!.verdict).toBe("unavailable");
    expect(out.rejected).toHaveLength(1);
    expect(out.rejected[0]!.why).toContain("自证");
  });
});

describe("判定档位", () => {
  it("有反例就判 refuted，不看作对了几张", () => {
    const out = runPraxis({ cards: BIRDS, hypotheses: [{ expr: "is(subject,bird)" }] });
    const r = out.results[0]!;
    expect(r.verdict).toBe("refuted");
    expect(r.counterexamples).toEqual(["penguin"]);
    expect(r.verified).toBe(2);
  });

  it("只在训练卡全过、没有留出 → partial，不许说对", () => {
    const out = runPraxis({
      cards: BIRDS.filter((c) => !c.holdout),
      hypotheses: [{ expr: "is(subject,bird)" }],
    });
    expect(out.results[0]!.verdict).toBe("partial");
    expect(out.results[0]!.semanticVerified).toBe(false);
  });

  it("训练 + 留出都过 → verified", () => {
    const out = runPraxis({ cards: BIRDS, hypotheses: [{ expr: "not(lives(subject,antarctic))" }] });
    expect(out.results[0]!.verdict).toBe("verified");
    expect(out.results[0]!.holdoutVerified).toBe(1);
  });

  it("有覆盖不到的情况 → partial，不能说对", () => {
    const out = runPraxis({
      cards: [...BIRDS, card({ id: "sparse", subject: "penguin", features: { "is(penguin,bird)": true } })],
      hypotheses: [{ expr: "not(lives(subject,antarctic))" }],
    });
    expect(out.results[0]!.verdict).toBe("partial");
  });

  it("语法对但世界不对：syntaxOk 与 semanticVerified 分开存", () => {
    const out = runPraxis({ cards: BIRDS, hypotheses: [{ expr: "is(subject,bird)" }] });
    expect(out.results[0]!.syntaxOk).toBe(true);
    expect(out.results[0]!.semanticVerified).toBe(false);
  });

  it("语法错只说语法错，不冒充「世界不对」", () => {
    const out = runPraxis({ cards: BIRDS, hypotheses: [{ expr: "is(subject)" }] });
    expect(out.results[0]!.syntaxOk).toBe(false);
    expect(out.results[0]!.verdict).toBe("unavailable");
    expect(out.results[0]!.note).toContain("2 个参数");
  });
});

describe("规则账：判定的代价要落地", () => {
  it("refuted 压低置信度、verified 抬高", () => {
    const out = runPraxis({
      cards: BIRDS,
      hypotheses: [{ expr: "is(subject,bird)", why: "鸟都会飞" }, { expr: "not(lives(subject,antarctic))" }],
    });
    const badRow = out.ledger["is(subject,bird)"]!;
    const goodRow = out.ledger["not(lives(subject,antarctic))"]!;
    expect(badRow.confidence).toBeLessThan(RULE_START);
    expect(goodRow.confidence).toBeGreaterThan(RULE_START);
    expect(badRow.counterexamples).toContain("penguin");
    expect(badRow.why).toBe("鸟都会飞");
  });

  it("反例罚得比正例奖得重（归纳法本身的偏向）", () => {
    expect(PENALTY_REFUTED).toBeGreaterThan(GAIN_VERIFIED);
  });

  it("同一份账再跑一轮：试次累加、置信度继续被压", () => {
    const first = runPraxis({ cards: BIRDS, hypotheses: [{ expr: "is(subject,bird)" }] });
    const after = first.ledger["is(subject,bird)"]!.confidence;
    const second = runPraxis({
      cards: BIRDS,
      hypotheses: [{ expr: "is(subject,bird)" }],
      ledger: first.ledger,
    });
    const row = second.ledger["is(subject,bird)"]!;
    expect(row.trials).toBe(2);
    expect(row.refuted).toBe(2);
    expect(row.confidence).toBeLessThan(after);
  });

  it("以前被打过脸的规则，这次 verified 也要说出来", () => {
    const first = runPraxis({ cards: BIRDS, hypotheses: [{ expr: "is(subject,bird)" }] });
    expect(first.ledger["is(subject,bird)"]!.refuted).toBe(1);
    // 换一批卡（全过、且带留出样本）→ 这次 verified，但仍要交代它挨过打
    const fixed = runPraxis({
      cards: [
        card({ id: "eagle2", subject: "eagle2", features: { "is(eagle2,bird)": true } }),
        card({ id: "crow", subject: "crow", features: { "is(crow,bird)": true }, holdout: true }),
      ],
      hypotheses: [{ expr: "is(subject,bird)" }],
      ledger: first.ledger,
    });
    const r = fixed.results[0]!;
    expect(r.verdict).toBe("verified");
    expect(r.refutedBefore).toBe(true);
    expect(praxisVerdictText(r)).toContain("打过脸");
  });

  it("排序按历史置信度，不按本轮证据条数", () => {
    // 先让 A 背负一次反例，B 只跑干净的训练卡
    const seed = runPraxis({ cards: BIRDS, hypotheses: [{ expr: "is(subject,bird)" }] });
    const out = runPraxis({
      cards: BIRDS,
      hypotheses: [{ expr: "is(subject,bird)" }, { expr: "not(lives(subject,antarctic))" }],
      ledger: seed.ledger,
    });
    // 被打过的那条即使本轮也凑到 2 张证据，仍排在后面
    expect(out.results[0]!.expr).toBe("not(lives(subject,antarctic))");
    expect(out.results[0]!.prior).toBeGreaterThan(out.results[1]!.prior);
  });
});

describe("说出口：口径不能含糊", () => {
  it("verified 说的是「在这几张卡上」，不说「现实恒真」", () => {
    const out = runPraxis({ cards: BIRDS, hypotheses: [{ expr: "not(lives(subject,antarctic))" }] });
    const t = praxisVerdictText(out.results[0]!, "企鹅会飞吗");
    expect(t).toContain("企鹅会飞吗：");
    expect(t).toContain("张卡");
    expect(t).toContain("留出样本");
    expect(t).toContain("现实");
  });

  it("partial 明确说「我不说对」", () => {
    const out = runPraxis({
      cards: BIRDS.filter((c) => !c.holdout),
      hypotheses: [{ expr: "is(subject,bird)" }],
    });
    expect(praxisVerdictText(out.results[0])).toContain("不说对");
  });

  it("refuted 摆出反例卡号", () => {
    const out = runPraxis({ cards: BIRDS, hypotheses: [{ expr: "is(subject,bird)" }] });
    const t = praxisVerdictText(out.results[0]);
    expect(t).toContain("penguin");
    expect(t).toContain("不能说对");
  });

  it("unavailable 老实说不知道", () => {
    const out = runPraxis({ cards: BIRDS, hypotheses: [{ expr: "can(subject,swim)" }] });
    expect(praxisVerdictText(out.results[0])).toContain("不知道");
  });
});

describe("注入 volatile 的指令", () => {
  it("摆出这一轮的判定、要求带口径、点出被打掉的规则", () => {
    const out = runPraxis({
      cards: BIRDS,
      hypotheses: [{ expr: "is(subject,bird)" }, { expr: "not(lives(subject,antarctic))" }],
    });
    const d = praxisDirective(out);
    expect(d).toContain("【实践】");
    expect(d).toContain("在这些卡上成立");
    expect(d).toContain("被反例打掉");
  });

  it("有卡被拒收时明说（不静默）", () => {
    const out = runPraxis({
      cards: [...BIRDS, card({ id: "her", source: "her_facts" })],
      hypotheses: [{ expr: "not(lives(subject,antarctic))" }],
    });
    expect(praxisDirective(out)).toContain("自证不算验证");
  });

  it("一张卡都没有时不注入（不无中生有）", () => {
    expect(praxisDirective(runPraxis({ cards: [], hypotheses: [{ expr: "is(subject,bird)" }] }))).toBe("");
  });
});

describe("自检本身", () => {
  it("praxisSelfCheck 全过", () => {
    const res = praxisSelfCheck();
    const failed = res.rows.filter((r) => !r.ok).map((r) => r.name);
    expect(failed).toEqual([]);
    expect(res.ok).toBe(true);
  });
});
