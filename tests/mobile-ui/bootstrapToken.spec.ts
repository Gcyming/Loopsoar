/**
 * 回归：原生壳里「怎么还要配对」。
 *
 * 现象：新装应用打开就是配对页，明明壳子已经带 token 了。
 * 根因是令牌只从 URL hash 读，而 hash 是**一次性**的：
 *   · App 一读到就 replaceState 抹掉；
 *   · WebView 恢复页面 / fragment 晚于文档加载时，hash 已经不在；
 *   · 新装用户 localStorage 还是空的 → 三处都没有 → 掉进配对页。
 *
 * 修法：令牌来源扩成 hash → 原生桥 → localStorage 三级，并且监听 hashchange。
 * 这条用例锁住优先级与"旧壳没有桥也不崩"。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { nativeToken, parseBootstrapToken, resolveBootstrapToken } from "../../packages/mobile-ui/src/state/pairing.js";

const TOKEN = "a3f9c1e7b24d56890acf31de72b84506f9d3a1c8e5b72401df6c8a93b2e50714";

describe("启动令牌解析", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { LoopsoarNative: undefined });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hash 里有就用 hash", () => {
    expect(parseBootstrapToken("#token=" + TOKEN)).toBe(TOKEN);
    expect(resolveBootstrapToken("#token=" + TOKEN, "stored")).toBe(TOKEN);
  });

  it("hash 没了就走原生桥（WebView 恢复页面的场景）", () => {
    (window as unknown as { LoopsoarNative?: { authToken: () => string } }).LoopsoarNative = {
      authToken: () => TOKEN,
    };
    expect(nativeToken()).toBe(TOKEN);
    expect(resolveBootstrapToken("", null)).toBe(TOKEN);
  });

  it("桥返回短串视为无效，回落到 localStorage", () => {
    (window as unknown as { LoopsoarNative?: { authToken: () => string } }).LoopsoarNative = {
      authToken: () => "short",
    };
    expect(nativeToken()).toBeNull();
    expect(resolveBootstrapToken("", "stored-token-value-32-chars-long-xx")).toBe(
      "stored-token-value-32-chars-long-xx",
    );
  });

  it("没有桥（旧壳 / 浏览器）不抛错", () => {
    expect(nativeToken()).toBeNull();
    expect(resolveBootstrapToken("", null)).toBeNull();
  });

  it("桥抛错等同于没有桥", () => {
    (window as unknown as { LoopsoarNative?: { authToken: () => string } }).LoopsoarNative = {
      authToken: () => {
        throw new Error("bridge gone");
      },
    };
    expect(nativeToken()).toBeNull();
  });
});
