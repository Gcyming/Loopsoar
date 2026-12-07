/**
 * 思考档位：值必须是上游认识的那几个词。
 *
 * 这条锁的是一个真实故障：曾把中文当值发出去，上游直接
 * `400 reasoning_effort: expected one of minimal, low, medium, high, xhigh or max`。
 */
import { describe, expect, it } from "vitest";
import {
  CANONICAL_EFFORTS,
  effortLabel,
  normalizeEffort,
  normalizeEffortValue,
  visibleEffortLevels,
} from "../../packages/mobile-ui/src/state/thinking.js";

describe("档位取值", () => {
  it("值是上游词汇，不是中文", () => {
    for (const value of CANONICAL_EFFORTS) {
      expect(value).toMatch(/^[a-z]+$/);
    }
  });

  it("旧配置里的中文折算成上游词汇", () => {
    expect(normalizeEffortValue("高")).toBe("high");
    expect(normalizeEffortValue("超高")).toBe("xhigh");
    expect(normalizeEffortValue("默认")).toBe("");
    expect(normalizeEffortValue("medium")).toBe("medium");
    expect(normalizeEffortValue(undefined)).toBe("");
  });

  it("标签是中文，默认显示「默认」", () => {
    expect(effortLabel("")).toBe("默认");
    expect(effortLabel("high")).toBe("高");
    expect(effortLabel("max")).toBe("最高");
  });
});

describe("可选档位", () => {
  it("没开思考时只有默认", () => {
    expect(visibleEffortLevels({ thinking: false }).map((l) => l.value)).toEqual([""]);
    expect(visibleEffortLevels(undefined).map((l) => l.value)).toEqual([""]);
  });

  it("开了但没声明档位：给通用六档", () => {
    const values = visibleEffortLevels({ thinking: true }).map((l) => l.value);
    expect(values).toEqual(["", ...CANONICAL_EFFORTS]);
  });

  it("声明了档位：只给声明的，默认永远第一", () => {
    const values = visibleEffortLevels({ thinking: true, thinkingEfforts: ["low", "high"] }).map((l) => l.value);
    expect(values).toEqual(["", "low", "high"]);
  });

  it("声明的档位是中文（旧数据）也能对上", () => {
    const values = visibleEffortLevels({ thinking: true, thinkingEfforts: ["低", "高"] }).map((l) => l.value);
    expect(values).toEqual(["", "low", "high"]);
  });

  it("换模型后不再支持的档位回落到默认", () => {
    const model = { thinking: true, thinkingEfforts: ["low"] };
    expect(normalizeEffort("high", model)).toBe("");
    expect(normalizeEffort("low", model)).toBe("low");
    expect(normalizeEffort("高", model)).toBe("");
  });
});
