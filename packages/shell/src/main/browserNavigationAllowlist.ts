/**
 * 浏览器导航白名单与 window.open 逃逸防护（从 electronBrowser.ts 抽出，纯函数、可单测）。
 *
 * 为什么单独成文件：
 *   · 这几条判定是「网页能把应用带到哪里去」的全部边界，值得被单独审阅与回归；
 *   · electronBrowser.ts 已超过模块体量预算（tests/guards/source-size.spec.ts），
 *     而请求守卫与导航白名单本来就是同一套语义的两半，放在一起才看得清。
 */
import { lookup } from "node:dns/promises";

/** 默认 DNS 解析：只把地址交给守卫，解析失败返回空数组（守卫按 fail-closed 拦截）。 */
export async function defaultResolveIps(host: string): Promise<string[]> {
  try {
    const rows = await lookup(host, { all: true });
    return rows.map((row) => row.address);
  } catch {
    return [];
  }
}

/* ───────────────────────── window.open 逃逸防护（可单测） ───────────────────────── */

/**
 * 新标签 URL 白名单：window.open / target=_blank 只允许 http(s)。
 * 为什么必须白名单：网页里的 `window.open("file:///…")`、`javascript:`、`loopsoar://…`
 * 一旦被 Electron 默认处理，就能打开本地文件或应用内页面（浏览器桥逃逸攻击路径之一）。
 */
export function isNewTabUrlAllowed(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    // 相对地址 / 空串 / 非法串：没有可信协议，一律不放行
    return false;
  }
}

/**
 * 标签页内**允许**主导航的协议：只有网页地址与空白页。
 *
 * 为什么必须显式拦截：页面上一个 `<a href="bitbrowser://…">` 或脚本改 location 到自定义协议时，
 * Chromium 会把请求交给操作系统；Windows 找不到注册程序就弹出「获取打开此'bitbrowser'链接的应用」
 * 系统对话框（用户 m04220 截图）。这类跳转既不是用户要的页面，也把浏览器变成了协议启动器，
 * 有被网页静默唤起本机应用的风险 —— 一律阻止，且不弹任何应用内提示（与 window.open 的处理一致）。
 */
export function isInTabNavigationAllowed(url: string): boolean {
  if (!url) return true;
  if (url === "about:blank") return true;
  try {
    const parsed = new URL(url);
    // blob: 是页面自建内容（PDF 预览/媒体），没有 OS 交互；其余非网页协议一律挡掉。
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "blob:";
  } catch {
    // 非法串交给 Chromium 自己报错，不在这里吞掉。
    return true;
  }
}

/**
 * Chromium 内部协议（内置 PDF 查看器扩展 / 调试器 / 浏览器界面）：网页 JS 无法把它们
 * 当成可访问资源加载，与请求守卫 createBrowserRequestPolicy 的放行口径保持一致。
 */
export function isChromiumInternalNavigation(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === "chrome-extension:" || protocol === "chrome:" || protocol === "devtools:";
  } catch {
    return false;
  }
}

/**
 * 标签页内的导航（主导航 + 子框架）是否放行：网页协议/空白页 + Chromium 内部协议。
 *
 * 为什么子框架这几条不能一起挡（用户 2026-12-15：office 文档有工具栏外壳、正文全空）：
 * Electron 的内置 PDF 查看器把文档放进 `chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/<guid>`
 * 子框架里渲染，这个子框架导航会触发 will-frame-navigate；若只认 http/https/blob，
 * 它会被 preventDefault 掉 —— 查看器工具栏正常显示（主框架是扩展页），PDFium 却永远拿不到文档。
 */
export function isTabNavigationAllowedOrInternal(url: string): boolean {
  return isInTabNavigationAllowed(url) || isChromiumInternalNavigation(url);
}

/**
 * 可测的 window.open 处理器工厂（抽出纯逻辑，不依赖 electron 实例）：
 *   - 无论 URL 是什么都返回 { action: "deny" }，绝不产生 Electron 独立窗口；
 *   - 仅 http(s) 转成应用内新标签（openInNewTab），其余协议静默忽略。
 */
export function createWindowOpenHandler(
  openInNewTab: (url: string) => void,
): (details: { url: string }) => { action: "deny" } {
  return ({ url }) => {
    if (isNewTabUrlAllowed(url)) openInNewTab(url);
    return { action: "deny" };
  };
}
