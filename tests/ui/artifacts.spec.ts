/**
 * 产物/引用纯逻辑：diff 标记编解码、行级 diff、产物与参考收集。
 */
import { describe, expect, it } from "vitest";
import {
  collectProducts,
  collectReferences,
  diffLines,
  diffStat,
  encodeDiffMarker,
  focusedDiffLines,
  parseDiffResult,
  summarizeProducts,
  toggleFocusedContext,
} from "../../packages/ui/src/artifacts.ts";
import type { TimelineStep } from "../../packages/ui/src/timeline.ts";

describe("产物与 diff", () => {
  it("diff 标记可编解码，文本与数据分离", () => {
    const marker = encodeDiffMarker({ path: "src/a.ts", oldText: "a\nb", newText: "a\nc", checkpointId: "cp-1" });
    const parsed = parseDiffResult(`已写入 src/a.ts\n${marker}`);
    expect(parsed.clean).toContain("已写入");
    expect(parsed.clean).not.toContain("loops_diff");
    expect(parsed.diff).toMatchObject({ path: "src/a.ts", oldText: "a\nb", newText: "a\nc", checkpointId: "cp-1" });
  });

  it("行级 diff 标记增删，统计正确", () => {
    const lines = diffLines("keep\nold", "keep\nnew");
    expect(lines.some((l) => l.op === "-" && l.text === "old")).toBe(true);
    expect(lines.some((l) => l.op === "+" && l.text === "new")).toBe(true);
    const stat = diffStat(lines);
    expect(stat.add).toBe(1);
    expect(stat.del).toBe(1);
  });

  it("从时间线收集产物与参考内容（去重）", () => {
    const timeline: TimelineStep[] = [
      { kind: "tool", id: "1", name: "file_read", label: "file_read", detail: "src/a.ts", state: "done", result: "内容" },
      { kind: "tool", id: "2", name: "browser_navigate", label: "browser_navigate", detail: "https://example.com/x", state: "done", result: "ok" },
      {
        kind: "tool",
        id: "3",
        name: "file_write",
        label: "file_write",
        detail: "src/a.ts",
        state: "done",
        result: `已写入\n${encodeDiffMarker({ path: "src/a.ts", oldText: "旧", newText: "新" })}`,
      },
      { kind: "tool", id: "4", name: "file_read", label: "file_read", detail: "src/a.ts", state: "done" },
    ];
    const refs = collectReferences(timeline);
    expect(refs.files).toHaveLength(1);
    expect(refs.urls).toHaveLength(1);
    const products = collectProducts(timeline);
    expect(products).toHaveLength(1);
    expect(products[0].path).toBe("src/a.ts");
    expect(products[0].add).toBe(1);
  });

  it("同一回合多次写入同一文件时按首次旧内容到最终新内容汇总成一条产物", () => {
    const timeline: TimelineStep[] = [
      {
        kind: "tool",
        id: "1",
        name: "file_write",
        label: "file_write",
        state: "done",
        result: encodeDiffMarker({
          path: "src/a.ts",
          oldText: "old",
          newText: "middle",
          checkpointId: "cp-1",
        }),
      },
      {
        kind: "tool",
        id: "2",
        name: "file_write",
        label: "file_write",
        state: "done",
        result: encodeDiffMarker({
          path: "src/a.ts",
          oldText: "middle",
          newText: "final",
          checkpointId: "cp-1",
        }),
      },
    ];
    const products = collectProducts(timeline);
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      path: "src/a.ts",
      oldText: "old",
      newText: "final",
      checkpointId: "cp-1",
    });
  });

  it("产物汇总只挑核心改动并给出剩余文件数", () => {
    const base = { oldText: "", newText: "", label: "" };
    const summary = summarizeProducts([
      { ...base, path: "src/a.ts", label: "a.ts", add: 1, del: 0 },
      { ...base, path: "src/b.ts", label: "b.ts", add: 20, del: 0 },
      { ...base, path: "src/c.ts", label: "c.ts", add: 2, del: 2 },
      { ...base, path: "src/d.ts", label: "d.ts", add: 9, del: 1 },
    ]);
    expect(summary.totalAdd).toBe(32);
    expect(summary.totalDel).toBe(3);
    expect(summary.featured.map((item) => item.label)).toEqual(["b.ts", "d.ts", "c.ts"]);
    expect(summary.hiddenCount).toBe(1);
  });

  it("聚焦 diff 用可展开的上下文分组衔接改动，默认不直接铺开未改动行", () => {
    const focused = focusedDiffLines(
      "keep\nold\ncontext\nend",
      "keep\nnew\nadded\ncontext\nend",
      10,
    );
    expect(focused.totalChanged).toBe(3);
    expect(focused.omitted).toBe(0);
    expect(focused.contextLines).toBe(3);
    expect(focused.segments).toMatchObject([
      { kind: "context", count: 1, lines: [{ op: "=", text: "keep" }] },
      {
        kind: "changed",
        lines: [
          { op: "-", text: "old" },
          { op: "+", text: "new" },
          { op: "+", text: "added" },
        ],
      },
      {
        kind: "context",
        count: 2,
        lines: [
          { op: "=", text: "context" },
          { op: "=", text: "end" },
        ],
      },
    ]);
  });

  it("聚焦 diff 截断超长改动时保留改动前的上下文衔接并报告省略行数", () => {
    const focused = focusedDiffLines(
      "start\nold1\nmid\nold2\nend",
      "start\nnew1\nmid\nnew2\nend",
      2,
    );
    expect(focused.totalChanged).toBe(4);
    expect(focused.omitted).toBe(2);
    expect(focused.segments.map((segment) => segment.kind)).toEqual(["context", "changed", "context"]);
    expect(focused.segments[0]).toMatchObject({ kind: "context", count: 1 });
    expect(focused.segments[1]).toMatchObject({ kind: "changed", lines: [{ op: "-", text: "old1" }, { op: "+", text: "new1" }] });
    expect(focused.segments[2]).toMatchObject({ kind: "context", count: 1, lines: [{ op: "=", text: "mid" }] });
  });

  it("上下文功能项可独立展开，再次触发同一项会收起", () => {
    const empty = new Set<string>();
    const open = toggleFocusedContext(empty, "context-0");
    const both = toggleFocusedContext(open, "context-1");
    const closed = toggleFocusedContext(both, "context-0");
    expect([...empty]).toEqual([]);
    expect([...open]).toEqual(["context-0"]);
    expect([...both]).toEqual(["context-0", "context-1"]);
    expect([...closed]).toEqual(["context-1"]);
  });
});
