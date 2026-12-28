/**
 * vibecoding 会话标签名：空白标签页必须显示所属会话名，而不是恒定的「新建标签页」。
 *
 * 回归对象（用户 2026-12-13 反馈）：顶栏标签一直显示默认名，看不出是哪条会话。
 */
import { describe, expect, it } from "vitest";
import { withSessionTabTitles } from "../../packages/ui/src/sessionTabTitles.ts";
import type { TabState } from "../../packages/ui/src/types.ts";

function tab(over: Partial<TabState> = {}): TabState {
  return {
    id: "t1",
    url: "",
    title: "新标签页",
    active: false,
    canBack: false,
    canForward: false,
    ...over,
  };
}

describe("会话标签名注入", () => {
  it("空白标签绑定会话后显示会话名", () => {
    const tabs = [tab({ id: "t1", sessionId: "s1" })];
    const out = withSessionTabTitles(
      tabs,
      (item) => item.sessionId,
      (id) => (id === "s1" ? "帮我总结当前网页" : undefined),
    );
    expect(out[0].sessionTitle).toBe("帮我总结当前网页");
    expect(out[0].title).toBe("帮我总结当前网页");
    expect(out[0].url).toBe("");
  });

  it("有 URL 的网页标签保持原网页标题（会话名不得顶掉）", () => {
    const tabs = [tab({ id: "t1", url: "https://example.com/", title: "Example Domain" })];
    const out = withSessionTabTitles(
      tabs,
      () => "s1",
      () => "会话名",
    );
    expect(out[0].title).toBe("Example Domain");
    expect(out[0].sessionTitle).toBeUndefined();
  });

  it("管理页标签保持页面名", () => {
    const tabs = [tab({ id: "t1", title: "历史记录", pageKind: "history" })];
    const out = withSessionTabTitles(tabs, () => "s1", () => "会话名");
    expect(out[0].title).toBe("历史记录");
    expect(out[0].sessionTitle).toBeUndefined();
  });

  it("Agent 绑定标签不被会话名覆盖（语义是页面不是对话）", () => {
    const tabs = [tab({ id: "t1", agentBound: true })];
    const out = withSessionTabTitles(tabs, () => "s1", () => "会话名");
    expect(out[0].sessionTitle).toBeUndefined();
  });

  it("未绑定会话 / 会话无标题时保持默认「新建标签页」", () => {
    const unbound = withSessionTabTitles([tab()], () => undefined, () => "会话名");
    expect(unbound[0].sessionTitle).toBeUndefined();
    expect(unbound[0].title).toBe("新标签页");

    const blankTitle = withSessionTabTitles([tab()], () => "s1", () => "   ");
    expect(blankTitle[0].sessionTitle).toBeUndefined();
    expect(blankTitle[0].title).toBe("新标签页");
  });

  it("标题未变化时返回同一引用（避免标签条每帧重渲染）", () => {
    const tabs = [tab({ id: "t1", title: "会话名", sessionTitle: "会话名" })];
    const out = withSessionTabTitles(tabs, () => "s1", () => "会话名");
    expect(out).toBe(tabs);
  });

  it("多个标签各自显示自己的会话名", () => {
    const tabs = [
      tab({ id: "t1", sessionId: "s1" }),
      tab({ id: "t2", sessionId: "s2" }),
      tab({ id: "t3", url: "https://a.example/", title: "A" }),
    ];
    const out = withSessionTabTitles(
      tabs,
      (item) => item.sessionId,
      (id) => (id === "s1" ? "第一条会话" : id === "s2" ? "第二条会话" : undefined),
    );
    expect(out.map((item) => item.sessionTitle)).toEqual(["第一条会话", "第二条会话", undefined]);
    expect(out[2].title).toBe("A");
  });
});
