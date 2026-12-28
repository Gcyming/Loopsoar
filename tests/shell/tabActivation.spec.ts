/**
 * 标签关闭回落规则（纯函数）：优先 opener；否则按关闭前的顺序回落左邻、再右邻。
 */
import { describe, expect, it } from "vitest";
import { activateTab, activeAfterClose } from "../../packages/shell/src/main/tabActivation.ts";

function group(ids: string[]) {
  return { tabs: new Map<string, unknown>(ids.map((id) => [id, {}])), activeId: idOrNull(ids, 0), previousActiveId: null };
}
function idOrNull(ids: string[], i: number): string | null {
  return ids[i] ?? null;
}

describe("activeAfterClose", () => {
  it("关闭中间标签 → 左侧相邻标签", () => {
    const g = group(["a", "b", "c"]);
    const order = [...g.tabs.keys()];
    g.tabs.delete("b");
    expect(activeAfterClose(g, "b", undefined, order)).toBe("a");
  });

  it("关闭首标签 → 右侧相邻标签", () => {
    const g = group(["a", "b", "c"]);
    const order = [...g.tabs.keys()];
    g.tabs.delete("a");
    expect(activeAfterClose(g, "a", undefined, order)).toBe("b");
  });

  it("左侧相邻标签也已被删 → 继续向左/向右找存活的", () => {
    const g = group(["a", "b", "c", "d"]);
    const order = [...g.tabs.keys()];
    g.tabs.delete("c");
    g.tabs.delete("b");
    expect(activeAfterClose(g, "c", undefined, order)).toBe("a");
    const g2 = group(["a", "b", "c"]);
    const order2 = [...g2.tabs.keys()];
    g2.tabs.delete("b");
    g2.tabs.delete("a");
    expect(activeAfterClose(g2, "b", undefined, order2)).toBe("c");
  });

  it("有 opener 且仍存活 → 优先回 opener", () => {
    const g = group(["a", "b", "c"]);
    const order = [...g.tabs.keys()];
    g.tabs.delete("c");
    expect(activeAfterClose(g, "c", "a", order)).toBe("a");
  });

  it("opener 已不存在 → 回落相邻标签", () => {
    const g = group(["a", "b", "c"]);
    const order = [...g.tabs.keys()];
    g.tabs.delete("c");
    expect(activeAfterClose(g, "c", "zzz", order)).toBe("b");
  });

  it("最后一个标签关闭 → null", () => {
    const g = group(["a"]);
    const order = [...g.tabs.keys()];
    g.tabs.delete("a");
    expect(activeAfterClose(g, "a", undefined, order)).toBeNull();
  });

  it("activateTab 记录上一个活动标签", () => {
    const g = { activeId: "a" as string | null, previousActiveId: null as string | null };
    activateTab(g, "b");
    expect(g.activeId).toBe("b");
    expect(g.previousActiveId).toBe("a");
    activateTab(g, "b");
    expect(g.previousActiveId).toBe("a");
  });
});
