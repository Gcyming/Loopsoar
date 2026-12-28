/**
 * 全局收起浮层（用户 m02115）：「进入其它界面后，会话内展开的列表依旧存在」。
 *
 * 规则：任何展开中的列表/浮层，在用户进入设置/整页/工作区/快照、切会话、新建会话、
 * 切浏览器标签、窗口失焦时，都必须立刻自动收起。
 * 统一入口是 popover.ts 的 dismissAllPopovers()（App 在各个切换时机调用）。
 *
 * 两层守卫：
 *   1) 单元：dismissAllPopovers() 清空登记并广播 null；claim/release 语义不变；
 *   2) 静态：凡使用 AnchoredPopover / data-popover 的 UI 文件必须出现 usePopover 或
 *      dismissAllPopovers，防止未来新增列表回到「自维护 open 状态 + 自己的 document 监听」。
 */
import { beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  claimPopover,
  releasePopover,
  dismissAllPopovers,
  getOpenPopoverId,
  subscribePopovers,
} from "../../packages/ui/src/popover.ts";
import { isNativePageVisible } from "../../packages/ui/src/useBrowserPopoverOverlay.ts";

const ROOT = process.cwd();
const UI_SRC = path.join(ROOT, "packages", "ui", "src");
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

beforeEach(() => {
  dismissAllPopovers();
});

