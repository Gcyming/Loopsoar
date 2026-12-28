/**
 * 器魂（soul）契约测试。
 *
 * 验的是「判断的契约」，不是「和某份原型实现字节相同」：
 *   给定输入 → 必须给出可解释的模式/阶段/验收，且不冒充能力。
 *
 * 三条最硬的断言（对应三条硬约束）：
 *   · 同样输入必然同样输出（纯函数）
 *   · 抽不出验收标准时返回 null 且压低置信度（不冒充）
 *   · 阶段决策只影响「开哪几路」，不触碰任何权限判定（不做安全决策）
 */
import { describe, expect, it } from "vitest";
import {
  decide,
  extractAcceptance,
  hitStages,
  stageToolTotal,
  stageViews,
  verify,
} from "loopsoar-core/soul";
import { LOOP_STAGE_CATALOG, LOOP_STAGE_IDS } from "loopsoar-contracts/schemas";

describe("六路锋刃", () => {
  it("六路齐全且顺序与契约一致", () => {
    const ids = stageViews().map((s) => s.id);
    expect(ids).toEqual([...LOOP_STAGE_IDS]);
  });

  it("工具清单直接来自契约层，不是自己抄的一份", () => {
    const views = stageViews();
    for (const view of views) {
      const def = LOOP_STAGE_CATALOG.find((s) => s.id === view.id);
      expect(def).toBeDefined();
      expect(view.tools).toEqual(def?.tools ?? []);
      expect(view.toolCount).toBe(view.tools.length);
    }
  });

  it("总锋刃数与契约一致（当前 50 把）", () => {
    const expected = LOOP_STAGE_CATALOG.reduce((n, s) => n + s.tools.length, 0);
    expect(stageToolTotal()).toBe(expected);
    expect(stageToolTotal()).toBe(50);
  });

  it("每一路都说得出「什么时候想起它」", () => {
    for (const view of stageViews()) {
      expect(view.when.length).toBeGreaterThan(0);
      expect(view.prompt.length).toBeGreaterThan(0);
    }
  });
});

describe("意向判断", () => {
  it("寒暄不动器", () => {
    for (const text of ["你好呀", "谢谢你", "晚安", "嗯", "好的"]) {
      const d = decide(text);
      expect(d.mode).toBe("companion");
      expect(d.stages).toEqual([]);
    }
  });

  it("要交付且有产物形态 → 代劳，且开对路", () => {
    const d = decide("帮我把这个网页的表格整理成 excel");
    expect(d.mode).toBe("delegate");
    expect(d.stages).toContain("browse");
    expect(d.stages).toContain("workspace");
    expect(d.acceptance).toContain("表格");
    expect(d.confidence).toBeGreaterThan(0.5);
  });

  it("问她自己的事 → 自省，不碰工具（不被『怎么』误判成检索）", () => {
    for (const text of ["你了解你自己吗", "你现在心情怎么样", "你能做什么", "你是谁"]) {
      const d = decide(text);
      expect(d.mode).toBe("reflect");
      expect(d.stages).toEqual([]);
    }
  });

  it("纯检索 → 求索，且不该开 interact", () => {
    const d = decide("搜一下最近的 AI 新闻");
    expect(d.mode).toBe("quest");
    expect(d.stages).toContain("research");
    expect(d.stages).not.toContain("interact");
  });

  it("知识问句 → 求索（她去查，而不是编）", () => {
    const d = decide("恐龙为什么会灭绝");
    expect(d.mode).toBe("quest");
    expect(d.stages).toEqual(["research"]);
  });

  it("路数 ≥3 时自动加 plan（先立计划）", () => {
    const d = decide("帮我打开这个网站，点登录，填表，然后导出成表格文件");
    expect(d.mode).toBe("delegate");
    expect(d.stages[0]).toBe("plan");
    expect(d.stages.length).toBeGreaterThanOrEqual(4);
  });

  it("空输入 → 陪伴，不猜", () => {
    const d = decide("");
    expect(d.mode).toBe("companion");
    expect(d.stages).toEqual([]);
    expect(d.acceptance).toBeNull();
  });

  it("查看项目文件属于文件与执行能力，不能只给一个空泛的 plan", () => {
    const d = decide("帮我看下 package.json");
    expect(d.stages).toContain("workspace");
    expect(d.acceptance).toBeNull();
  });

  it("解释代码不是生成可运行文件，不能强迫模型落盘", () => {
    const d = decide("解释这段代码");
    expect(d.mode).toBe("delegate");
    expect(d.stages).toContain("workspace");
    expect(d.acceptance).toBeNull();
  });

  it("修登录页 bug 同时需要浏览、页面交互和工作区能力", () => {
    const d = decide("修一下登录页面的 bug");
    expect(d.stages).toEqual(expect.arrayContaining(["browse", "interact", "workspace"]));
    expect(d.acceptance).toBeNull();
  });
});

