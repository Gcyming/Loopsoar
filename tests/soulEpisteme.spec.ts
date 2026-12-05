/**
 * 器魂·认识论层的测试：她凭什么信一份数据，又凭什么**不信**。
 *
 * 这组断言全部对应**已经被实测踩过的失败方式**，不是照着实现抄：
 *   · 一次矛盾就质疑数据 → 碰见反例就改数据，那她永远学不会
 *   · 她是少数却怪卡 → 反过来赖账，护着自己的错规则
 *   · 说不出反预测也能质疑 → 那是替自己找台阶
 *   · 在旧卡上结算 → 同一批卡再跑一遍当然赢，那是自证
 *   · 落空不记账 → 质疑变成免费的抱怨，判断力长不出来
 *   · 让她自己撤卡 → 等于允许她删证据
 */
import { describe, expect, it } from "vitest";
import {
  DOUBT_MIN,
  DOUBT_STEP,
  HARD_CORE,
  INSIGHT_START,
  REL_MIN,
  REL_MAX,
  canDoubt,
  cardWeight,
  conjecture,
  doubt,
  doubtThreshold,
  emptyLedger,
  epistemeReport,
  epistemeSelfCheck,
  insight,
  locateDisagreement,
  markLagging,
  noteTrial,
  reliability,
  retractCard,
  sayDoubt,
  settlePredictions,
  usable,
  type EpistemeLedger,
  type PraxisCard,
} from "loopsoar-core/soul";
import type { PraxisRuleResult } from "loopsoar-core/soul";

const card = (over: Partial<PraxisCard> = {}): PraxisCard => ({
  id: "a",
  subject: "eagle",
  features: { "is(eagle,bird)": true, "lives(eagle,antarctic)": false },
  expected: true,
  source: "user_asserted",
  ...over,
});

/** 造一条判定结果。默认「被反例打掉」（她多数通过、只有一张反着）。 */
const res = (
  evidence: string[],
  counterexamples: string[],
  expr = "is(subject,bird)",
  verdict: PraxisRuleResult["verdict"] = "refuted",
) => ({ expr, evidence, counterexamples, verdict }) as unknown as PraxisRuleResult;

/** 门 2 攒够次数。 */
function fill(led: EpistemeLedger, source = "user_asserted", n = DOUBT_MIN) {
  for (let i = 0; i < n; i += 1) noteTrial(led, source, "minority");
}

describe("硬核与起手值", () => {
  it("硬核四条在场（改了不是她）", () => {
    expect(Object.keys(HARD_CORE)).toHaveLength(4);
    expect(Object.keys(HARD_CORE).join()).toContain("三值");
  });

  it("用户给的观测起点高，但不是满分 —— 否则它与神谕没区别", () => {
    const led = emptyLedger();
    expect(reliability(led, "user_asserted")).toBeGreaterThanOrEqual(0.7);
    expect(reliability(led, "user_asserted")).toBeLessThan(1);
  });

  it("没声明来源的算弱", () => {
    expect(reliability(emptyLedger(), "")).toBeLessThan(0.5);
  });
});

describe("门 1：分歧定位（不是比声音大，是看谁是少数）", () => {
  const cards = [card({ id: "a" }), card({ id: "b" }), card({ id: "c" })];

  it("她多数通过、少数反对 → 少数那几张卡可疑", () => {
    const d = locateDisagreement([res(["a", "b"], ["c"])], "user_asserted", cards);
    expect(d.verdict).toBe("minority");
    expect(d.against).toEqual(["c"]);
  });

  it("她是少数 → **规则**可疑，不许反过来赖卡", () => {
    const d = locateDisagreement([res(["a"], ["b", "c"])], "user_asserted", cards);
    expect(d.verdict).toBe("majority");
  });

  it("没有矛盾时不定位（别造出一个可疑对象）", () => {
    const d = locateDisagreement([res(["a", "b", "c"], [])], "user_asserted", cards);
    expect(d.against).toEqual([]);
  });
});