describe("dismissAllPopovers（全局收起入口）", () => {
  it("关闭当前已登记浮层并广播 null；没有打开时不重复广播", () => {
    const seen: (string | null)[] = [];
    const unsubscribe = subscribePopovers((id) => seen.push(id));
    claimPopover("composer-perm");
    expect(getOpenPopoverId()).toBe("composer-perm");
    dismissAllPopovers();
    expect(getOpenPopoverId()).toBeNull();
    expect(seen).toEqual(["composer-perm", null]);
    const count = seen.length;
    dismissAllPopovers();
    expect(seen.length).toBe(count);
    unsubscribe();
  });

  it("claim 新浮层自动挤掉旧浮层；release 只释放自己", () => {
    claimPopover("session-list");
    claimPopover("composer-model");
    expect(getOpenPopoverId()).toBe("composer-model");
    releasePopover("session-list");
    expect(getOpenPopoverId()).toBe("composer-model");
    releasePopover("composer-model");
    expect(getOpenPopoverId()).toBeNull();
  });

  it("所有使用浮层的 UI 文件都走统一入口", () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
      }
    };
    walk(UI_SRC);
    // 浮层原语自身（AnchoredPopover 渲染 data-popover；AttachedMenu 只是带统一样式的纯包装；
    // popover.ts 是协调器）不需要再调用 usePopover；使用 AttachedMenu 的调用方仍受本守卫检查。
    // PopoverApp 是独立浮层窗口（主进程按失焦/关闭管理），不属于主窗口内的列表浮层。
    const primitive = new Set(["AnchoredPopover.tsx", "AttachedMenu.tsx", "popover.ts", "PopoverApp.tsx"]);
    const offenders = files
      .filter((file) => {
        if (primitive.has(path.basename(file))) return false;
        const text = fs.readFileSync(file, "utf8");
        // 只看真实用法：import AnchoredPopover 组件，或给触发按钮加了 data-popover-trigger。
        const usesPopover = /from "\.\/AnchoredPopover\.js"/.test(text) || /data-popover-trigger=/.test(text);
        if (!usesPopover) return false;
        return !/usePopover\(|dismissAllPopovers\(/.test(text);
      })
      .map((file) => path.relative(ROOT, file).replace(/\\/g, "/"));
    expect(offenders, `这些文件用了浮层但没有 usePopover/dismissAllPopovers：\n${offenders.join("\n")}`).toEqual([]);
  });

  it("点击外部的处理不吞事件（不实际调用 preventDefault / stopPropagation）", () => {
    const text = read("packages/ui/src/popover.ts");
    expect(text).not.toMatch(/\.preventDefault\(/);
    expect(text).not.toMatch(/\.stopPropagation\(/);
  });

  it("所有 usePopover 列表打开时先判断是否压到网页，并抓静态底图后再让原生视图让位", () => {
    const app = read("packages/ui/src/App.tsx");
    expect(app).toContain("useAnyPopoverOpen()");
    expect(app).toContain("popoverOverPage");
    expect(app).toContain("browserPreview");
    expect(app).toContain("useBrowserPopoverOverlay");
    const hook = read("packages/ui/src/useBrowserPopoverOverlay.ts");
    expect(hook).toContain("screenshot({})");
    expect(hook).toContain("setPopoverOverPage(true)");
    expect(hook).toContain("getBoundingClientRect()");
    // 搜索主页/加载中/错误页时原生视图本来就是隐藏的，不能拿旧网页截图当底图。
    expect(hook).toContain("nativePageVisible");
    expect(app).toContain("nativePageVisible");
    // 让位改为共享原因登记表（原生浮层 / Vibecoding / 拖拽互不踩踏）：
    // App 把 popoverOverPage 作为原因之一交给 useNativeAppOverlay，登记表再决定是否隐藏原生视图。
    expect(app).toMatch(/useNativeAppOverlay\(api,\s*baseOverlay\s*\|\|\s*popoverOverPage/);
    const reasons = read("packages/ui/src/nativeOverlayReasons.ts");
    expect(reasons).toContain("api?.browser.setOverlay({ open: reasons.size > 0 })");
    expect(reasons).toContain("setOverlayReason(");
    expect(app).not.toMatch(/anyPopoverOpen;\s*\n\s*void api\.browser\.setOverlay/);
    const popover = read("packages/ui/src/popover.ts");
    expect(popover).toContain("export function useAnyPopoverOpen");
  });

  it("切回空白标签必须清空 currentUrl（否则旧网页会冒充搜索主页）", () => {
    const app = read("packages/ui/src/App.tsx");
    const tabsHook = read("packages/ui/src/useBrowserTabs.ts");
    const selectTab = tabsHook.slice(tabsHook.indexOf("const selectTab"), tabsHook.indexOf("const closeTab"));
    const snapshot = tabsHook.slice(tabsHook.indexOf("const applyTabSnapshot"), tabsHook.indexOf("const navigate"));
    expect(snapshot).toContain("const url = active?.url ?? \"\"");
    expect(snapshot).toContain("setCurrentUrl(url)");
    expect(snapshot).not.toMatch(/if \(tab\?\.url\)/);
    expect(selectTab).toContain("applyTabSnapshot(r.tabs)");
    expect(app).toContain("useBrowserTabs(");
  });

  it("搜索主页没有原生网页时绝不抓底图（否则旧网页截图会冻结到主页上）", () => {
    const base = {
      miniWindow: false,
      currentUrl: "",
      loading: false,
      loadFailure: null,
      vibeModeActive: false,
    };
    expect(isNativePageVisible(base)).toBe(false);
    expect(isNativePageVisible({ ...base, currentUrl: "https://example.com" })).toBe(true);
    // 加载中仍然可见：导航期间原生视图继续画旧页面（不能露出黑底/加载页）
    expect(isNativePageVisible({ ...base, currentUrl: "https://example.com" })).toBe(true);
    expect(isNativePageVisible({ ...base, currentUrl: "https://example.com", loadFailure: "ERR" })).toBe(false);
    expect(isNativePageVisible({ ...base, currentUrl: "https://example.com", vibeModeActive: true })).toBe(false);
    expect(isNativePageVisible({ ...base, currentUrl: "https://example.com", miniWindow: true })).toBe(false);
  });

  it("浮层层级高于所有应用页面层级（新增页面不会再盖住列表）", () => {
    const popover = read("packages/ui/src/AnchoredPopover.tsx");
    const layers = read("packages/ui/src/layers.ts");
    const match = layers.match(/POPOVER_Z_INDEX\s*=\s*([\d_]+)/);
    expect(match?.[1]).toBeTruthy();
    const zIndex = Number((match?.[1] ?? "").replace(/_/g, ""));
    expect(zIndex).toBeGreaterThan(100_000);
    expect(popover).toContain("zIndex: POPOVER_Z_INDEX");
  });

  it("App 在切界面/切会话/新会话/切标签/失焦时调用 dismissAllPopovers", () => {
    const app = read("packages/ui/src/App.tsx");
    const entry = read("packages/ui/src/useSettingsEntry.ts");
    const actions = read("packages/ui/src/useSessionActions.ts");
    const tabsHook = read("packages/ui/src/useBrowserTabs.ts");
    expect(app).toContain('window.addEventListener("blur"');
    expect(((app + entry + actions).match(/dismissAllPopovers\(\)/g) ?? []).length).toBeGreaterThanOrEqual(6);
    expect(entry).toMatch(/const openSettings[\s\S]{0,200}dismissAllPopovers\(\)/);
    expect(app).toMatch(/useSettingsEntry\(/);
    expect(tabsHook).toMatch(/const selectTab[\s\S]{0,200}dismissAllPopovers\(\)/);
    expect(app).toContain("useBrowserTabs(");
    // 新建会话/新标签统一走 createFreshSessionAndTab（内部先 dismissAllPopovers）
    expect(app).toMatch(/const createFreshSessionAndTab[\s\S]{0,400}dismissAllPopovers\(\)/);
    expect(actions).toMatch(/const newSession[\s\S]{0,200}createFreshSessionAndTab/);
    // switchSession 拆出 applySessionSwitch（外层登记模式 carry，内部先收浮层）
    expect(actions).toMatch(/const applySessionSwitch[\s\S]{0,200}dismissAllPopovers\(\)/);
    expect(actions).toMatch(/const switchSession[\s\S]{0,400}applySessionSwitch\(/);
  });

  it("网页翻译询问/进度面板走独立常驻浮层子窗口（不挤压原生网页，也不冻结页面）", () => {
    const prompt = read("packages/ui/src/TranslationPrompt.tsx");
    const popover = read("packages/ui/src/TranslationPopover.tsx");
    const app = read("packages/ui/src/PopoverApp.tsx");
    // 主窗口只保留图标入口：用 kind=translation + tabId + url 打开子窗口。
    expect(prompt).toContain('kind: "translation"');
    expect(prompt).toContain("tabId,");
    expect(prompt).toContain("url,");
    expect(prompt).toContain("data-chrome-popover-trigger");
    expect(prompt).not.toContain("setTopInset");
    expect(prompt).not.toContain("translation-panel");
    // 询问/进度 UI 在独立窗口渲染，由 PopoverApp 根据 kind 分流。
    expect(popover).toContain('data-testid="translation-close"');
    expect(popover).toContain("translation.start({ tabId, url })");
    expect(app).toContain('kind === "translation"');
    expect(app).toContain("<TranslationPopover");
    const settings = read("packages/ui/src/TranslationSettingsSection.tsx");
    expect(settings).toContain("styles.modelField");
    expect(settings).toMatch(/modelField:\s*\{[^}]*flexDirection:\s*"column"/);
    expect(settings).toMatch(/modelList:\s*\{[^}]*width:\s*"100%"/);
    // 模型列表是悬浮层，不留在 modelField 的文档流里撑高设置页。
    expect(settings).toContain('usePopover("translation-model", modelOpen, setModelOpen)');
    expect(settings).toContain("data-popover-trigger");
    const floatingStart = settings.indexOf("<AnchoredPopover");
    const floatingEnd = settings.indexOf("</AnchoredPopover>");
    expect(floatingStart).toBeGreaterThan(-1);
    expect(floatingEnd).toBeGreaterThan(floatingStart);
    const floating = settings.slice(floatingStart, floatingEnd);
    expect(floating).toContain("anchorRef={modelTriggerRef}");
    expect(floating).toContain("open={modelOpen}");
    expect(floating).toContain('data-testid="translation-model-panel"');
    const field = settings.slice(settings.indexOf("<div style={styles.modelField}>"), floatingStart);
    expect(field).not.toContain('data-testid="translation-model-panel"');
    expect(field).not.toContain("role=\"listbox\"");
    expect(settings).toMatch(/modelPanel:\s*\{[^}]*minWidth:\s*0/);
    expect(settings).not.toMatch(/modelPanel:\s*\{[^}]*marginTop/);
    // Esc 在触发按钮（不在 Portal 子树内）上只关闭模型列表，不能再关掉设置页。
    const triggerStart = settings.indexOf('data-testid="translation-model-trigger"');
    const triggerEnd = settings.indexOf("<AnchoredPopover", triggerStart);
    const trigger = settings.slice(triggerStart, triggerEnd);
    expect(trigger).toContain('event.key !== "Escape"');
    expect(trigger).toContain("event.stopPropagation()");
    expect(trigger).toContain("setModelOpen(false)");
  });

  it("翻译浮层常驻：失焦/悬停不关闭、以非激活方式显示、导航换页重建", () => {
    const main = read("packages/shell/src/main/chromePopover.ts");
    expect(main).toContain("isPersistentPopover");
    expect(main).toContain("showInactive");
    expect(main).toContain("if (persistent) return;");
    expect(main).toContain("if (!persistent) startPolling(screenApi);");
    expect(main).toContain("sessionKeyOf");
  });
});
