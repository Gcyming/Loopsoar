/**
 * 求索编排契约（soul/quest）。
 *
 * 这一组验的是「她问得对不对」，不是「工具能不能跑」：
 *   · 碎片不该被拿去查（白烧调用）
 *   · 事实性问题走资料、解释性问题走模型
 *   · 答案不够就判不够，不冒充学会
 */
import { describe, expect, it } from "vitest";
import {
  acceptAnswer,
  decide,
  planQueries,
  preferSource,
  questDirective,
  shouldQuest,
  termOf,
  worthQuerying,
} from "loopsoar-core/soul";
import type { SoulGaps, SoulKnowledgeAnswer } from "loopsoar-core/soul";

describe("worthQuerying：碎片不该被拿去查", () => {
  it("代词/助词拼起来的不是东西", () => {
    for (const t of ["你我", "它的", "了吧", "很太"]) {
      expect(worthQuerying(t), t).toBe(false);
    }
  });

  it("语气短语不是实体", () => {
    for (const t of ["我也喜欢这两句呢", "这两句", "算了吧"]) {
      expect(worthQuerying(t), t).toBe(false);
    }
  });

  it("谓词性短截断不是实体", () => {
    for (const t of ["说英语", "有中文", "是时间"]) {
      expect(worthQuerying(t), t).toBe(false);
    }
  });

  it("正常的实体能通过", () => {
    for (const t of ["珊瑚", "恐龙", "萤火虫", "量子纠缠", "青铜器"]) {
      expect(worthQuerying(t), t).toBe(true);
    }
  });

  it("过长过短都不行", () => {
    expect(worthQuerying("猫")).toBe(false);
    expect(worthQuerying("一二三四五六七八九")).toBe(false);
  });
});

describe("preferSource：问谁", () => {
  it("事实性问题先查资料", () => {
    for (const q of ["珊瑚是什么", "恐龙有什么", "青铜器从哪里来"]) {
      expect(preferSource(q), q).toBe("web");
    }
  });

  it("解释性/判断题问模型", () => {
    for (const q of ["恐龙为什么会灭绝", "珊瑚为什么漂亮", "你觉得该怎么做"]) {
      expect(preferSource(q), q).toBe("llm");
    }
  });
});

describe("termOf：从问句里挑词", () => {
  it("「X 是什么」→ X", () => {
    expect(termOf("珊瑚是什么")).toBe("珊瑚");
    expect(termOf("量子纠缠是什么")).toBe("量子纠缠");
  });

  it("「X 为什么…」→ X", () => {
    expect(termOf("恐龙为什么会灭绝")).toBe("恐龙");
  });

  it("「X 有什么用」→ X", () => {
    expect(termOf("青铜器有什么用")).toBe("青铜器");
  });

  it("挑不出来就返回空，不硬造", () => {
    expect(termOf("")).toBe("");
    expect(termOf("嗯")).toBe("");
  });
});

describe("planQueries：从缺口到可执行查询", () => {
  const gaps: SoulGaps = {
    unknown_terms: [
      { term: "珊瑚", count: 3, source: "unknown_pool" },
      { term: "我也喜欢这两句呢", count: 1, source: "unknown_pool" }, // 语气短语
      { term: "漂亮", count: 2, source: "unknown_pool" },              // 形容词
      { term: "你我它的", count: 1, source: "unknown_pool" },          // 纯虚词
    ],
    quest_questions: [
      { question: "恐龙为什么会灭绝", source: "quest_queue", priority: 0.9, status: "pending" },
      { question: "已经答过的问题", source: "quest_queue", priority: 0.9, status: "answered" },
    ],
    self_wants: [{ question: "萤火虫会发光吗", why: "自己挂起的", attempts: 2 }],
  };

  it("语言性垃圾全被挡掉，正常词留下", () => {
    const qs = planQueries(gaps);
    const terms = qs.map((q) => q.term);
    expect(terms).toContain("珊瑚");
    expect(terms).toContain("恐龙");
    expect(terms).toContain("萤火虫");
    expect(terms).not.toContain("我也喜欢这两句呢");
    expect(terms).not.toContain("漂亮");
    expect(terms).not.toContain("你我它的");
  });

  it("已答过的问题不再列入", () => {
    const qs = planQueries(gaps);
    expect(qs.map((q) => q.question)).not.toContain("已经答过的问题");
  });

  it("每条都带 hint 与 prefer，执行方不需要再猜", () => {
    for (const q of planQueries(gaps)) {
      expect(q.hint.length).toBeGreaterThan(0);
      expect(["web", "llm"]).toContain(q.prefer);
      expect(["unknown_term", "quest_question", "self_want", "unverified_belief"])
        .toContain(q.origin);
    }
  });

  it("按优先级排序，且能限条数", () => {
    const qs = planQueries(gaps, 2);
    expect(qs).toHaveLength(2);
    expect(qs[0]!.priority).toBeGreaterThanOrEqual(qs[1]!.priority);
  });

  it("同一个词只查一次", () => {
    const dup: SoulGaps = {
      unknown_terms: [{ term: "珊瑚", count: 1, source: "unknown_pool" }],
      quest_questions: [{ question: "珊瑚是什么", source: "quest_queue", status: "pending" }],
      self_wants: [{ question: "珊瑚有什么用" }],
    };
    const qs = planQueries(dup);
    expect(qs.filter((q) => q.term === "珊瑚")).toHaveLength(1);
  });

  it("职责边界：截断碎片由 Python 侧挡（它有词汇表），TS 侧不假装能判", () => {
    // 「求索模」是「求索模式」掉了一个字。Python 侧用 vocab 前缀比对能判出来；
    // TS 侧没有词汇表，硬判会误伤正常的三字词（机器人 / 保温杯）。
    // 这里如实记录这条边界，而不是用一个不可靠的启发式冒充"已经挡住了"。
    const trunc: SoulGaps = { unknown_terms: [{ term: "求索模", count: 1, source: "unknown_pool" }] };
    const qs = planQueries(trunc);
    expect(qs.map((q) => q.term)).toContain("求索模");
    // 但下游有兜底：Python 的 _quest_topic_ok 会挡；这里只保证它不被当成高优先级。
    expect(qs[0]!.priority).toBeLessThanOrEqual(0.65);
  });
});

