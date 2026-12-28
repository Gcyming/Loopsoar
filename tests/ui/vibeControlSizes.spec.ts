import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");
const block = (source: string, name: string): string => {
  const start = source.search(new RegExp(`\\n\\s*${name}:\\s*\\{`));
  if (start < 0) throw new Error(`missing style block: ${name}`);
  const open = source.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    if (source[i] === "}") depth -= 1;
    if (depth === 0) return source.slice(open + 1, i);
  }
  throw new Error(`unclosed style block: ${name}`);
};

describe("输入区控制按钮尺寸", () => {
  it("Vibecoding 胶囊、圆形加号与下方工作区按钮至少 30px 高，超长文字保持单行", () => {
    const styles = read("packages/ui/src/startPageStyles.ts");
    const chip = block(styles, "controlChip");
    expect(chip).toMatch(/minHeight:\s*30,/);
    expect(chip).not.toMatch(/\bheight:\s*\d/);
    expect(chip).toMatch(/padding:\s*"0 12px",/);
    expect(block(styles, "vibePlusBtn")).toMatch(/height:\s*30,/);
    expect(block(styles, "vibeBrowserChip")).toMatch(/minHeight:\s*30,/);
    expect(block(styles, "workspacePickChip")).toMatch(/minHeight:\s*30,/);
    expect(block(styles, "controlChipCompact")).not.toMatch(/height:/);
    expect(chip).toMatch(/whiteSpace:\s*"nowrap"/);
    expect(block(styles, "workspacePickChip")).toMatch(/whiteSpace:\s*"nowrap"/);
  });

  it("推理档位下拉与同排按钮共享图标尺寸和文字基线", () => {
    const html = read("packages/ui/index.html");
    const leading = html.match(/\.vibe-select-trigger \.connected-select-leading\s*\{([\s\S]*?)\n\s*\}/);
    expect(leading?.[1]).toMatch(/width:\s*11px;/);
    expect(leading?.[1]).toMatch(/height:\s*11px;/);
    expect(html).toMatch(/\.vibe-select-trigger \.connected-select-value\s*\{[^}]*line-height:\s*1\.35;/);
  });

  it("主会话输入区胶囊与圆形加号同高，折叠态保持 30px 圆形", () => {
    const composer = read("packages/ui/src/Composer.tsx");
    const plus = block(composer, "plusBtn");
    expect(plus).toMatch(/width:\s*30,/);
    expect(plus).toMatch(/height:\s*30,/);
    expect(block(composer, "chip")).toMatch(/minHeight:\s*30,/);
    expect(block(composer, "chip")).not.toMatch(/\bheight:\s*\d/);
    expect(block(composer, "chipCompact")).toMatch(/width:\s*30,/);
  });

  it("展开菜单与触发框相接，按实际接触边计算几何并保留触发框底色", () => {
    const popover = read("packages/ui/src/AnchoredPopover.tsx");
    const select = read("packages/ui/src/ConnectedSelect.tsx");
    const composer = read("packages/ui/src/Composer.tsx");
    expect(popover).toMatch(/ATTACHED_PANEL_GAP\s*=\s*0\s*;/);
    expect(popover).toMatch(/attached\s*\?\s*\{\s*gap:\s*ATTACHED_PANEL_GAP\s*\}/);
    expect(popover).toContain("computeAttachedGeometry(");
    expect(popover).toContain("onPlacementChange?.(next.placement, geometry)");
    expect(popover).toMatch(/if \(geometryChanged\) \{[\s\S]{0,160}setAttachedGeometry\(geometry \?\? null\);/);
    expect(popover).toContain("borderRadius: attached ? attachedPanelBorderRadius(attachedGeometry) : 10");
    expect(select).not.toContain("open ? { ...style, background: BRAND.inkRaised } : style");
    expect(composer).not.toMatch(/openMenu === "perm"[\s\S]{0,120}background:\s*BRAND\.inkRaised/);
    expect(composer).not.toMatch(/modelMenuOpen\s*\?[\s\S]{0,120}background:\s*BRAND\.inkRaised/);
    expect(composer).not.toMatch(/workspaceOpen\s*\?[\s\S]{0,120}background:\s*BRAND\.inkRaised/);
  });

  it("两处工作区按钮共用中性色", () => {
    const styles = read("packages/ui/src/startPageStyles.ts");
    const composer = read("packages/ui/src/Composer.tsx");
    for (const value of [block(styles, "workspacePickChip"), block(composer, "workspaceChip")]) {
      expect(value).toContain("color: BRAND.linenMuted");
      expect(value).not.toMatch(/ochre/);
    }
  });

  it("下拉选中项只保留高亮；菜单选项完整显示文案，居中只作用于显式启用的推理档位", () => {
    const html = read("packages/ui/index.html");
    const select = read("packages/ui/src/ConnectedSelect.tsx");
    const vibe = read("packages/ui/src/VibeControls.tsx");
    expect(html).not.toContain(".ls-fit-label");
    expect(html).not.toContain(".ls-label-stack");
    expect(html).toMatch(/\.connected-select-trigger\.is-label-centered \.connected-select-value\s*\{[^}]*text-align:\s*center;/);
    expect(html).toMatch(/\.connected-select-trigger\.is-label-centered \.connected-select-chevron\s*\{[^}]*width:\s*16px;/);
    const centeredOptions = html.match(/\.connected-select-panel\.is-label-centered \.connected-select-option\s*\{([^}]*)\}/);
    expect(centeredOptions?.[1]).toMatch(/justify-content:\s*center;/);
    expect(centeredOptions?.[1]).toMatch(/padding-inline:\s*12px;/);
    const centeredLabel = html.match(/\.connected-select-panel\.is-label-centered \.connected-select-option-label\s*\{([^}]*)\}/);
    expect(centeredLabel?.[1]).toMatch(/white-space:\s*nowrap;/);
    expect(centeredLabel?.[1]).toMatch(/flex:\s*0 0 auto;/);
    expect(centeredLabel?.[1]).not.toMatch(/overflow-wrap:\s*anywhere/);
    expect(centeredLabel?.[1]).not.toMatch(/overflow:\s*hidden|text-overflow:\s*ellipsis/);
    expect(html).toMatch(/\.connected-select-option\.is-selected\s*\{[^}]*background:\s*var\(--ls-accent-soft/);
    expect(html).not.toContain("connected-select-check");
    expect(select).not.toContain("showCheck");
    expect(select).not.toContain("✓");
    expect(select).toContain('<span className="connected-select-option-label" title={option.label}>{option.label}</span>');
    expect(select).toContain('centered ? "is-label-centered" : ""');
    expect(select).toContain('className={`connected-select-panel${centered ? " is-label-centered" : ""}`}');
    expect(vibe).not.toContain("fitToWidestLabel");
    expect(vibe).toMatch(/triggerClassName="vibe-select-trigger"\s+centered\s+style=/);
    // 其余调用点不传 centered，保留原来的左对齐。
    expect(vibe.match(/\scentered(?:=|\s|\/|$)/g)?.length).toBe(1);
  });

  it("居中档位菜单按最宽选项扩宽以保证文案完整单行，触发框仍只按当前值取宽", () => {
    const select = read("packages/ui/src/ConnectedSelect.tsx");
    expect(select).toContain("const CENTERED_MENU_CHROME_WIDTH = 40;");
    expect(select).toContain("const CENTERED_OPTION_LEADING_WIDTH = 16 + 7;");
    expect(select).toContain("context.font = `600 ${triggerStyle.fontSize || \"12px\"} ${triggerStyle.fontFamily}`");
    expect(select).toContain("context.measureText(option.label).width");
    expect(select).toContain("option.leading ? CENTERED_OPTION_LEADING_WIDTH : 0");
    expect(select).toContain("const CENTERED_MENU_SCROLLBAR_WIDTH = 18;");
    expect(select).toContain("Math.ceil(widest + CENTERED_MENU_CHROME_WIDTH + CENTERED_MENU_SCROLLBAR_WIDTH)");
    expect(select).toContain("{...(centered && menuMinWidth > 0 ? { minWidth: menuMinWidth } : {})}");
    // 宽度只落在菜单浮层上；触发按钮仍使用调用方样式，HoverMarquee 仍按当前显示文案取宽。
    expect(select).toMatch(/<button[\s\S]*?style=\{style\}[\s\S]*?<HoverMarquee[\s\S]*?text=\{hasDisplayValue \? displayLabel : placeholder \?\? ""\}/);
    expect(select).not.toContain("fitToWidestLabel");
  });

  it("输入区与控制条的文案标签单行省略，不再折行把胶囊撑高", () => {
    const html = read("packages/ui/index.html");
    const styles = read("packages/ui/src/startPageStyles.ts");
    const composer = read("packages/ui/src/Composer.tsx");
    const marquee = html.match(/\.ls-marquee\s*\{([^}]*)\}/);
    expect(marquee?.[1]).toMatch(/overflow:\s*hidden;/);
    expect(marquee?.[1]).toMatch(/text-overflow:\s*ellipsis;/);
    expect(marquee?.[1]).toMatch(/white-space:\s*nowrap;/);
    expect(html).toContain(".ls-marquee.is-running");
    expect(html).toContain("@keyframes ls-marquee {");
    for (const name of ["controlChipText", "workspacePickText"]) {
      expect(block(styles, name)).toMatch(/whiteSpace:\s*"nowrap"/);
      expect(block(styles, name)).not.toMatch(/normal|anywhere/);
    }
    for (const name of ["chip", "workspaceChipText", "browserChip", "browserChipOff"]) {
      expect(block(composer, name)).toMatch(/whiteSpace:\s*"nowrap"/);
      expect(block(composer, name)).not.toMatch(/normal|anywhere/);
    }
  });

  it("所有连接式下拉的触发值单行省略，能力列宽度足以完整显示三态文案", () => {
    const html = read("packages/ui/index.html");
    const styles = read("packages/ui/src/settingsUi.tsx");
    const value = html.match(/\.connected-select-value\s*\{([^}]*)\}/);
    expect(value?.[1]).toMatch(/white-space:\s*nowrap;/);
    expect(value?.[1]).toMatch(/overflow:\s*hidden;/);
    expect(value?.[1]).toMatch(/text-overflow:\s*ellipsis;/);
    expect(value?.[1]).not.toMatch(/white-space:\s*normal|overflow-wrap:\s*anywhere/);
    expect(styles).toMatch(/thState:[^\n]*width:\s*96\s*,/);
    expect(styles).toMatch(/tdState:[^\n]*width:\s*96\s*\},/);
    const translation = read("packages/ui/src/TranslationSettingsSection.tsx");
    expect(translation).toMatch(/modelTriggerText:\s*\{[^}]*overflow:\s*"hidden"[^}]*textOverflow:\s*"ellipsis"[^}]*whiteSpace:\s*"nowrap"/);
    expect(translation).not.toMatch(/modelTriggerText:\s*\{[^}]*overflowWrap/);
  });

  it("标签复用共享的 HoverMarquee：按当前文案取宽，不叠放候选文案或保留隐藏占位", () => {
    const label = read("packages/ui/src/StableWidthLabel.tsx");
    const select = read("packages/ui/src/ConnectedSelect.tsx");
    const vibe = read("packages/ui/src/VibeControls.tsx");
    const composer = read("packages/ui/src/Composer.tsx");
    expect(label).toContain('from "./HoverMarquee.js"');
    expect(label).toContain("<HoverMarquee");
    expect(label).toContain("text={current}");
    expect(label).toContain("triggerSelector={triggerSelector}");
    expect(label).toContain("...(maxWidth !== undefined ? { maxWidth } : {})");
    expect(label).toMatch(/export const CHIP_LABEL_MAX_WIDTH = \d+;/);
    expect(label).toMatch(/export const WORKSPACE_LABEL_MAX_WIDTH = \d+;/);
    expect(Number(label.match(/CHIP_LABEL_MAX_WIDTH = (\d+)/)?.[1])).toBeLessThanOrEqual(240);
    expect(Number(label.match(/WORKSPACE_LABEL_MAX_WIDTH = (\d+)/)?.[1])).toBeLessThanOrEqual(200);
    expect(label).not.toMatch(/candidates|ls-label-stack-value/);
    // 推理档位触发框同样走共享 marquee（嵌在 .connected-select-value 内，保留原有居中线）。
    expect(select).toContain('from "./HoverMarquee.js"');
    expect(select).toContain("triggerSelector={`#${triggerId}`}");
    expect(select).toContain("style={{ maxWidth: CHIP_LABEL_MAX_WIDTH }}");
    expect(select).toContain("{centered ? (");
    expect(select).not.toContain("fitToWidestLabel");
    expect(vibe).not.toContain("candidates=");
    expect(composer).not.toContain("chipModelCandidates");
    expect(composer).not.toContain("permCandidates");
  });

  it("模型、权限、档位与工作区标签有宽度上限，悬停整颗按钮循环滚动完整文案", () => {
    const vibe = read("packages/ui/src/VibeControls.tsx");
    const composer = read("packages/ui/src/Composer.tsx");
    const capped = (source: string, width: string, testId: string): boolean =>
      new RegExp(`maxWidth=\\{${width}\\}\\s+triggerSelector=['"]\\[data-testid="${testId}"\\]['"]`).test(source);
    for (const testId of ["vibe-model-chip", "vibe-permission-chip", "vibe-mode-chip"]) {
      expect(capped(vibe, "CHIP_LABEL_MAX_WIDTH", testId), testId).toBe(true);
    }
    expect(capped(vibe, "WORKSPACE_LABEL_MAX_WIDTH", "vibe-workspace-picker")).toBe(true);
    expect(capped(composer, "WORKSPACE_LABEL_MAX_WIDTH", "composer-workspace")).toBe(true);
    expect(composer.match(/maxWidth=\{CHIP_LABEL_MAX_WIDTH\}\s+triggerSelector="\.chip"/g)?.length).toBe(3);
    // 隐藏测量行与实际渲染同样有上限，否则超长模型名会按全文宽度把整行误判为挤压。
    expect(composer.match(/className="ls-marquee" style=\{\{ maxWidth: CHIP_LABEL_MAX_WIDTH \}\}/g)?.length).toBe(3);
  });

  it("挤压检测只量当前可见控件，超出可用宽度就折叠，不按全部候选的宽度占位", () => {
    const composer = read("packages/ui/src/Composer.tsx");
    const effects = read("packages/ui/src/useAppUiEffects.ts");
    expect(composer).toContain("<span style={styles.measureGroup}>");
    expect(composer).toContain("{chipModelLabel}");
    expect(composer).toContain('{mode === "build" ? "Build" : "Plan"}');
    expect(composer).not.toContain("gridArea");
    expect(composer).not.toContain("measureChip");
    expect(composer).not.toMatch(/styles\.measureRow[\s\S]{0,600}composer\.attachLabel/);
    expect(effects).toContain("const available = box.clientWidth - (Number.parseFloat(boxStyle.paddingLeft)");
    expect(effects).toContain("setCompactUi(ratio < 0.998)");
  });
});
