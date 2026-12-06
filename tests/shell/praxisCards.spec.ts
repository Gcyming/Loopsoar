/**
 * praxis 卡片交接：从"只在内存"升级为"落盘但会过期"。
 *
 * 两条用例守的是同一件事的两面：
 *   · 重启后还记得（否则每次重启都要重跑 praxis_check，外生判定变成一次性）
 *   · 过期后必须忘掉（否则会拿旧卡判分——那比不说更糟）
 */
import { afterEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PRAXIS_CARD_TTL_MS,
  __resetPraxisCardsForTests,
  createPraxisCardsStore,
  praxisCardsStore,
  readPraxisCards,
  recordPraxisCards,
} from "../../packages/shell/src/main/praxisCards.ts";
import type { PraxisCard } from "../../packages/core/src/soul/praxis.ts";

const card = (id: string): PraxisCard => ({
  id,
  subject: "eagle",
  features: { "is(eagle,bird)": true },
  expected: true,
  source: "external_observation",
});

afterEach(() => {
  __resetPraxisCardsForTests();
});

describe("内存态（无 file）", () => {
  it("没有卡 → undefined（不是空配置：调用方据此不注入）", () => {
    expect(createPraxisCardsStore().read()).toBeUndefined();
  });

  it("登记后有卡，带来源与写入时刻", () => {
    const store = createPraxisCardsStore({ now: () => 100 });
    store.record([card("a")], "file:sales.csv");
    expect(store.read()?.cards).toHaveLength(1);
    expect(store.read()?.origin).toBe("file:sales.csv");
    expect(store.recordedAt()).toBe(100);
  });

  it("空卡会清掉旧卡（不能继续拿过期观测判分）", () => {
    const store = createPraxisCardsStore();
    store.record([card("a")], "file:x");
    store.record([], "file:y");
    expect(store.read()).toBeUndefined();
  });

  it("登记的是副本（调用方之后改数组不影响已登记的卡）", () => {
    const store = createPraxisCardsStore();
    const live = [card("a")];
    store.record(live, "file:x");
    live.push(card("b"));
    expect(store.read()?.cards).toHaveLength(1);
  });
});

describe("落盘（有 file）", () => {
  const dir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-praxis-"));

  it("重启后还记得（这是这次修的核心）", () => {
    const file = path.join(dir(), "praxis-cards.json");
    createPraxisCardsStore({ file, now: () => 1_000 }).record([card("a")], "file:x");
    // 新实例 = 模拟重启：只有磁盘上那份
    const after = createPraxisCardsStore({ file, now: () => 2_000 });
    expect(after.read()?.cards).toHaveLength(1);
    expect(after.read()?.origin).toBe("file:x");
  });

  it("超过 TTL 就忘掉（宁可沉默，不可用过期证据判分）", () => {
    const file = path.join(dir(), "praxis-cards.json");
    createPraxisCardsStore({ file, now: () => 0 }).record([card("a")], "file:x");
    const stale = createPraxisCardsStore({ file, now: () => PRAXIS_CARD_TTL_MS + 1 });
    expect(stale.read()).toBeUndefined();
  });

  it("坏 JSON 当没有（诊断旁路不能成为故障源）", () => {
    const file = path.join(dir(), "praxis-cards.json");
    fs.writeFileSync(file, "{坏掉", "utf8");
    expect(createPraxisCardsStore({ file }).read()).toBeUndefined();
  });

  it("空卡会把磁盘上的也删掉（不留幽灵）", () => {
    const file = path.join(dir(), "praxis-cards.json");
    const store = createPraxisCardsStore({ file, now: () => 1 });
    store.record([card("a")], "file:x");
    expect(fs.existsSync(file)).toBe(true);
    store.record([], "file:y");
    expect(fs.existsSync(file)).toBe(false);
  });

  it("目录不存在也能写（第一次运行）", () => {
    const file = path.join(dir(), "deep", "nested", "praxis-cards.json");
    createPraxisCardsStore({ file, now: () => 1 }).record([card("a")], "file:x");
    expect(fs.existsSync(file)).toBe(true);
  });
});

describe("进程级默认实例", () => {
  it("recordPraxisCards / readPraxisCards 走同一份（组合根用）", () => {
    recordPraxisCards([card("a")], "file:x");
    expect(readPraxisCards()?.cards).toHaveLength(1);
    expect(praxisCardsStore()).toBe(praxisCardsStore());
  });
});
