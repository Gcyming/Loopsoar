/**
 * 检索饱和：判"这次检索有没有带来新信息"。
 *
 * 真机症状：让它查一个问题，它换着说法搜五六轮、中间一个结论都不给。
 * 现有两道防线为什么没拦住：
 *   · no-progress 只看"有没有成功调用工具"——搜到了东西（哪怕同一批站点）就算有进度；
 *   · RepeatGuard 按"工具名 + 完整参数"计数——换个说法就是全新 key。
 */
import { describe, expect, it } from "vitest";
import {
  ResearchSaturation,
  RESEARCH_TOOLS,
  resultFingerprint,
  saturationDirective,
  similarity,
  tokenSet,
} from "../../packages/core/src/engine/researchSaturation.ts";

describe("中文相似度", () => {
  it("换一种说法的同一问题会被判成近似", () => {
    const a = tokenSet("二分查找 时间复杂度");
    const b = tokenSet("二分搜索 时间复杂度");
    expect(similarity(a, b)).toBeGreaterThanOrEqual(0.5);
  });

  it("完全不同的问题不会被误判", () => {
    const a = tokenSet("二分查找 时间复杂度");
    const b = tokenSet("珠穆朗玛峰 海拔 多少米");
    expect(similarity(a, b)).toBeLessThan(0.3);
  });

  it("英文按词切、中文按二元组切", () => {
    const tokens = tokenSet("Python 3.14 release 时间");
    expect(tokens.has("python")).toBe(true);
    expect(tokens.has("release")).toBe(true);
    expect(tokens.has("时间")).toBe(true);
  });
});

describe("结果指纹", () => {
  it("按来源站点聚合：同一批 URL 的不同排序算同一批", () => {
    const a = resultFingerprint("1. https://a.example/x\n2. https://b.example/y");
    const b = resultFingerprint("1. https://b.example/y\n2. https://a.example/x");
    expect(a).toBe(b);
  });

  it("没有 URL 时退回正文前缀", () => {
    expect(resultFingerprint("一段没有链接的正文")).toBe("一段没有链接的正文");
  });
});

describe("饱和判定", () => {
  it("新查询 + 新来源 = 有进展", () => {
    const tracker = new ResearchSaturation();
    const result = tracker.observe("web_search", { query: "二分查找 复杂度" }, "https://a.example/1 https://b.example/2");
    expect(result.verdict).toBe("fresh");
    expect(tracker.shouldStop()).toBe(false);
  });

  it("换句话问同一件事 = repeat-query，连续两次就建议停止", () => {
    const tracker = new ResearchSaturation({ stopAfter: 2 });
    tracker.observe("web_search", { query: "二分查找 时间复杂度" }, "https://a.example/1 https://b.example/2");
    expect(tracker.observe("web_search", { query: "二分查找 时间复杂度是多少" }, "https://c.example/3").verdict).toBe("repeat-query");
    expect(tracker.shouldStop()).toBe(false);
    expect(tracker.observe("web_search", { query: "二分查找的时间复杂度" }, "https://d.example/4").verdict).toBe("repeat-query");
    expect(tracker.shouldStop()).toBe(true);
  });

  it("查询是新的但来源完全相同 = repeat-result", () => {
    const tracker = new ResearchSaturation();
    tracker.observe("web_search", { query: "python 3.14 发布时间" }, "https://docs.python.org/3 https://python.org/");
    const second = tracker.observe("web_search", { query: "python 3.14 发布日期是哪天" }, "https://python.org/ https://docs.python.org/3");
    expect(second.verdict).toBe("repeat-result");
  });

  it("非检索工具不参与判定（写文件、跑命令不算原地打转）", () => {
    const tracker = new ResearchSaturation();
    expect(RESEARCH_TOOLS.has("file_write")).toBe(false);
    expect(tracker.observe("file_write", { path: "a.txt" }, "ok").verdict).toBe("not-research");
  });

  it("重新拿到新信息会清零连击", () => {
    const tracker = new ResearchSaturation({ stopAfter: 2 });
    tracker.observe("web_search", { query: "安卓 分区存储 权限" }, "https://a.example/1 https://b.example/2");
    tracker.observe("web_search", { query: "安卓 分区存储 权限 拒绝" }, "https://a.example/1");
    expect(tracker.streak()).toBeGreaterThan(0);
    tracker.observe("web_search", { query: "完全不同的主题 ZZZ" }, "https://z.example/9 https://y.example/8");
    expect(tracker.streak()).toBe(0);
    expect(tracker.shouldStop()).toBe(false);
  });
});

describe("停止指令", () => {
  it("说清原因、给出路、明确关闭检索", () => {
    const text = saturationDirective(2, "repeat-result");
    expect(text).toContain("来源与之前完全相同");
    expect(text).toContain("立即停止检索");
    expect(text).toContain("没查到");
    expect(text).toContain("检索类工具已在本轮关闭");
  });
});
