/**
 * 审批卡停靠：卡片必须渲染在滚动流**之外**。
 *
 * 回归背景（用户实机反馈）：审批卡原来渲染在 .chat-stream 的最前面（消息之前）。
 * 用户在看最新回复时滚到底部，卡片被推到几百屏之外——表现就是"权限窗口出现在
 * 第一次出现的位置，之后再也不动"。审批有时效（宿主 5 分钟超时按拒绝结算），
 * 用户看不见就等于自动拒绝。
 *
 * 这条测试是静态的（不渲染 DOM）：断言审批卡与提问卡都挂在 .chat-dock 里，
 * 且 .chat-stream 内不再出现 ApprovalCard。便宜，但能挡住"又被挪回去"。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const REPO = path.resolve(__dirname, "../..");
const PAGE = path.join(REPO, "packages/mobile-ui/src/pages/ChatPage.tsx");

function read(): string {
  return fs.readFileSync(PAGE, "utf8");
}

describe("审批卡停靠", () => {
  it("审批卡与提问卡都在 chat-dock 里", () => {
    const text = read();
    const dockStart = text.indexOf('className="chat-dock"');
    expect(dockStart).toBeGreaterThan(0);
    const approvalAt = text.indexOf("<ApprovalCard");
    const askAt = text.indexOf("<AskCard");
    expect(approvalAt).toBeGreaterThan(dockStart);
    expect(askAt).toBeGreaterThan(dockStart);
  });

  it("滚动流里不再有审批卡（chat-stream 区块内不出现 ApprovalCard）", () => {
    const text = read();
    const streamStart = text.indexOf('className="chat-stream"');
    const streamEnd = text.indexOf("</div>", text.indexOf("<div ref={bottomRef}"));
    expect(streamStart).toBeGreaterThan(0);
    expect(streamEnd).toBeGreaterThan(streamStart);
    const streamBlock = text.slice(streamStart, streamEnd);
    expect(streamBlock).not.toContain("<ApprovalCard");
    expect(streamBlock).not.toContain("<AskCard");
  });

  it("停靠区在输入框之前（视觉上贴着输入框）", () => {
    const text = read();
    expect(text.indexOf('className="chat-dock"')).toBeLessThan(text.indexOf("<Composer"));
  });
});
