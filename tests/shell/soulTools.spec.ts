/**
 * praxis_check：拿用户数据当外生裁判。
 *
 * 守护四件事：
 *   ① CSV / JSONL 都能解析（引号、逗号、列数不符的坏行会被跳过而不是抛错）；
 *   ② 结论列**从 features 里剔除**——否则规则读结论必然全对，整套退化成自证；
 *   ③ 结论列取值无法判定时，如实说"判不了"，不替用户猜成 false；
 *   ④ 规则跑在真数据上：错了要给反例行，对了也不能说"verified"以外的档位。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseDataset, rowsToCards, registerSoulTools } from "../../packages/shell/src/main/soulTools.ts";
import { createSoulLedgerStore } from "../../packages/shell/src/main/soulLedger.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";

describe("parseDataset", () => {
  it("CSV：表头 + 行；引号内的逗号不切分", () => {
    const { columns, rows, malformed } = parseDataset('city,tier,note\n上海,gold,"a,b"\n北京,silver,x');
    expect(columns).toEqual(["city", "tier", "note"]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ city: "上海", tier: "gold", note: "a,b" });
    expect(malformed).toBe(0);
  });

  it("CSV：列数不符的行计入 malformed 而不是塞进数据", () => {
    const { rows, malformed } = parseDataset("a,b\n1,2\n3\n4,5");
    expect(rows).toHaveLength(2);
    expect(malformed).toBe(1);
  });

  it("CSV：转义引号", () => {
    const { rows } = parseDataset('a\n"he said ""hi"""');
    expect(rows[0]?.a).toBe('he said "hi"');
  });

  it("JSONL：每行一个对象，列名取并集", () => {
    const { columns, rows } = parseDataset('{"a":1,"b":"x"}\n{"a":2,"c":true}');
    expect(columns.sort()).toEqual(["a", "b", "c"]);
    expect(rows[1]).toEqual({ a: "2", c: "true" });
  });

  it("空文件 / 全空白 → 空结果，不抛错", () => {
    expect(parseDataset("").rows).toEqual([]);
    expect(parseDataset("\n\n").columns).toEqual([]);
  });
});

describe("rowsToCards", () => {
  const rows = [
    { city: "上海", tier: "gold", result: "pass" },
    { city: "北京", tier: "gold", result: "fail" },
    { city: "上海", tier: "silver", result: "pass" },
  ];
  const opts = { target: "result", trueValues: ["pass"] };

  it("条件来自非目标列，expected 来自目标列", () => {
    const { cards } = rowsToCards(rows, opts);
    expect(cards).toHaveLength(3);
    expect(cards[0]?.expected).toBe(true);
    expect(cards[1]?.expected).toBe(false);
    expect(cards[0]?.features["is(city,上海)"]).toBe(true);
    expect(cards[0]?.features["is(tier,gold)"]).toBe(true);
  });

  it("留出样本：至少一行被标成 holdout（否则只能说 partial）", () => {
    const { cards } = rowsToCards(rows, opts);
    expect(cards.some((card) => card.holdout === true)).toBe(true);
  });

  it("同时写伪原子：同列其它取值记 false（否则规则永远无法被反驳）", () => {
    const { cards } = rowsToCards(rows, opts);
    // 第 1 行是上海/gold：同列其它值必须是 false，否则三值求值只会得到 unknown。
    expect(cards[0]?.features["is(city,北京)"]).toBe(false);
    expect(cards[0]?.features["is(tier,silver)"]).toBe(false);
  });

  it("结论列不出现在 features 里（否则规则读结论就自证了）", () => {
    const { cards } = rowsToCards(rows, opts);
    for (const card of cards) {
      expect(Object.keys(card.features).some((key) => key.includes("result"))).toBe(false);
    }
  });

  it("结论列无法判定的行被跳过并计数", () => {
    const { cards, skipped } = rowsToCards([{ a: "1", result: "也许" }, { a: "2", result: "pass" }], opts);
    expect(cards).toHaveLength(1);
    expect(skipped).toBe(1);
  });

  it("常见假值认成 false；无法判定不猜", () => {
    const { cards } = rowsToCards(
      [{ a: "1", result: "fail" }, { a: "2", result: "0" }, { a: "3", result: "是" }],
      { target: "result", trueValues: ["是"] },
    );
    expect(cards.map((c) => c.expected)).toEqual([false, false, true]);
  });
});

function makeRegistry(text: string) {
  const registry = new ToolRegistry();
  registerSoulTools(registry, async () => text);
  return registry;
}

/** 直接调工具定义（ToolRegistry 只做注册，执行入口是 execute）。 */
async function run(registry: ToolRegistry, params: Record<string, unknown>, sessionId = "s1") {
  const def = registry.get("praxis_check");
  if (!def) throw new Error("praxis_check 未注册");
  return def.execute({ sessionId, params } as never);
}

