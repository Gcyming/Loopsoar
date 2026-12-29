import * as React from "react";
import fs from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ProductPanel } from "../../packages/ui/src/ArtifactPanels.tsx";
import ChatMessageView from "../../packages/ui/src/ChatMessageView.tsx";
import { encodeDiffMarker, type ProductFile } from "../../packages/ui/src/artifacts.ts";
import type { ChatMessage } from "../../packages/ui/src/chatStreamState.ts";

const products: ProductFile[] = [
  { path: "src/a.ts", label: "a.ts", add: 5, del: 1, oldText: "a", newText: "a1", checkpointId: "cp-1" },
  { path: "src/b.ts", label: "b.ts", add: 12, del: 2, oldText: "b", newText: "b1", checkpointId: "cp-1" },
  { path: "src/c.ts", label: "c.ts", add: 1, del: 0, oldText: "", newText: "c", checkpointId: "cp-1" },
  { path: "src/d.ts", label: "d.ts", add: 8, del: 3, oldText: "d", newText: "d1", checkpointId: "cp-1" },
  { path: "src/e.ts", label: "e.ts", add: 2, del: 0, oldText: "", newText: "e", checkpointId: "cp-1" },
];

describe("产物汇总卡", () => {
  it("显示总文件数与增删统计，默认只列三个核心改动并折叠其余文件", () => {
    const html = renderToStaticMarkup(React.createElement(ProductPanel, { products }));
    expect(html).toContain("已编辑 5 个文件");
    expect(html).toContain("+28");
    expect(html).toContain("-6");
    expect(html).toContain("b.ts");
    expect(html).toContain("d.ts");
    expect(html).toContain("a.ts");
    expect(html).not.toContain('title="src/c.ts"');
    expect(html).not.toContain('title="src/e.ts"');
    expect(html).toContain("再显示 2 个文件");
    expect(html).toContain("撤销");
    expect(html).toContain("查看变更");
    expect(html.match(/>›</g)?.length ?? 0).toBe(1);
    expect((html.match(/data-file-kind="typescript"/g) ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("生成中不提前显示产物，回合结束后才出现汇总卡", () => {
    const base: ChatMessage = {
      id: "a1",
      role: "assistant",
      text: "",
      createdAt: 1,
      timeline: [
        {
          kind: "tool",
          id: "t1",
          name: "file_write",
          label: "file_write",
          state: "done",
          result: encodeDiffMarker({
            path: "src/a.ts",
            oldText: "old",
            newText: "new",
            checkpointId: "cp-1",
          }),
        },
      ],
    };
    const props = {
      mode: "build" as const,
      contextUsed: 0,
      contextCap: 0,
      contextPct: 0,
      thinkingOpen: false,
      onToggleThinking: () => undefined,
      onRollback: () => undefined,
      onRegenerate: () => undefined,
      onFork: () => undefined,
      onOpenUrl: () => undefined,
    };
    const streaming = renderToStaticMarkup(
      React.createElement(ChatMessageView, { ...props, message: { ...base, status: "streaming" } }),
    );
    const done = renderToStaticMarkup(
      React.createElement(ChatMessageView, { ...props, message: { ...base, status: "done" } }),
    );
    expect(streaming).not.toContain("已编辑 1 个文件");
    expect(done).toContain("已编辑 1 个文件");
  });

  it("行内不再挂模态详情，改为延迟悬浮预览与回调打开独立详情页", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "packages/ui/src/ArtifactPanels.tsx"),
      "utf8",
    );
    expect(source).toContain("ARTIFACT_HOVER_DELAY_MS");
    expect(source).toContain("ARTIFACT_ROW_LEAVE_GRACE_MS");
    expect(source).toContain("ARTIFACT_PREVIEW_LEAVE_DELAY_MS");
    expect(source).toContain("ARTIFACT_PREVIEW_OVERLAP");
    expect(source).not.toContain("ARTIFACT_PREVIEW_GAP");
    expect(source).toContain("onMouseEnter");
    expect(source).toContain("onMouseLeave");
    expect(source).toContain("onMouseLeave={handleRowLeave}");
    expect(source).toContain("onOpenDetail");
    expect(source).toContain("<FocusedDiffPreview");
    expect(source).not.toContain("<ArtifactDetailOverlay");
    const productStart = source.indexOf("export function ProductPanel");
    const product = source.slice(productStart);
    expect(product).not.toContain("<Collapse open={open}>");
  });
});