describe("门 2：累积（一次矛盾不算数据错）", () => {
  it("默认门槛 3 次", () => {
    expect(doubtThreshold(emptyLedger())).toBe(DOUBT_MIN);
  });

  it("第一次矛盾不许质疑 —— 这是最关键的一条", () => {
    const led = emptyLedger();
    noteTrial(led, "user_asserted", "minority");
    const g = canDoubt(led, "user_asserted", { expr: "is(subject,bird)", expect: true });
    expect(g.ok).toBe(false);
    expect(g.gate).toBe("gate2");
    expect(g.why).toContain("不是数据错了");
  });

  it("灵性分高的门槛低、老猜错的门槛高", () => {
    const good = emptyLedger();
    good.insight = 1;
    const bad = emptyLedger();
    bad.insight = 0;
    expect(doubtThreshold(good)).toBeLessThan(doubtThreshold(bad));
  });
});

describe("门 3：反预测（没有它，质疑就是替自己找台阶）", () => {
  it("够格但说不出反预测 → 仍然不许", () => {
    const led = emptyLedger();
    fill(led);
    const g = canDoubt(led, "user_asserted", null);
    expect(g.ok).toBe(false);
    expect(g.gate).toBe("gate3");
    expect(g.why).toContain("找台阶");
  });

  it("反预测不是合法规则 → 不许", () => {
    const led = emptyLedger();
    fill(led);
    expect(canDoubt(led, "user_asserted", { expr: "rm -rf /", expect: true }).gate).toBe("gate3");
    expect(canDoubt(led, "user_asserted", { expr: "__import__('os')", expect: true }).gate).toBe("gate3");
  });

  it("三道门全过才允许", () => {
    const led = emptyLedger();
    fill(led);
    expect(canDoubt(led, "user_asserted", { expr: "is(subject,bird)", expect: true }).ok).toBe(true);
  });
});

describe("反预测的构造：押注必须押在别人给的证据上", () => {
  const others = [
    card({ id: "e1", subject: "eagle", features: { "is(eagle,bird)": true, "lives(eagle,antarctic)": false } }),
    card({ id: "e2", subject: "sparrow", features: { "is(sparrow,bird)": true, "lives(sparrow,antarctic)": false } }),
    card({ id: "e3", subject: "crow", features: { "is(crow,bird)": true, "lives(crow,antarctic)": false } }),
  ];

  it("观测打架 → 路线 A，押多数那个值", () => {
    const w = card({ id: "w", subject: "penguin", features: { "is(penguin,bird)": true, "lives(penguin,antarctic)": true } });
    const cp = conjecture(w, [...others, w], "is(subject,bird)");
    expect(cp?.route).toBe("A");
    expect(cp?.expr).toBe("lives(subject,antarctic)");
    expect(cp?.expect).toBe(false);
  });

  it("观测一致、只有结论反着 → 路线 B（押规律在新卡上成立）", () => {
    // 实际数据里这条更常见：宿主抄错、用户看错，错的往往是结论而不是观测
    const c = card({ id: "c", subject: "robin", features: { "is(robin,bird)": true, "lives(robin,antarctic)": false }, expected: false });
    const cp = conjecture(c, [...others, c], "is(subject,bird)");
    expect(cp?.route).toBe("B");
    expect(cp?.expr).toBe("is(subject,bird)");
    expect(cp?.expect).toBe(true);
  });

  it("造不出来就不编（同来源没别的卡 / 没有规则可押）", () => {
    const w = card({ id: "w" });
    expect(conjecture(w, [w])).toBeNull();
    const c = card({ id: "c", subject: "robin", features: { "is(robin,bird)": true, "lives(robin,antarctic)": false }, expected: false });
    expect(conjecture(c, [...others, c])).toBeNull(); // 没给 rule，且观测一致
  });
});

