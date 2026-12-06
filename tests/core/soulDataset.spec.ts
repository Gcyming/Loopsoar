/**
 * 脏数据解析 + 器魂状态域。
 *
 * 解析层每条规则都对应一个会**静默出错**的真实故障：
 *   · BOM：列名多一个不可见字符 → 用户写的 target"找不到"；
 *   · 分隔符：分号/制表符导出按逗号切 → 只有一列；
 *   · 空行：Excel 尾部空行被当数据 → 结论列判不出，全进 skipped；
 *   · 千分位：字符串比较让 1200 < 999。
 * 静默错比报错更危险，所以这里既测"修正了"，也测"修正被说出来"。
 */
import { describe, expect, it } from "vitest";
import { decodeText, detectDelimiter, isBlankRow, normalizeNumberCell, stripBom } from "../../packages/core/src/soul/dataset.ts";
import { parseDataset } from "../../packages/shell/src/main/soulTools.ts";
import { registerSoulDomain } from "../../packages/shell/src/main/domains/soul.ts";
import { __resetHandlerRegistryForTests, getHandlerRegistry } from "../../packages/shell/src/main/trustedIpc.ts";
import { createSoulLedgerStore } from "../../packages/shell/src/main/soulLedger.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

describe("decodeText", () => {
  it("UTF-8 带 BOM：识别并剥掉", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("city,result")]);
    const result = decodeText(bytes);
    expect(result.text).toBe("city,result");
    expect(result.encoding).toBe("utf-8-bom");
  });

  it("UTF-8 无 BOM：原样", () => {
    const result = decodeText(new TextEncoder().encode("city,result"));
    expect(result).toMatchObject({ text: "city,result", encoding: "utf-8", fallback: false });
  });

  it("GBK 字节回退成功（不静默变乱码）", () => {
    // "城市" 的 GBK 编码
    const gbk = new Uint8Array([0xb3, 0xc7, 0xca, 0xd0]);
    const result = decodeText(gbk);
    expect(result.encoding).toBe("gbk");
    expect(result.fallback).toBe(true);
    expect(result.text).toBe("城市");
  });

  it("stripBom 处理字符串形态", () => {
    expect(stripBom("\uFEFFcity")).toBe("city");
    expect(stripBom("city")).toBe("city");
  });
});

describe("detectDelimiter", () => {
  it("逗号 / 分号 / 制表符都认得", () => {
    expect(detectDelimiter("a,b,c")).toBe(",");
    expect(detectDelimiter("a;b;c")).toBe(";");
    expect(detectDelimiter("a\tb\tc")).toBe("\t");
  });

  it("没有分隔符时退回逗号（不猜）", () => {
    expect(detectDelimiter("single")).toBe(",");
  });
});

describe("normalizeNumberCell", () => {
  it("千分位去掉（否则字符串比较会让 1200 < 999）", () => {
    expect(normalizeNumberCell("1,200")).toBe("1200");
    expect(normalizeNumberCell("1,234,567.89")).toBe("1234567.89");
  });

  it("欧式小数点/千分位", () => {
    expect(normalizeNumberCell("1.234.567,89")).toBe("1234567.89");
  });

  it("货币符号与「元」后缀", () => {
    expect(normalizeNumberCell("¥1200")).toBe("1200");
    expect(normalizeNumberCell("1200元")).toBe("1200");
  });

  it("不确定的不猜（12个月 原样保留）", () => {
    expect(normalizeNumberCell("12个月")).toBe("12个月");
    expect(normalizeNumberCell("")).toBe("");
  });
});

describe("isBlankRow", () => {
  it("全空 / 只有空白才算空行", () => {
    expect(isBlankRow(["", " ", ""])).toBe(true);
    expect(isBlankRow(["", "x"])).toBe(false);
  });
});

describe("parseDataset（脏数据）", () => {
  it("BOM 不参与列名（否则用户按看得见的表头写 target 会找不到）", () => {
    const result = parseDataset("\uFEFFcity,result\n上海,pass");
    expect(result.columns).toEqual(["city", "result"]);
    expect(result.notes.some((n) => n.includes("BOM"))).toBe(true);
  });

  it("分号分隔能解析，并在 notes 里说明", () => {
    const result = parseDataset("city;result\n上海;pass\n北京;fail");
    expect(result.columns).toEqual(["city", "result"]);
    expect(result.rows).toHaveLength(2);
    expect(result.notes.some((n) => n.includes("分隔符") || n.includes(";"))).toBe(true);
  });

  it("空行被跳过并计数（Excel 尾部逗号行不会污染统计）", () => {
    const result = parseDataset("city,result\n上海,pass\n,\n北京,fail");
    expect(result.rows).toHaveLength(2);
    expect(result.blankRows).toBe(1);
    expect(result.notes.some((n) => n.includes("空行"))).toBe(true);
  });

  it("千分位在解析阶段就归一（下游比较才是对的）", () => {
    const result = parseDataset("amount,result\n\"1,200\",pass");
    expect(result.rows[0]?.amount).toBe("1200");
  });

  it("JSONL 不受分隔符影响", () => {
    const result = parseDataset('{"a":"1","b":"x"}\n{"a":"2","b":"y"}');
    expect(result.columns.sort()).toEqual(["a", "b"]);
    expect(result.delimiter).toBe("jsonl");
  });
});

describe("soul 域", () => {
  /**
   * 走真实的 handleTrusted（含契约校验与重复注册检测），不 mock 掉它——
   * 校验被 mock 掉时，"通道没注册进 manifest"这类问题就测不出来。
   */
  async function readState(deps: { soulLedger?: ReturnType<typeof createSoulLedgerStore> }, payload: unknown): Promise<unknown> {
    __resetHandlerRegistryForTests();
    registerSoulDomain({ ...deps, audit: () => undefined, ipc: { handle: () => undefined } } as never);
    const entry = getHandlerRegistry().get("soul:state");
    if (!entry) throw new Error("soul:state 未注册");
    // handler 是 handleTrusted 包出来的 (event, payload) => Promise；
    // 用可信帧来源调用，顺便把"校验链真的在跑"也覆盖到。
    return (entry.handler as unknown as (event: unknown, payload: unknown) => unknown)(
      { senderFrame: { url: "loopsoar://app/index.html" } },
      payload,
    );
  }

  it("未装配账本时返回可读失败（不是空对象）", async () => {
    const result = (await readState({}, {})) as { ok: boolean; reason?: string };
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("未装配");
  });

  it("有账本时回传规则与 insight（样本不足为 null）", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "soul-domain-"));
    const result = (await readState({ soulLedger: createSoulLedgerStore({ dataDir: dir, now: () => 1 }) }, { limit: 10 })) as {
      ok: boolean;
      insight: number | null;
      rules: unknown[];
      doubtCount: number;
    };
    expect(result.ok).toBe(true);
    expect(result.insight).toBeNull();
    expect(result.doubtCount).toBe(0);
    expect(result.rules).toEqual([]);
  });
});
