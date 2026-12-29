/**
 * 产物详情入口守卫：文件行 / “查看变更”必须走独立管理页标签，
 * 不能再把详情作为模态层挂回会话 DOM。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");
const read = (file: string): string => fs.readFileSync(path.join(root, file), "utf8");

describe("产物详情管理页标签", () => {
  it("每次打开产物详情都新建标签，并把请求绑定到该标签", () => {
    const hook = read("packages/ui/src/useChromePageTabs.ts");
    expect(hook).toContain("openArtifactPage");
    expect(hook).toContain('kind: "artifacts"');
    expect(hook).toContain("artifactRequest");
    expect(hook).toContain("openingRef.current.set(key, opened)");
    expect(hook).toContain("selectArtifact");
  });

  it("详情页由 ChromePage 的 artifacts 分支承载，不经过模态弹层", () => {
    const page = read("packages/ui/src/ChromePage.tsx");
    expect(page).toContain('kind === "artifacts"');
    expect(page).toContain("<ArtifactDetailPanel");
    expect(page).toContain("onSelectArtifact");
    const panels = read("packages/ui/src/ArtifactPanels.tsx");
    expect(panels).not.toContain("ArtifactDetailOverlay");
  });
});
