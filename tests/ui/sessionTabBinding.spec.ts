/**
 * 会话标签名 = 会话名（用户 m04134）的绑定层回归。
 *
 * 现象：vibecoding 模式下标签名恒为「新建标签页」，切会话也不变。
 * 根因：tabSessionRef（Map）从来没有在「打开已有会话」这条路径上被写过；且即使写了，
 * ref 的变更不会触发重渲染，标签条读到的永远是旧映射。这里钉住修复后的两个契约：
 *   ① bindTabSession 只在真的需要时才写，并明确告诉调用方「要不要重渲染」；
 *   ② 草稿态（没有会话）绝不清除既有绑定 —— 否则新建标签页的空档会把名字抹掉。
 */
import { describe, expect, it } from "vitest";
import { bindTabSession } from "../../packages/ui/src/useSessionTabBinding.ts";
import { withSessionTabTitles } from "../../packages/ui/src/sessionTabTitles.ts";
import type { TabState } from "../../packages/ui/src/types.ts";

function tab(overrides: Partial<TabState> = {}): TabState {
  return { id: "t1", title: "新标签页", url: "", active: true, ...overrides } as TabState;
}

describe("bindTabSession", () => {
  it("首次绑定：写入并告知调用方需要重渲染", () => {
    const map = new Map<string, string>();
    expect(bindTabSession(map, "t1", "s1")).toBe(true);
    expect(map.get("t1")).toBe("s1");
  });

  it("已一致：不重复写，也不制造无意义的重渲染", () => {
    const map = new Map([["t1", "s1"]]);
    expect(bindTabSession(map, "t1", "s1")).toBe(false);
    expect(map.get("t1")).toBe("s1");
  });

  it("切到另一个标签的会话：覆盖旧绑定", () => {
    const map = new Map([["t1", "s1"]]);
    expect(bindTabSession(map, "t1", "s2")).toBe(true);
    expect(map.get("t1")).toBe("s2");
  });

  it("草稿态（没有会话 / 没有活动标签）：什么都不做，绝不清除旧绑定", () => {
    const map = new Map([["t1", "s1"]]);
    expect(bindTabSession(map, "t1", "")).toBe(false);
    expect(bindTabSession(map, "", "s1")).toBe(false);
    expect(map.get("t1")).toBe("s1");
  });

  it("同一次拖放/重渲染重复调用是幂等的", () => {
    const map = new Map<string, string>();
    bindTabSession(map, "t1", "s1");
    bindTabSession(map, "t1", "s1");
    bindTabSession(map, "t1", "s1");
    expect([...map.entries()]).toEqual([["t1", "s1"]]);
  });
});

describe("绑定 → 标签名的端到端语义", () => {
  const sessions = [{ id: "s1", title: "编辑会话A" }] as never;

  it("绑定写入后，空白标签的标题变成会话名", () => {
    const map = new Map<string, string>();
    bindTabSession(map, "t1", "s1");
    const out = withSessionTabTitles(
      [tab()],
      (tabId) => map.get(tabId),
      (sessionId) => (sessions as { id: string; title: string }[]).find((item) => item.id === sessionId)?.title,
    );
    expect(out[0]!.title).toBe("编辑会话A");
  });

  it("没绑定（仍是草稿）时保留「新标签页」，不会显示成空标题", () => {
    const map = new Map<string, string>();
    const out = withSessionTabTitles([tab()], (tabId) => map.get(tabId), () => "编辑会话A");
    expect(out[0]!.title).toBe("新标签页");
  });

  it("已经有 URL 的网页标签不被会话名顶掉（网页标题是权威显示名）", () => {
    const map = new Map([["t1", "s1"]]);
    const out = withSessionTabTitles(
      [tab({ url: "https://example.com/", title: "Example Domain" })],
      (tabId) => map.get(tabId),
      () => "编辑会话A",
    );
    expect(out[0]!.title).toBe("Example Domain");
  });
});