describe("unverified_belief：待验证的说法该问人，不该去查", () => {
  const gaps: SoulGaps = {
    unverified_beliefs: [
      {
        belief_id: "b1",
        claim: "珊瑚是腔肠动物。",
        subject: "珊瑚",
        source: "百度百科",
        url: "https://baike.baidu.com/item/珊瑚",
      },
    ],
    unknown_terms: [{ term: "鹦鹉螺", count: 1, source: "unknown_pool" }],
  };

  it("排进队列并标成 unverified_belief", () => {
    const qs = planQueries(gaps);
    const hit = qs.find((q) => q.origin === "unverified_belief");
    expect(hit).toBeTruthy();
    expect(hit!.term).toBe("珊瑚");
    expect(hit!.beliefId).toBe("b1");
  });

  it("标了 askUser——执行方据此问用户而不是再发一次检索", () => {
    const hit = planQueries(gaps).find((q) => q.origin === "unverified_belief")!;
    expect(hit.askUser).toBe(true);
    // 普通缺口不带这个标记
    expect(planQueries(gaps).find((q) => q.origin === "unknown_term")!.askUser).toBeFalsy();
  });

  it("优先级高于普通缺口——错信比不知道更危险", () => {
    const qs = planQueries(gaps);
    const bad = qs.find((q) => q.origin === "unverified_belief")!;
    const gap = qs.find((q) => q.origin === "unknown_term")!;
    expect(bad.priority).toBeGreaterThan(gap.priority);
  });

  it("带出来源，用户才有依据判断", () => {
    const hit = planQueries(gaps).find((q) => q.origin === "unverified_belief")!;
    expect(hit.heardFrom).toBe("百度百科");
    expect(hit.hint).toContain("百度百科");
    expect(hit.hint).toContain("问用户");
  });

  it("指令里明确写着「不要再去查」", () => {
    const text = questDirective(planQueries(gaps));
    expect(text).toContain("该问人");
    expect(text).toContain("不要再拿 web_search");
    // 普通缺口那一段仍然在，两种要求并存
    expect(text).toContain("先查再答");
  });

  it("只有待验证说法时，不输出「先查再答」那一段", () => {
    const only = planQueries({ unverified_beliefs: gaps.unverified_beliefs });
    const text = questDirective(only);
    expect(text).toContain("该问人");
    expect(text).not.toContain("先查再答");
  });
});

describe("acceptAnswer：不够就判不够", () => {
  const q = planQueries({
    quest_questions: [{ question: "珊瑚是什么", source: "q", status: "pending" }],
  })[0]!;

  const mk = (answer: string, source: SoulKnowledgeAnswer["source"] = "web"): SoulKnowledgeAnswer => ({
    term: q.term,
    question: q.question,
    answer,
    source,
    confidence: 0.7,
  });

  it("有实质内容且提到要查的词 → 收", () => {
    expect(acceptAnswer(q, mk("珊瑚是腔肠动物，颜色来自共生藻。"))).toBe(true);
  });

  it("空话/道歉 → 不收", () => {
    expect(acceptAnswer(q, mk("抱歉，我没有找到相关信息。"))).toBe(false);
    expect(acceptAnswer(q, mk("我不知道"))).toBe(false);
  });

  it("没提到要查的词 → 答非所问，不收", () => {
    expect(acceptAnswer(q, mk("这是一种很常见的海洋生物，颜色鲜艳。"))).toBe(false);
  });

  it("把问题原样复述回来 → 不算答案", () => {
    expect(acceptAnswer(q, mk("珊瑚是什么"))).toBe(false);
  });
});

describe("shouldQuest：什么时候才去查", () => {
  it("quest 模式才查", () => {
    expect(shouldQuest(decide("恐龙为什么会灭绝"), false)).toBe(true);
    expect(shouldQuest(decide("帮我把文件整理成 excel"), false)).toBe(false);
    expect(shouldQuest(decide("你好呀"), false)).toBe(false);
  });

  it("已经从记忆答上了就不查", () => {
    expect(shouldQuest(decide("恐龙为什么会灭绝"), true)).toBe(false);
  });

  it("没有决策时不查", () => {
    expect(shouldQuest(null, false)).toBe(false);
  });
});