describe("质疑生效与代价", () => {
  function ready(): EpistemeLedger {
    const led = emptyLedger();
    fill(led);
    return led;
  }

  it("生效时降权，且那张卡单独再降一半", () => {
    const led = ready();
    const before = reliability(led, "user_asserted");
    const r = doubt(led, "user_asserted", "c", {
      reason: "就它反着",
      counterPrediction: { expr: "is(subject,bird)", expect: true, route: "B" },
      seenCards: ["a", "b", "c"],
      turn: 1,
    });
    expect(r.ok).toBe(true);
    expect(reliability(led, "user_asserted")).toBeLessThan(before);
    expect(r.reliability).toBeUndefined();
    expect(cardWeight(led, card({ id: "c" }))).toBeLessThan(cardWeight(led, card({ id: "a" })));
  });

  it("**pending 阶段就降**：说'我怀疑它'必须在权重上有反应", () => {
    const led = ready();
    doubt(led, "user_asserted", "c", {
      counterPrediction: { expr: "is(subject,bird)", expect: true, route: "B" },
      seenCards: ["a", "b", "c"],
    });
    const w = cardWeight(led, card({ id: "c" }));
    expect(w).toBeLessThan(reliability(led, "user_asserted"));
  });

  it("没生效时只记 deferred，不动权重（不是每轮都能赖数据）", () => {
    const led = emptyLedger();
    const before = reliability(led, "user_asserted");
    const r = doubt(led, "user_asserted", "c", { counterPrediction: { expr: "is(subject,bird)", expect: true } });
    expect(r.ok).toBe(false);
    expect(led.deferred).toBe(1);
    expect(reliability(led, "user_asserted")).toBe(before);
  });

  it("降权有下限（不许无限往下踩）", () => {
    const led = ready();
    led.sources["user_asserted"]!.reliability = REL_MIN + 0.01;
    doubt(led, "user_asserted", "x", {
      counterPrediction: { expr: "is(subject,bird)", expect: true, route: "B" },
      seenCards: [],
    });
    expect(reliability(led, "user_asserted")).toBeGreaterThanOrEqual(REL_MIN);
  });
});

describe("结算：质疑也要付代价", () => {
  function pendingLedger(): EpistemeLedger {
    const led = emptyLedger();
    fill(led);
    doubt(led, "user_asserted", "c", {
      reason: "就它反着",
      counterPrediction: { expr: "is(subject,bird)", expect: true, route: "B" },
      seenCards: ["a", "b", "c"],
      turn: 1,
    });
    return led;
  }

  it("新卡上命中 → 坐实，灵性分涨", () => {
    const led = pendingLedger();
    const s = settlePredictions(led, [res(["n1", "n2"], [], "is(subject,bird)", "verified")], 2);
    expect(s.held).toHaveLength(1);
    expect(s.missed).toHaveLength(0);
    expect(insight(led)).toBeGreaterThan(INSIGHT_START);
    expect(led.confirmed).toBe(1);
    expect(led.lastSettle?.held[0]?.novel).toEqual(["n1", "n2"]);
  });

  it("**拿同一批旧卡结算是自证 → 挂着不算数**", () => {
    const led = pendingLedger();
    const s = settlePredictions(led, [res(["a", "b"], [], "is(subject,bird)")], 2);
    expect(s.held).toHaveLength(0);
    expect(s.missed).toHaveLength(0);
    expect(led.pending).toHaveLength(1);
  });

  it("落空 → 降权回滚 + 灵性分降", () => {
    const led = pendingLedger();
    const mid = reliability(led, "user_asserted");
    // 新卡上规律被推翻：evidence 空，反例是新的
    const s = settlePredictions(led, [res([], ["y1", "y2"], "is(subject,bird)")], 2);
    expect(s.missed).toHaveLength(1);
    expect(reliability(led, "user_asserted")).toBeGreaterThan(mid);
    expect(insight(led)).toBeLessThan(INSIGHT_START);
    expect(led.reverted).toBe(1);
  });

  it("落空靠反例也算新卡（只看 evidence 会永远判不出落空）", () => {
    const led = pendingLedger();
    const s = settlePredictions(led, [res([], ["y1"], "is(subject,bird)")], 2);
    expect(s.missed).toHaveLength(1);
  });

  it("回滚后仍比提出质疑前低（罚一次猜错）", () => {
    const led = emptyLedger();
    fill(led);
    const rel0 = reliability(led, "user_asserted");
    doubt(led, "user_asserted", "c", {
      counterPrediction: { expr: "is(subject,bird)", expect: true, route: "B" },
      seenCards: ["a"],
    });
    settlePredictions(led, [res([], ["y"], "is(subject,bird)")], 2);
    expect(reliability(led, "user_asserted")).toBeLessThan(rel0);
  });

  it("灵性分有上下界", () => {
    const led = pendingLedger();
    led.insight = REL_MAX;
    for (let i = 0; i < 20; i += 1) {
      led.pending.push({ ...led.pending[0]!, status: "pending" });
    }
    settlePredictions(led, [res(["z1"], [], "is(subject,bird)")], 2);
    expect(insight(led)).toBeLessThanOrEqual(1);
  });
});

