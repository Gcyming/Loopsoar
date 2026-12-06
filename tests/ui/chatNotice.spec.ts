/**
 * 旁注（细提示）：不占气泡、连续同文合并、完整说明走 hint。
 *
 * 守护的是用户看到的那一眼：器魂判断/压缩提示以前被渲染成带头像的"回复"，
 * 看起来像 Loopsoar 在自言自语；现在它是一行旁注。
 */
import { describe, expect, it } from "vitest";
import { appendNotice, shouldShowNotice, type ChatMessage } from "../../packages/ui/src/chatStreamState.ts";
import { SOUL_MODE_LABEL, shortExplain } from "../../packages/core/src/soul/decide.ts";

const assistant: ChatMessage = { id: "a1", role: "assistant", text: "回答", status: "done" };

describe("appendNotice", () => {
  it("追加一条 system 旁注，保留完整说明作 hint", () => {
    const next = appendNotice([assistant], { id: "n1", text: "寒暄 · 不改动工具面", hint: "【companion】这是招呼", now: 5 });
    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({ id: "n1", role: "system", text: "寒暄 · 不改动工具面", hint: "【companion】这是招呼", createdAt: 5 });
  });

  it("连续同文合并为一条（不刷屏）", () => {
    const once = appendNotice([], { id: "n1", text: "同一句" });
    const twice = appendNotice(once, { id: "n2", text: "同一句" });
    expect(twice).toHaveLength(1);
    expect(twice[0]?.id).toBe("n1");
  });

  it("同文但 hint 更具体：就地刷新 hint，不新增行", () => {
    const once = appendNotice([], { id: "n1", text: "同一句" });
    const twice = appendNotice(once, { id: "n2", text: "同一句", hint: "更具体" });
    expect(twice).toHaveLength(1);
    expect(twice[0]?.hint).toBe("更具体");
  });

  it("正在生成的助手消息之前插入（旁注属于这一轮的开头，不是回复的尾巴）", () => {
    const streaming: ChatMessage = { id: "a-live", role: "assistant", text: "", status: "streaming" };
    const next = appendNotice([assistant, streaming], { id: "n1", text: "代劳 · 开 2 路" });
    expect(next.map((m) => m.id)).toEqual(["a1", "n1", "a-live"]);
  });

  it("同一轮内重复旁注：合并到那一条，不重复插", () => {
    const streaming: ChatMessage = { id: "a-live", role: "assistant", text: "", status: "streaming" };
    const once = appendNotice([streaming], { id: "n1", text: "同一句" });
    const twice = appendNotice(once, { id: "n2", text: "同一句" });
    expect(twice).toHaveLength(2);
    expect(twice[0]?.id).toBe("n1");
  });

  it("中间隔了助手消息 → 不合并（两轮各留一条）", () => {
    const first = appendNotice([], { id: "n1", text: "同一句" });
    const withReply = [...first, assistant];
    const next = appendNotice(withReply, { id: "n2", text: "同一句" });
    expect(next).toHaveLength(3);
  });

  it("空文本不产生空行", () => {
    const messages = [assistant];
    expect(appendNotice(messages, { id: "n1", text: "   " })).toBe(messages);
  });

  it("首尾空白被裁掉（IPC 传来的内容不可信）", () => {
    const next = appendNotice([], { id: "n1", text: "  有内容  " });
    expect(next[0]?.text).toBe("有内容");
  });
});

describe("shouldShowNotice", () => {
  it("有 note 且不 quiet → 显示", () => {
    expect(shouldShowNotice({ note: "代劳 · 开 2 路" })).toBe(true);
  });

  it("器魂标记 quiet（没改动工具面）→ 不显示（事件日志里仍有）", () => {
    expect(shouldShowNotice({ note: "寒暄 · 不改动工具面", soul: { quiet: true } })).toBe(false);
  });

  it("没有 note → 不显示（纯数据事件，例如只有 context 占用）", () => {
    expect(shouldShowNotice({})).toBe(false);
    expect(shouldShowNotice({ note: "   " })).toBe(false);
    expect(shouldShowNotice(null)).toBe(false);
  });

  it("quiet 只认布尔真值：quiet:false 仍显示", () => {
    expect(shouldShowNotice({ note: "压缩完成", soul: { quiet: false } })).toBe(true);
  });
});

describe("shortExplain", () => {
  const base = { acceptance: null, acceptanceNote: "", confidence: 0.8, reason: "这是招呼，不需要动器。", basis: "rules" as const };

  it("不动器模式：只给一行标签，不摊开理由与工具", () => {
    const text = shortExplain({ ...base, mode: "companion", stages: [] });
    expect(text).toBe("寒暄 · 不改动工具面");
    expect(text).not.toContain("不需要动器");
  });

  it("开阶段：给出路数而不是工具清单", () => {
    const text = shortExplain({ ...base, mode: "delegate", stages: ["write", "verify"] as never });
    expect(text).toBe("代劳 · 开 2 路");
  });

  it("四种模式都有中文短名", () => {
    expect(Object.values(SOUL_MODE_LABEL)).toEqual(["寒暄", "代劳", "求索", "自省"]);
  });
});
