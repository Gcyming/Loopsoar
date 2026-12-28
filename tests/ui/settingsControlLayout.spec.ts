import fs from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string): string => fs.readFileSync(file, "utf8");

describe("设置页控件布局与左侧导航交互", () => {
  const ui = read("packages/ui/src/settingsUi.tsx");
  const nav = read("packages/ui/src/SettingsNav.tsx");
  const css = read("packages/ui/index.html");

  it("开关、分段控件与右对齐操作统一靠最右", () => {
    expect(ui).toMatch(/fieldCtl:\s*\{[^}]*justifyContent:\s*"flex-end"/);
    expect(ui).toMatch(/col:\s*\{[^}]*alignItems:\s*"flex-end"/);
    expect(ui).toMatch(/rowEnd:\s*\{[^}]*justifyContent:\s*"flex-end"/);
  });

  it("字段分隔线只保留在经典主题，柔和无框主题不显示行间线", () => {
    expect(ui).toContain('borderBottom: "none"');
    expect(css).toContain(".settings-group-body > .settings-field + .settings-field");
    expect(css).toMatch(/\.settings-group-body > \.settings-field \+ \.settings-field \{[\s\S]*?border-top:\s*none/);
    expect(css).toMatch(/html\[data-theme="classic"\] \.settings-group-head \{[\s\S]*?border-bottom:\s*1px solid var\(--ls-border-strong\)/);
    expect(css).toMatch(/html\[data-theme="classic"\] \.settings-group-body > \.settings-field \+ \.settings-field \{[\s\S]*?border-top:\s*1px solid var\(--ls-border-strong\)/);
  });

  it("左侧导航禁止文本选择，鼠标保持可点击而不是 I-beam", () => {
    const navLine = ui.split(/\r?\n/).find((line) => line.includes("  nav: {")) ?? "";
    const itemLine = ui.split(/\r?\n/).find((line) => line.includes("  navItem: {")) ?? "";
    expect(navLine).toContain('cursor: "default"');
    expect(navLine).toContain('userSelect: "none"');
    expect(itemLine).toContain('cursor: "pointer"');
    expect(itemLine).toContain('userSelect: "none"');
    expect(nav).toContain("onMouseDown={(event) => event.preventDefault()}");
    expect(css).toContain(".settings-nav-list,\n      .settings-nav-item");
    expect(css).toContain("-webkit-user-select: none;");
    // 搜索框本身仍允许正常编辑和选中文本。
    expect(ui).toMatch(/searchInput:\s*\{[^}]*userSelect:\s*"text"/);
  });

  it("设置页按自身内容宽度折叠字段，窗口仍宽但导航占位后空间不足时也不横向溢出", () => {
    expect(css).toMatch(/\.settings-page\s*\{[^}]*container-type:\s*inline-size/);
    expect(css).toMatch(/@container\s*\(max-width:\s*880px\)\s*\{[\s\S]*?\.settings-field\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s*!important/);
  });
});