describe("退化检测（Lakatos：只打补丁叫退化）", () => {
  it("连续三次只打补丁 → 隔离，卡不参与判定", () => {
    const led = emptyLedger();
    markLagging(led, "external_api", false);
    markLagging(led, "external_api", false);
    expect(led.sources["external_api"]!.state).toBe("suspect");
    markLagging(led, "external_api", false);
    expect(led.sources["external_api"]!.state).toBe("quarantined");
    expect(usable(led, card({ id: "z", source: "external_api" }))).toBe(false);
  });

  it("一旦预测出新事实 → 退化计数清零", () => {
    const led = emptyLedger();
    markLagging(led, "external_api", false);
    markLagging(led, "external_api", false);
    markLagging(led, "external_api", true);
    expect(led.sources["external_api"]!.lagging).toBe(0);
    expect(led.sources["external_api"]!.state).toBe("normal");
  });

  it("隔离不是删：账本里还查得到", () => {
    const led = emptyLedger();
    for (let i = 0; i < 3; i += 1) markLagging(led, "external_api", false);
    expect(led.sources["external_api"]!.source).toBe("external_api");
  });
});

describe("撤卡是用户的权力，不是她的", () => {
  it("撤掉的卡权重归零", () => {
    const led = emptyLedger();
    retractCard(led, "bad", "用户说那张看错了", 5);
    expect(cardWeight(led, card({ id: "bad" }))).toBe(0);
    expect(usable(led, card({ id: "bad" }))).toBe(false);
  });

  it("撤卡留痕，可回滚", () => {
    const led = emptyLedger();
    retractCard(led, "bad", "看错了", 5);
    expect(led.retracted).toHaveLength(1);
    expect(led.retracted[0]!.why).toBe("看错了");
  });

  it("撤卡时把它挂着的质疑一并作废", () => {
    const led = emptyLedger();
    fill(led);
    doubt(led, "user_asserted", "bad", {
      counterPrediction: { expr: "is(subject,bird)", expect: true, route: "B" },
      seenCards: [],
    });
    expect(led.pending).toHaveLength(1);
    retractCard(led, "bad");
    expect(led.pending).toHaveLength(0);
    expect(led.doubts[0]!.status).toBe("moot");
  });
});

describe("说出口", () => {
  function rec() {
    const led = emptyLedger();
    fill(led);
    const r = doubt(led, "user_asserted", "c", {
      reason: "同来源其余四张都指向一个方向，就这一张反着",
      counterPrediction: { expr: "is(subject,bird)", expect: true, route: "B" },
      seenCards: ["c"],
    });
    return r.rec;
  }

  it("三句齐：凭什么是它 / 我怕什么 / 我拿什么挨检验", () => {
    const t = sayDoubt(rec(), true);
    expect(t).toContain("存疑");
    expect(t).toContain("凭的是");
    expect(t).toContain("能被打死");
    expect(t).toContain("撤回");
  });

  it("没够格时**不开口**（在沉默里积累，不是每轮念一遍'我不够格'）", () => {
    expect(sayDoubt(null, false)).toBe("");
  });
});

describe("账本与自检", () => {
  it("报告能看出谁可信、她猜准了几次", () => {
    const led = emptyLedger();
    fill(led);
    doubt(led, "user_asserted", "c", {
      counterPrediction: { expr: "is(subject,bird)", expect: true, route: "B" },
      seenCards: [],
    });
    settlePredictions(led, [res(["n1"], [], "is(subject,bird)", "verified")], 2);
    const r = epistemeReport(led);
    expect(r.confirmed).toBe(1);
    expect(r.sources[0]!.source).toBe("user_asserted");
    expect(r.doubtThreshold).toBeGreaterThan(0);
  });

  it("epistemeSelfCheck 全过", () => {
    const res2 = epistemeSelfCheck();
    const failed = res2.rows.filter((r) => !r.ok).map((r) => r.name);
    expect(failed).toEqual([]);
    expect(res2.ok).toBe(true);
  });
});
