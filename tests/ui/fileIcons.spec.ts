import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fileIconForPath } from "../../packages/ui/src/fileIcons.ts";

describe("产物文件类型图标", () => {
  it("按扩展名与特殊文件名选择对应图标", () => {
    expect(fileIconForPath("packages/ui/src/App.tsx")).toMatchObject({ icon: "file-react", kind: "react" });
    expect(fileIconForPath("packages/ui/src/artifacts.ts")).toMatchObject({ icon: "file-ts", kind: "typescript" });
    expect(fileIconForPath("scripts/check.py")).toMatchObject({ icon: "file-python", kind: "python" });
    expect(fileIconForPath("packages/ui/index.html")).toMatchObject({ icon: "file-code", kind: "markup" });
    expect(fileIconForPath("package.json")).toMatchObject({ icon: "file-node", kind: "node" });
    expect(fileIconForPath(".gitignore")).toMatchObject({ icon: "file-git", kind: "git" });
    expect(fileIconForPath("docs/report.xlsx")).toMatchObject({ icon: "file-excel", kind: "excel" });
    expect(fileIconForPath("docs/manual.pdf")).toMatchObject({ icon: "file-pdf", kind: "pdf" });
    expect(fileIconForPath("unknown.xyz")).toMatchObject({ icon: "file-text", kind: "text" });
  });

  it("映射到的本地 SVG 资产全部存在", () => {
    const icons = new Set(
      [
        "a.tsx",
        "a.ts",
        "a.js",
        "a.py",
        "a.css",
        "a.json",
        "a.md",
        "a.sh",
        "a.xlsx",
        "a.docx",
        "a.pptx",
        "a.pdf",
        "a.png",
        ".gitignore",
        "a.unknown",
      ].map((name) => fileIconForPath(name).icon),
    );
    for (const icon of icons) {
      expect(fs.existsSync(path.join(process.cwd(), "packages/ui/public/icons", `${icon}.svg`)), icon).toBe(true);
    }
  });
});
