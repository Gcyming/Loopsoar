/**
 * 翻译按钮进度波浪 & 半露标签：防止波浪回到普通行内排版，或关闭键再次被滚动裁剪吃掉。
 * 实际像素、指针命中和点击结果由离线 Chromium 夹具验证；这里锁住关键结构与样式。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("翻译按钮进度与水线", () => {
  const html = read("packages/ui/index.html");
  const prompt = read("packages/ui/src/TranslationPrompt.tsx");

  it("液面波绝对定位，高度由真实进度百分比决定", () => {
    const wave = html.match(/\.translation-progress-wave\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(wave).toMatch(/position:\s*absolute;/);
    expect(wave).toMatch(/bottom:\s*220ms linear|bottom:\s*220ms linear|transition:\s*bottom 220ms linear;/);
    expect(prompt).toContain("height: `max(0px, calc(${percent}% - 3px))`");
    expect(prompt).toContain('className={`translation-progress-wave${animating ? " translation-progress-wave-drift" : ""}`}');
    expect(prompt).toContain("style={{ bottom: `calc(${percent}% - 4px)` }}");
    expect(prompt).toContain('viewBox="0 0 48 8"');
    expect(prompt).toContain('fill="var(--ls-accent, #c8763c)"');
  });

  it("波峰动画与进度填充分开，减少动态效果时关闭动画但保留进度", () => {
    expect(html).toMatch(/\.translation-progress-wave-drift\s*\{[^}]*animation:\s*translation-wave-drift/);
    expect(html).toMatch(/@keyframes translation-wave-drift\s*\{[\s\S]*?translateX\(0\)[\s\S]*?translateX\(-50%\)/);
    expect(html).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*?\.translation-progress-wave-drift\s*\{\s*animation:\s*none;/);
    expect(prompt).toContain("<TranslationButtonWave percent={fillPercent} complete={completed} animating={pouring} />");
  });
});

describe("半露标签的渐隐与贴边关闭键", () => {
  const html = read("packages/ui/index.html");
  const tabs = read("packages/ui/src/BrowserTabs.tsx");

  it("只有存在半露标签的边才挂渐变遮罩，两侧同时半露时两边都渐隐", () => {
    expect(html).toMatch(/\.tab-strip\.has-partial-left\s*\{[^}]*linear-gradient\(to right, transparent 0, #000 30px/);
    expect(html).toMatch(/\.tab-strip\.has-partial-right\s*\{[^}]*linear-gradient\(to left, transparent 0, #000 30px/);
    expect(html).toMatch(/\.has-partial-left\.has-partial-right\s*\{[^}]*calc\(100% - 30px\)/);
    expect(tabs).toContain("scrollState.partialLeftId ? \" has-partial-left\" : \"\"");
    expect(tabs).toContain("scrollState.partialRightId ? \" has-partial-right\" : \"\"");
  });

  it("按布局坐标判定被裁一侧，只有真正裁掉关闭键的标签才有贴边键", () => {
    const start = tabs.indexOf("const visibleStart = strip.scrollLeft;");
    const end = tabs.indexOf("setScrollState", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const measure = tabs.slice(start, end);
    expect(measure).toContain("const visibleEnd = visibleStart + strip.clientWidth;");
    expect(measure).toContain("if (start < visibleStart - 1) {");
    expect(measure).toContain("if (end - 24 < visibleStart - 1) next.closeLeftId = id;");
    expect(measure).toContain("if (end > visibleEnd + 1) {");
    expect(measure).toContain("if (end - 6 > visibleEnd + 1) next.closeRightId = id;");
  });

  it("贴边键在裁剪遮罩之外，仅悬停对应半露标签时出现，并有独立实底", () => {
    expect(tabs).toMatch(/const edgeSide:[^=]*=[\s\S]*?scrollState\.closeRightId === hoveredTabId[\s\S]*?scrollState\.closeLeftId === hoveredTabId/);
    expect(tabs).toContain('className="icon-btn tab-close tab-edge-close"');
    expect(tabs).toContain("data-tab-edge-close={edgeCloseTab.id}");
    const edgeStart = tabs.indexOf("{edgeCloseTab && edgeSide ? (");
    expect(edgeStart).toBeGreaterThan(0);
    expect(tabs.slice(Math.max(0, edgeStart - 16), edgeStart)).toContain("</div>");
    expect(tabs).toContain("const row = button?.closest<HTMLElement>(\".tab-item\") ?? tabElsRef.current.get(tab.id) ?? null;");
    expect(html).toMatch(/\.tab-edge-close\s*\{[^}]*background:\s*var\(--ls-surface-hover\)/);
  });
});