describe("不冒充能力", () => {
  it("说要动手但没说做什么 → 不猜，立 plan 并压低置信度", () => {
    const d = decide("帮我看一下");
    expect(d.mode).toBe("delegate");
    expect(d.stages).toEqual(["plan"]);
    expect(d.acceptance).toBeNull();
    expect(d.acceptanceNote).toContain("必须先问");
    expect(d.confidence).toBeLessThanOrEqual(0.4);
  });

  it("抽不出验收标准时 extractAcceptance 返回 null，而不是空串", () => {
    const r = extractAcceptance("帮我看一下");
    expect(r.acceptance).toBeNull();
    expect(r.note.length).toBeGreaterThan(0);
  });

  it("只有产出/修改动作才把代码形态上升成落盘验收", () => {
    expect(extractAcceptance("解释这段代码").acceptance).toBeNull();
    expect(extractAcceptance("把这段代码重构一下").acceptance).toContain("可运行");
  });

  it("置信度永远在 [0, 0.95]，不会给出『确定』的错觉", () => {
    const samples = [
      "帮我把所有订单整理成 excel，要能按日期排序，要覆盖全部",
      "帮我打开这个网站，点登录，填表，翻页，导出，汇总，合并",
      "",
      "嗯",
    ];
    for (const text of samples) {
      const d = decide(text);
      expect(d.confidence).toBeGreaterThanOrEqual(0);
      expect(d.confidence).toBeLessThanOrEqual(0.95);
    }
  });
});

describe("纯函数（可回放、可审计）", () => {
  it("同样输入多次调用结果完全相同", () => {
    const text = "帮我把这个网页的表格整理成 excel";
    const a = decide(text);
    const b = decide(text);
    const c = decide(text);
    expect(a).toEqual(b);
    expect(b).toEqual(c);
  });

  it("不改动传入的字符串语义（不做隐式全局状态）", () => {
    const text = "查一下最近的新闻";
    hitStages(text);
    decide(text);
    expect(text).toBe("查一下最近的新闻");
  });

  it("basis 明确标注是规则，不是『推理』", () => {
    expect(decide("随便").basis).toBe("rules");
  });
});

describe("验收", () => {
  it("做到 → ok=true，并逐条给依据", () => {
    const r = verify({
      acceptance: "要落成可打开的表格文件；要能排序",
      result: "已生成 report.xlsx，含表头与 3 列，可按日期排序",
      stages: ["workspace"],
    });
    expect(r.ok).toBe(true);
    expect(r.checks.length).toBeGreaterThan(0);
    for (const c of r.checks) expect(c.evidence.length).toBeGreaterThan(0);
  });

  it("没做到 → ok=false，并指出哪条没过", () => {
    const r = verify({
      acceptance: "要落成可打开的表格文件",
      result: "我觉得差不多做好了",
      stages: ["workspace"],
    });
    expect(r.ok).toBe(false);
    expect(r.note).toContain("没满足");
  });

  it("没有标准 → ok=null，不冒充通过也不算失败", () => {
    const r = verify({ acceptance: null, result: "随便什么" });
    expect(r.ok).toBeNull();
    expect(r.note).toContain("不算通过");
  });

  it("要求覆盖全部时必须报条数或声明覆盖", () => {
    const bad = verify({ acceptance: "要覆盖全部订单", result: "整理好了" });
    expect(bad.ok).toBe(false);
    const good = verify({ acceptance: "要覆盖全部订单", result: "整理好了，共 128 条" });
    expect(good.ok).toBe(true);
  });
});

describe("边界：器魂不碰安全", () => {
  it("决策结果里没有任何权限/沙箱字段（职责隔离）", () => {
    const d = decide("帮我删掉这个文件");
    const keys = Object.keys(d).sort();
    expect(keys).toEqual(["acceptance", "acceptanceNote", "basis", "confidence", "mode", "reason", "stages"]);
    // 明确不是权限判定：即便用户说「删掉」，这里也只给出「该开哪几路」。
    expect(d.stages).toContain("workspace");
  });
});
