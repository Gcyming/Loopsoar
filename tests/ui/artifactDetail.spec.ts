import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ArtifactDetailPanel, FocusedDiffPreview } from "../../packages/ui/src/ArtifactDetail.tsx";
import ChromePage from "../../packages/ui/src/ChromePage.tsx";
import type { ProductFile } from "../../packages/ui/src/artifacts.ts";

const file: ProductFile = {
  path: "src/example.ts",
  label: "example.ts",
  add: 2,
  del: 1,
  checkpointId: "cp-1",
  oldText: "keep\nold\ncontext\nend",
  newText: "keep\nnew\nadded\ncontext\nend",
};

describe("产物聚焦预览与详情页", () => {
  it("悬浮预览可交互滚动，并为省略的上下文提供功能项", () => {
    const html = renderToStaticMarkup(
      React.createElement(FocusedDiffPreview, { product: file, style: { maxHeight: 320 } }),
    );
    expect(html).toContain('data-testid="artifact-hover-preview"');
    expect(html).toContain("example.ts");
    expect(html).toContain("old");
    expect(html).toContain("new");
    expect(html).toContain('data-artifact-context-block="true"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("1 行未改动");
    expect(html).toContain("2 行未改动");
    expect(html).toContain("pointer-events:auto");
    expect(html).toContain("overflow-y:auto");
    expect(html).not.toContain(">keep<");
    expect(html).not.toContain(">context<");
  });

  it("详情内容是页面主体而不是模态弹层", () => {
    const second: ProductFile = {
      path: "README.md",
      label: "README.md",
      add: 1,
      del: 0,
      oldText: "old readme",
      newText: "old readme\nnew line",
    };
    const html = renderToStaticMarkup(
      React.createElement(ArtifactDetailPanel, {
        products: [file, second],
        activePath: file.path,
        onSelect: () => undefined,
      }),
    );
    expect(html).toContain('data-testid="artifact-detail-page"');
    expect(html).toContain("example.ts");
    expect(html).toContain("README.md");
    expect(html).toContain("keep");
    expect(html).toContain("context");
    expect(html).toContain("added");
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain("aria-modal");
    expect(html).not.toContain("artifact-detail-overlay");
  });

  it("管理页标签以整页方式承载变更详情，不创建模态窗口", () => {
    const html = renderToStaticMarkup(
      React.createElement(ChromePage, {
        kind: "artifacts",
        artifactRequest: { products: [file], activePath: file.path, nonce: 1 },
        api: null,
        onClose: () => undefined,
        onNavigate: () => undefined,
        onSelectArtifact: () => undefined,
      }),
    );
    expect(html).toContain('data-testid="artifact-detail-page"');
    expect(html).toContain("变更详情");
    expect(html).not.toContain('role="dialog"');
    expect(html).not.toContain("aria-modal");
  });
});
