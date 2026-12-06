/**
 * 缺口账本落盘：坏文件改名、读失败 fail-open、写失败不抛。
 *
 * 与成长账同一套纪律——**账本坏了是遗憾，打断对话是事故**。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createSoulGapsStore, soulGapsWiring } from "../../packages/shell/src/main/soulGapsStore.ts";

let dir = "";

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-gaps-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("createSoulGapsStore", () => {
  it("记一条 → 落盘 → 新实例读回来（重启不失忆）", () => {
    const first = createSoulGapsStore({ dataDir: dir, now: () => 1 });
    first.note({ term: "萤火虫", source: "quest-failed" });
    const second = createSoulGapsStore({ dataDir: dir });
    expect(second.ledger().entries).toHaveLength(1);
    expect(second.ledger().entries[0]?.term).toBe("萤火虫");
  });

  it("查到后关闭 → 落盘里也没了", () => {
    const store = createSoulGapsStore({ dataDir: dir });
    store.note({ term: "萤火虫", source: "quest-failed" });
    store.close("萤火虫");
    expect(createSoulGapsStore({ dataDir: dir }).ledger().entries).toEqual([]);
  });

  it("坏 JSON → 改名保留现场 + 空账启动（不抛）", () => {
    const file = path.join(dir, "soul-gaps.json");
    fs.writeFileSync(file, "{坏掉的内容", "utf8");
    const store = createSoulGapsStore({ dataDir: dir, now: () => 42 });
    expect(store.ledger().entries).toEqual([]);
    expect(store.corrupt().length).toBeGreaterThan(0);
    const backups = fs.readdirSync(dir).filter((name) => name.includes(".corrupt-"));
    expect(backups).toHaveLength(1);
  });

  it("目录不可写 → 记录仍生效（内存态可用），只是没落盘", () => {
    const store = createSoulGapsStore({ dataDir: path.join(dir, "nope", "deep") });
    store.note({ term: "甲", source: "quest-failed" });
    // 内存里能读到（本次进程内仍工作）
    expect(store.ledger().entries).toHaveLength(1);
  });

  it("gaps() 返回 planQueries 能吃的形状", () => {
    const store = createSoulGapsStore({ dataDir: dir });
    store.note({ term: "萤火虫", source: "quest-failed" });
    expect(store.gaps().unknown_terms?.[0]).toMatchObject({ term: "萤火虫", count: 1 });
  });
});

describe("soulGapsWiring", () => {
  it("answered → 关闭；not-found → 累积；rejected → 累积", () => {
    const store = createSoulGapsStore({ dataDir: dir });
    const wiring = soulGapsWiring(store);

    wiring.onSoulQuestOutcome({ terms: ["甲"], outcome: "not-found" });
    expect(store.ledger().entries[0]).toMatchObject({ term: "甲", count: 1 });

    wiring.onSoulQuestOutcome({ terms: ["甲"], outcome: "rejected" });
    expect(store.ledger().entries[0]).toMatchObject({ term: "甲", count: 2, source: "answer-rejected" });

    wiring.onSoulQuestOutcome({ terms: ["甲"], outcome: "answered" });
    expect(store.ledger().entries).toEqual([]);
  });

  it("getSoulGaps 读到的是最新状态（不是启动时快照）", () => {
    const store = createSoulGapsStore({ dataDir: dir });
    const wiring = soulGapsWiring(store);
    expect(wiring.getSoulGaps().unknown_terms ?? []).toEqual([]);
    store.note({ term: "乙", source: "quest-failed" });
    expect(wiring.getSoulGaps().unknown_terms?.[0]?.term).toBe("乙");
  });
});
