/**
 * 用户 2026-12-13 反馈的三个 UI 问题的回归守卫：
 *   ① 字体发虚、有颗粒感 → 全局字体栅格化设置必须存在（只影响清晰度，不改布局尺寸）；
 *   ② 「标签页与最近关闭」列表条目挤在一起、框格错位 → 两行条目必须有固定行高与不换行约束；
 *   ③ 供应商/模型菜单右侧的 URL 太挤 → 不再渲染 baseUrl；超长文本改为省略号 + 悬停循环滚动。
 *
 * 全部是源码/样式断言：仓库没有 jsdom，布局只能靠 CSS 契约钉住，真机观感另行复核。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

/** 取出 CSS 类定义块（第一个 `{...}`）。 */
function cssBlock(css: string, selector: string): string {
  const index = css.indexOf(`${selector} {`);
  expect(index, `index.html 缺少 ${selector}`).toBeGreaterThan(-1);
  const end = css.indexOf("}", index);
  return css.slice(index, end + 1);
}

describe("① 字体清晰度：全局栅格化设置", () => {
  const css = read("packages/ui/index.html");
  const body = cssBlock(css, "html,\n      body");

  /**
   * 断言的是**不许**再加 antialiased —— 这是踩过坑的结论，不是随手写的。
   *
   * `-webkit-font-smoothing: antialiased` 是 macOS 导向属性：在 Windows 上它关掉
   * ClearType 次像素渲染，把字变成灰度 AA，观感反而更细更糊
   * （用户 2026-12-14 反馈「输入框内文本分辨率又变低了」，就是这条导致的）。
   * 同理 `text-rendering: optimizeLegibility` 在小字号上会让字重不均，也一并去掉。
   */
  it("不关次像素渲染（Windows 上 antialiased 会让字更糊）", () => {
    expect(body).not.toContain("-webkit-font-smoothing: antialiased;");
    expect(body).not.toContain("text-rendering: optimizeLegibility;");
  });

  it("只做栅格化，不引入缩放（否则 UI 会整体变大）", () => {
    expect(body).not.toMatch(/(^|[^-\w])zoom\s*:/);
    expect(body).not.toMatch(/transform:\s*scale\(/);
  });

  it("字号一律整数 px（半像素字号在 125%/150% 缩放下必然发虚）", () => {
    // 全量扫一遍 UI 源码与内联 CSS：`fontSize: 12.5` / `font-size: 11.5px` 都不许再出现
    const offenders: string[] = [];
    const scan = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === "node_modules" || entry.name === "dist") continue;
          scan(full);
          continue;
        }
        if (!/\.(ts|tsx|html)$/.test(entry.name)) continue;
        const text = fs.readFileSync(full, "utf8");
        const rel = path.relative(ROOT, full).replace(/\\/g, "/");
        for (const match of text.matchAll(/fontSize:\s*\d+\.\d+|font-size:\s*\d+\.\d+px/g)) {
          offenders.push(`${rel}: ${match[0]}`);
        }
      }
    };
    scan(path.join(ROOT, "packages/ui"));
    expect(offenders, offenders.join("\n")).toEqual([]);
  });
});

describe("② 标签页/最近关闭列表：两行条目等高、不换行", () => {
  const css = read("packages/ui/index.html");

  it("两行条目固定行高并垂直居中（不再是 26px 塞两行）", () => {
    const item = cssBlock(css, ".chrome-pop-item-two-line");
    expect(item).toMatch(/min-height:\s*36px;/);
    expect(item).toMatch(/align-items:\s*center;/);
    const switcher = css.slice(css.indexOf(".chrome-pop-switcher-list .chrome-pop-item {"));
    expect(switcher).toContain("min-height: 32px;");
  });

  it("文本单元格 min-width:0 + nowrap + 省略号（两行都不许换行）", () => {
    for (const selector of [".chrome-pop-main", ".chrome-pop-label", ".chrome-pop-sub"]) {
      const block = cssBlock(css, selector);
      expect(block, selector).toMatch(/min-width:\s*0;/);
    }
    for (const selector of [".chrome-pop-label", ".chrome-pop-sub"]) {
      const block = cssBlock(css, selector);
      expect(block, selector).toMatch(/white-space:\s*nowrap;/);
      expect(block, selector).toMatch(/text-overflow:\s*ellipsis;/);
      expect(block, selector).toMatch(/line-height:\s*\d+px;/);
    }
  });

  it("浮层窗口给列表留出足够高度（21 项不再挤成一团）", () => {
    const popover = read("packages/shell/src/main/chromePopover.ts");
    const match = /workspaces:\s*\{\s*width:\s*(\d+),\s*height:\s*(\d+)\s*\}/.exec(popover);
    expect(match).not.toBeNull();
    expect(Number(match?.[2])).toBeGreaterThanOrEqual(520);
  });
});

describe("③ 供应商/模型菜单：无 URL、超长滚动", () => {
  it("不再渲染 baseUrl（用户要求删掉供应商右侧的 URL）", () => {
    const list = read("packages/ui/src/ProviderModelList.tsx");
    expect(list).not.toContain("group.baseUrl");
    expect(list).not.toContain("modelGroupHost");
    const composer = read("packages/ui/src/Composer.tsx");
    expect(composer).not.toContain("modelGroupHost");
  });

  it("供应商头一行允许收缩但禁止换行（徽标不会被挤到第二行）", () => {
    const composer = read("packages/ui/src/Composer.tsx");
    const head = composer.slice(composer.indexOf("modelGroupHead:"));
    expect(head.slice(0, 240)).toContain("flexWrap: \"nowrap\"");
    const name = composer.slice(composer.indexOf("modelGroupName:"));
    expect(name.slice(0, 220)).toContain("whiteSpace: \"nowrap\"");
    expect(name.slice(0, 220)).toContain("textOverflow: \"ellipsis\"");
  });

  it("超长文本用共享的 hover 滚动组件：未悬停省略号、悬停循环滚动", () => {
    const marquee = read("packages/ui/src/HoverMarquee.tsx");
    expect(marquee).toContain("scrollWidth - el.clientWidth");
    expect(marquee).toContain('"mouseenter"');
    expect(marquee).toContain('"mouseleave"');
    expect(marquee).toContain("is-running");
    // 浮层与模型菜单共用同一个实现（不是复制粘贴两份）
    expect(read("packages/ui/src/PopoverApp.tsx")).toContain('from "./HoverMarquee.js"');
    expect(read("packages/ui/src/ProviderModelList.tsx")).toContain('from "./HoverMarquee.js"');
    const css = read("packages/ui/index.html");
    expect(css).toContain(".ls-marquee.is-running .ls-marquee-run {");
    expect(css).toContain("@keyframes ls-marquee {");
  });
});