describe("praxis_check 工具", () => {
  const csv = ["city,tier,result", "上海,gold,pass", "北京,gold,fail", "上海,silver,pass", "上海,gold,pass"].join("\n");

  it("完全成立的规则 → verified，且明确标注判定方是解释器", async () => {
    const registry = makeRegistry(csv);
    // 「city=上海 → 通过」在 4 行里全对：3 行上海都 pass，1 行北京 fail。
    // 这条能成立，恰恰因为伪原子让「北京那行」被判成 false 而不是 unknown。
    const result = await run(registry, { path: "d.csv", rule: "is(city,上海)", target: "result" });
    expect(result.content).toContain("用户亲手给的观测");
    expect(result.content).toContain("在 4 行上求值");
    expect(result.content).toContain("命中 4 / 反驳 0");
    expect(result.content).toContain("verified");
    expect(result.ok).toBe(true);
  });

  it("被反驳的规则给反例行（不是只给一句「不成立」）", async () => {
    const registry = makeRegistry(csv);
    const result = await run(registry, { path: "d.csv", rule: "is(tier,gold)", target: "result" });
    expect(result.ok).toBe(false);
    expect(result.content).toContain("反例行");
  });

  it("语法非法 → 明确说语法不合法，不猜语义", async () => {
    const registry = makeRegistry(csv);
    const result = await run(registry, { path: "d.csv", rule: "is(tier", target: "result" });
    expect(result.content).toContain("语法不合法");
  });

  it("结论列不在表头 → 列出现有列，不静默失败", async () => {
    const registry = makeRegistry(csv);
    const result = await run(registry, { path: "d.csv", rule: "is(city,上海)", target: "nope" });
    expect(result.content).toContain("不在表头");
    expect(result.content).toContain("city");
  });

  it("读不到文件 → 可读错误（不抛异常）", async () => {
    const registry = new ToolRegistry();
    registerSoulTools(registry, async () => {
      throw new Error("ENOENT");
    });
    const result = await run(registry, { path: "x.csv", rule: "true", target: "result" });
    expect(result.content).toContain("读不到数据文件");
  });

  it("kind=page：从网页表格取数，并标明「页面声称」权重更低", async () => {
    const registry = new ToolRegistry();
    registerSoulTools(registry, {
      readFile: async () => "",
      readPageTable: async () => csv,
    });
    const result = await run(registry, { kind: "page", rule: "is(city,上海)", target: "result" });
    expect(result.content).toContain("当前网页表格");
    expect(result.content).toContain("页面声称");
  });

  it("kind=page 但页面没有表 → 明确说没有，不伪造数据", async () => {
    const registry = new ToolRegistry();
    registerSoulTools(registry, { readFile: async () => "", readPageTable: async () => null });
    const result = await run(registry, { kind: "page", rule: "is(a,1)", target: "result" });
    expect(result.ok).toBe(false);
    expect(result.content).toContain("没有可解析的表格");
  });

  it("登记反预测后，下一轮自动结算并给出命中结论", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "soul-e2e-"));
    const ledger = createSoulLedgerStore({ dataDir: dir, now: () => 1 });
    const registry = new ToolRegistry();
    registerSoulTools(registry, { readFile: async () => csv, ledger });

    // 第一轮：质疑"数据有问题"，反预测 is(tier,silver) 会成立
    await run(registry, {
      path: "d.csv",
      rule: "is(city,上海)",
      target: "result",
      doubt: { counterRule: "is(tier,silver)", expectCounter: true },
    });
    expect(ledger.pending()).toHaveLength(1);

    // 第二轮：同一 target 再验一次，反预测被结算
    const second = await run(registry, { path: "d.csv", rule: "is(city,上海)", target: "result" });
    expect(second.content).toContain("反预测已结算");
    expect(ledger.pending()).toHaveLength(0);
    expect(ledger.state().doubts).toHaveLength(1);
  });

  it("同一规则第二次验：结果里带上历史（这条以前被打过脸）", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "soul-hist-"));
    const ledger = createSoulLedgerStore({ dataDir: dir, now: () => 1 });
    const registry = new ToolRegistry();
    registerSoulTools(registry, { readFile: async () => csv, ledger });
    await run(registry, { path: "d.csv", rule: "is(tier,gold)", target: "result" });
    const second = await run(registry, { path: "d.csv", rule: "is(tier,gold)", target: "result" });
    expect(second.content).toContain("历史");
  });

  it("mine=true：只给候选，不做判定，并明确「相关 ≠ 已验证」", async () => {
    // 每组至少 2 行才有统计意义：4 行数据里北京只有 1 行，会被当噪声丢掉。
    const bigger = ["city,result", "上海,pass", "上海,pass", "北京,fail", "北京,fail", "上海,pass", "北京,fail"].join("\n");
    const registry = makeRegistry(bigger);
    const result = await run(registry, { path: "d.csv", target: "result", mine: true });
    expect(result.content).toContain("候选");
    expect(result.content).toContain("相关 ≠ 因果 ≠ 已验证");
    expect(result.content).toContain("is(city,上海)");
    expect(result.content).toContain("通过率");
    // 只给候选时不应出现"命中/反驳"这种判定措辞
    expect(result.content).not.toContain("反驳 ");
  });

  it("mine=true 不需要给 rule（它是「从哪下手」的入口，不是验证）", async () => {
    const bigger = ["city,result", "上海,pass", "上海,pass", "北京,fail", "北京,fail"].join("\n");
    const registry = makeRegistry(bigger);
    const result = await run(registry, { path: "d.csv", target: "result", mine: true });
    expect(result.ok).toBe(true);
    expect(result.content).toContain("候选");
    expect(result.content).not.toContain("至少给一条 rule");
  });

  it("不给 rule 也不 mine → 明确报错（没东西可验）", async () => {
    const registry = makeRegistry(csv);
    const result = await run(registry, { path: "d.csv", target: "result" });
    expect(result.ok).toBe(false);
    expect(result.content).toContain("至少给一条 rule");
  });

  it("跨数据集分歧：同一条规则在 A 成立、B 不成立 → 说明「不普适」", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "soul-div-"));
    const ledger = createSoulLedgerStore({ dataDir: dir, now: () => 1 });
    const registry = new ToolRegistry();
    const csvA = "city,result\n上海,pass\n上海,pass\n北京,fail\n北京,fail";
    const csvB = "city,result\n上海,fail\n上海,fail\n北京,pass\n北京,pass";
    let current = csvA;
    registerSoulTools(registry, { readFile: async () => current, ledger });

    await run(registry, { path: "a.csv", rule: "is(city,上海)", target: "result", dataset: "A" });
    current = csvB;
    const second = await run(registry, { path: "b.csv", rule: "is(city,上海)", target: "result", dataset: "B" });
    expect(second.content).toContain("跨数据集不一致");
    expect(second.content).toContain("规则不普适");
  });

  it("多条规则一次验（rules 数组）", async () => {
    const registry = makeRegistry(csv);
    const result = await run(registry, { path: "d.csv", rule: "is(city,上海)", target: "result", rules: ["is(tier,silver)"] });
    expect(result.content).toContain("is(city,上海)");
    expect(result.content).toContain("is(tier,silver)");
  });
});
