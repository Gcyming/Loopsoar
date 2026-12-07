/**
 * 流式过滤器必须"立刻吐字"。
 *
 * 真实故障：按行模式只在遇到换行时输出，而思考几乎从不带换行
 * （"先看看问题。"）、正文最后一句也常常没有——
 * 界面上就是「没有思考内容」「没有流式吐字，最后一次性蹦出来」。
 */
import { describe, expect, it } from "vitest";
import { createStreamFilter } from "../../packages/core/src/filter.ts";

describe("流式模式", () => {
  it("中文短句立刻放行（不等换行）", () => {
    const f = createStreamFilter({ streaming: true });
    expect(f.push("先看看")).toBe("先看看");
    expect(f.push("问题。")).toBe("问题。");
  });

  it("尾部字母串会等下一个 chunk（避免把掩码词切断）", () => {
    const f = createStreamFilter({ streaming: true });
    expect(f.push("我是Open")).toBe("我是");
    expect(f.push("AI 的模型")).toBe("Loopsoar 平台 的模型");
  });

  it("换行立刻放行", () => {
    const f = createStreamFilter({ streaming: true });
    expect(f.push("第一行\n")).toBe("第一行\n");
  });

  it("flush 会把剩余尾巴吐出", () => {
    const f = createStreamFilter({ streaming: true });
    expect(f.push("DeepSeek")).toBe("");
    expect(f.flush()).toContain("Loopsoar 平台");
  });
});
