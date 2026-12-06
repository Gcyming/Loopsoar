/**
 * 求索缺口账本：她"还欠着哪些问题"。
 *
 * 守的是求索闭环的前提：只会记录、不会自我感动。
 * 一个只增不减的账本，会让"她永远在查三件早就查过的事"。
 */
import { describe, expect, it } from "vitest";
import {
  MAX_GAP_COUNT,
  closeGap,
  emptyGaps,
  gapsToSoulGaps,
  noteGap,
  parseGaps,
  serializeGaps,
} from "../../packages/core/src/soul/gaps.ts";

describe("noteGap", () => {
  it("第一次记 → count=1，保留来源与时间", () => {
    const led = noteGap(emptyGaps(), { term: "萤火虫", source: "quest-failed", now: 100 });
    expect(led.entries).toEqual([{ term: "萤火虫", count: 1, at: 100, source: "quest-failed" }]);
  });

  it("同一件事再问一次 → 合并成一条并计数（不是各记一条）", () => {
    let led = noteGap(emptyGaps(), { term: "萤火虫", source: "quest-failed", now: 100 });
    led = noteGap(led, { term: "萤火虫", source: "quest-failed", now: 200 });
    expect(led.entries).toHaveLength(1);
    expect(led.entries[0]).toMatchObject({ term: "萤火虫", count: 2, at: 200 });
  });

  it("计数封顶（连问 20 次不该看起来像 20 倍重要）", () => {
    let led = emptyGaps();
    for (let i = 0; i < 20; i++) led = noteGap(led, { term: "萤火虫", source: "quest-failed", now: i });
    expect(led.entries[0]?.count).toBe(MAX_GAP_COUNT);
  });

  it("空词不记账（碎片进了账本只会浪费下一轮求索）", () => {
    expect(noteGap(emptyGaps(), { term: "  ", source: "quest-failed", now: 1 }).entries).toEqual([]);
  });

  it("超过容量丢最久没问的（近期问题更值得查）", () => {
    let led = emptyGaps();
    for (let i = 0; i < 80; i++) led = noteGap(led, { term: "话题" + i, source: "quest-failed", now: i });
    expect(led.entries.length).toBeLessThanOrEqual(60);
    expect(led.entries.some((entry) => entry.term === "话题79")).toBe(true);
  });
});

describe("closeGap", () => {
  it("查到了 → 删除（不留 count=0 的墓碑）", () => {
    let led = noteGap(emptyGaps(), { term: "萤火虫", source: "quest-failed", now: 1 });
    led = closeGap(led, "萤火虫");
    expect(led.entries).toEqual([]);
  });

  it("关一个不存在的缺口不报错、也不改账本", () => {
    const led = noteGap(emptyGaps(), { term: "甲", source: "quest-failed", now: 1 });
    expect(closeGap(led, "乙")).toBe(led);
  });
});

describe("gapsToSoulGaps", () => {
  it("按次数与新鲜度排（次数多的先查）", () => {
    let led = noteGap(emptyGaps(), { term: "少问的", source: "quest-failed", now: 100 });
    led = noteGap(led, { term: "多问的", source: "quest-failed", now: 50 });
    led = noteGap(led, { term: "多问的", source: "quest-failed", now: 60 });
    const gaps = gapsToSoulGaps(led);
    expect(gaps.unknown_terms?.[0]?.term).toBe("多问的");
  });

  it("空账 → 空对象（planQueries 会退回通用版，不会瞎查）", () => {
    expect(gapsToSoulGaps(emptyGaps())).toEqual({});
  });
});

describe("parseGaps / serializeGaps", () => {
  it("往返一致", () => {
    const led = noteGap(emptyGaps(), { term: "萤火虫", source: "quest-failed", now: 5 });
    expect(parseGaps(serializeGaps(led)).ledger).toEqual(led);
  });

  it("坏 JSON → 空账 + 明确回报（不整份静默丢弃）", () => {
    const parsed = parseGaps("{不是 json");
    expect(parsed.ledger.entries).toEqual([]);
    expect(parsed.corrupt[0]?.reason).toContain("JSON");
  });

  it("单条坏条目跳过，其余照常读（不是全丢）", () => {
    const text = JSON.stringify({
      version: 1,
      entries: [{ term: "好的", count: 2, at: 1, source: "quest-failed" }, { count: 1 }, null],
    });
    const parsed = parseGaps(text);
    expect(parsed.ledger.entries).toHaveLength(1);
    expect(parsed.corrupt).toHaveLength(2);
  });

  it("未知 source 归到 quest-failed（旧数据也能读）", () => {
    const text = JSON.stringify({ version: 1, entries: [{ term: "甲", count: 1, at: 1, source: "legacy" }] });
    expect(parseGaps(text).ledger.entries[0]?.source).toBe("quest-failed");
  });

  it("空文本 → 空账，不算损坏", () => {
    expect(parseGaps(null)).toEqual({ ledger: emptyGaps(), corrupt: [] });
    expect(parseGaps("").corrupt).toEqual([]);
  });
});
