/**
 * 求索来源核验 + 反预测闭环。
 *
 * 这组用例守护器魂的"下半身"：
 *   ① 求索轮没有来源 = 没查过（不能把"我说我查了"当结论）；
 *   ② 单源不算多源一致（同一来源查两遍还是同一个来源）；
 *   ③ 转述页面说法必须标"未核实"，否则就是把页面的话当事实；
 *   ④ 反预测要有闭环：命中就记住，落空也要记住（否则她永远在第一次犯错）。
 */
import { describe, expect, it } from "vitest";
import { domainOf, extractSources, needsSourceCheck, verifySources } from "../../packages/core/src/soul/sources.ts";
import {
  addDoubt,
  emptyPractice,
  insightOf,
  parsePractice,
  practiceNote,
  serializePractice,
  settleDoubts,
} from "../../packages/core/src/soul/practice.ts";

describe("extractSources", () => {
  it("提取 http(s) 链接并去掉尾部标点", () => {
    expect(extractSources("见 https://a.com/x，以及 http://b.com/y。")).toEqual(["https://a.com/x", "http://b.com/y"]);
  });

  it("去重保序；太短的残片不要", () => {
    const urls = extractSources("https://a.com/1 和 https://a.com/1 以及 http://x");
    expect(urls).toEqual(["https://a.com/1"]);
  });

  it("没有链接 → 空数组", () => {
    expect(extractSources("我查过了，是真的。")).toEqual([]);
  });

  it("domainOf 解析失败不抛错", () => {
    expect(domainOf("not a url")).toBe("");
    expect(domainOf("https://A.com/x")).toBe("a.com");
  });
});

describe("verifySources", () => {
  it("非求索轮 → ok=null（没有来源可核）", () => {
    expect(verifySources({ text: "你好", mode: "companion", stages: [] }).ok).toBeNull();
  });

  it("求索轮给了多源 → 通过", () => {
    const outcome = verifySources({
      text: "据 https://a.com/x 与 https://b.com/y，结论是……",
      mode: "quest",
      stages: ["research"],
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.domains).toBe(2);
  });

  it("求索轮没有任何来源 → 不通过（「我查了」不算查）", () => {
    const outcome = verifySources({ text: "我查过了，答案是 42。", mode: "quest", stages: ["research"] });
    expect(outcome.ok).toBe(false);
    expect(outcome.checks[0]?.evidence).toContain("没有任何");
  });

  it("同一域名多个链接 → 提示单源，但只给一条链接时不算失败", () => {
    const two = verifySources({ text: "见 https://a.com/1 与 https://a.com/2", mode: "quest", stages: ["research"] });
    expect(two.checks.find((c) => c.check === "来源不是同一个")?.ok).toBe(false);
    const one = verifySources({ text: "见 https://a.com/1", mode: "quest", stages: ["research"] });
    expect(one.checks.find((c) => c.check === "来源不是同一个")?.ok).toBe(true);
  });

  it("转述页面说法但没标未核实 → 不通过", () => {
    const outcome = verifySources({
      text: "根据 https://a.com/x，该产品支持离线模式。",
      mode: "quest",
      stages: ["research"],
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.checks.some((c) => c.check.includes("已核验") && !c.ok)).toBe(true);
  });

  it("转述且标注未核实 → 通过（分清转述与事实）", () => {
    const outcome = verifySources({
      text: "根据 https://a.com/x，该产品支持离线模式（单一来源，未核实）。",
      mode: "quest",
      stages: ["research"],
    });
    expect(outcome.ok).toBe(true);
  });

  it("明确说查不到 → ok=null（诚实不是失败，也不算查到）", () => {
    const outcome = verifySources({ text: "我查了几个来源都没找到，查不到这个数据。", mode: "quest", stages: ["research"] });
    expect(outcome.ok).toBeNull();
    expect(outcome.note).toContain("不算查到");
  });

  it("needsSourceCheck 只对 quest + research 成立", () => {
    expect(needsSourceCheck("quest", ["research"])).toBe(true);
    expect(needsSourceCheck("delegate", ["research"])).toBe(false);
    expect(needsSourceCheck("quest", [])).toBe(false);
  });
});

describe("反预测闭环", () => {
  const now = 1_000;

  it("登记后挂起；结果出来就结算并记住命中", () => {
    let state = emptyPractice();
    state = addDoubt(state, { rule: "is(a,1)", counterRule: "is(b,2)", expectCounter: true, target: "result", now });
    expect(state.pending).toHaveLength(1);

    const { state: next, settled } = settleDoubts(state, {
      target: "result",
      verdicts: new Map([["is(b,2)", "verified" as const]]),
      now: now + 10,
    });
    expect(settled).toHaveLength(1);
    expect(settled[0]?.hit).toBe(true);
    expect(next.pending).toHaveLength(0);
    expect(insightOf(next)).toBeNull(); // 样本只有 1 次，不给分
  });

  it("partial / unavailable 不结算（还说不清）", () => {
    let state = addDoubt(emptyPractice(), { rule: "r", counterRule: "c", expectCounter: true, target: "t", now });
    const { state: next, settled } = settleDoubts(state, {
      target: "t",
      verdicts: new Map([["c", "partial" as const]]),
      now,
    });
    expect(settled).toEqual([]);
    expect(next.pending).toHaveLength(1);
  });

  it("不同 target 不结算（换了数据就不是同一件事）", () => {
    const state = addDoubt(emptyPractice(), { rule: "r", counterRule: "c", expectCounter: true, target: "t", now });
    const { settled } = settleDoubts(state, { target: "other", verdicts: new Map([["c", "verified" as const]]), now });
    expect(settled).toEqual([]);
  });

  it("两次结算后给灵性分（命中率）", () => {
    let state = emptyPractice();
    state = addDoubt(state, { rule: "r", counterRule: "c1", expectCounter: true, target: "t", now });
    state = settleDoubts(state, { target: "t", verdicts: new Map([["c1", "verified" as const]]), now: now + 1 }).state;
    state = addDoubt(state, { rule: "r", counterRule: "c2", expectCounter: false, target: "t", now: now + 2 });
    state = settleDoubts(state, { target: "t", verdicts: new Map([["c2", "verified" as const]]), now: now + 3 }).state;
    expect(insightOf(state)).toBe(0.5);
    expect(practiceNote(state)).toContain("50%");
  });

  it("同一规则重复登记只留最新一条（不会并存两条相反的预测）", () => {
    let state = addDoubt(emptyPractice(), { rule: "r", counterRule: "c1", expectCounter: true, target: "t", now });
    state = addDoubt(state, { rule: "r", counterRule: "c2", expectCounter: false, target: "t", now: now + 1 });
    expect(state.pending).toHaveLength(1);
    expect(state.pending[0]?.counterRule).toBe("c2");
  });

  it("序列化往返一致；坏 JSON 返回空账 + corrupt", () => {
    const state = addDoubt(emptyPractice(), { rule: "r", counterRule: "c", expectCounter: true, target: "t", now });
    expect(serializePractice(parsePractice(serializePractice(state)).state)).toBe(serializePractice(state));
    const bad = parsePractice("{ broken");
    expect(bad.state.pending).toEqual([]);
    expect(bad.corrupt).toHaveLength(1);
  });
});
