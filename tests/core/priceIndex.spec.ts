/**
 * 免费判定以官方定价目录（models.dev 快照）为准。
 *
 * 实测依据：opencode 395 条 vs 官方目录 391 条 ——
 *   名字说免费但官方收费：0 条；
 *   名字没写却官方免费：10 条（big-pickle / sensenova/deepseek-v4-pro / agnes-2.5-flash …）。
 * 所以只靠名字会漏判，必须优先用官方 cost。
 */
import { describe, expect, it } from "vitest";
import { buildPriceIndex, resolveFree } from "../../packages/core/src/externalCli/models.ts";

const catalog = {
  opencode: {
    models: {
      "big-pickle": { cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 } },
      "paid-model": { cost: { input: 3, output: 15 } },
    },
  },
  agnes: { models: { "agnes-2.5-flash": { cost: { input: 0, output: 0 } } } },
};

describe("官方定价索引", () => {
  it("区分全部键与免费键", () => {
    const index = buildPriceIndex(catalog);
    expect(index.allKeys.size).toBe(3);
    expect(index.freeKeys.has("opencode/big-pickle")).toBe(true);
    expect(index.freeKeys.has("opencode/paid-model")).toBe(false);
  });

  it("名字没写 free 也按官方判定为免费", () => {
    const index = buildPriceIndex(catalog);
    expect(resolveFree("opencode/big-pickle", "Big Pickle", index)).toBe(true);
    expect(resolveFree("agnes/agnes-2.5-flash", "agnes-2.5-flash", index)).toBe(true);
  });

  it("官方说收费就不信名字（防「试用」误判）", () => {
    const index = buildPriceIndex(catalog);
    expect(resolveFree("opencode/paid-model", "paid-model free trial", index)).toBe(false);
  });

  it("官方目录没有这条时退回名字判定", () => {
    const index = buildPriceIndex(catalog);
    expect(resolveFree("x/unknown-free", "Unknown Free", index)).toBe(true);
    expect(resolveFree("x/unknown", "Unknown", index)).toBe(false);
    expect(resolveFree("x/whatever-free", "Whatever Free", null)).toBe(true);
  });
});
