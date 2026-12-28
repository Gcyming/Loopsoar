import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { naturalPopoverCardHeight } from "../../packages/ui/src/usePopoverAutoHeight.ts";

function node(input: {
  height?: number;
  scrollHeight: number;
  clientHeight: number;
  overflowY: string;
  contains?: (other: unknown) => boolean;
}) {
  return {
    getBoundingClientRect: () => ({ height: input.height ?? 0 }),
    scrollHeight: input.scrollHeight,
    clientHeight: input.clientHeight,
    contains: input.contains ?? (() => false),
    style: { overflowY: input.overflowY },
  };
}

describe("浮层自然高度测量", () => {
  it("窗口被压扁时把最外层滚动区未展示的溢出量加回来", () => {
    const inner = node({ scrollHeight: 900, clientHeight: 500, overflowY: "auto" });
    const scroller = node({
      scrollHeight: 788,
      clientHeight: 12,
      overflowY: "auto",
      contains: (other) => other === inner,
    });
    const card = {
      getBoundingClientRect: () => ({ height: 129 }),
      scrollHeight: 129,
      clientHeight: 129,
      querySelectorAll: () => [scroller, inner],
    } as unknown as HTMLElement;

    expect(naturalPopoverCardHeight(card, (item) => (item as unknown as typeof scroller).style)).toBe(905);
  });

  it("没有溢出时严格贴合卡片当前高度，避免短菜单留下空白", () => {
    const card = {
      getBoundingClientRect: () => ({ height: 247 }),
      scrollHeight: 247,
      clientHeight: 247,
      querySelectorAll: () => [],
    } as unknown as HTMLElement;
    expect(naturalPopoverCardHeight(card, () => ({ overflowY: "hidden" }))).toBe(247);
  });

  it("卡片自身 overflow:hidden 裁掉右键菜单时，用 scrollHeight 恢复完整高度", () => {
    const card = {
      getBoundingClientRect: () => ({ height: 48 }),
      scrollHeight: 356,
      clientHeight: 48,
      querySelectorAll: () => [],
    } as unknown as HTMLElement;
    expect(naturalPopoverCardHeight(card, () => ({ overflowY: "hidden" }))).toBe(356);
  });

  it("右键菜单只等在加载完成后量高，避免先被压扁再卡死", () => {
    const source = fs.readFileSync("packages/ui/src/PopoverApp.tsx", "utf8");
    expect(source).toContain('(kind === "tabmenu" && tabMenuTabs !== null)');
  });
});
