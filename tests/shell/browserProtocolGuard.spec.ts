import { describe, expect, it } from "vitest";
import { isInTabNavigationAllowed } from "../../packages/shell/src/main/electronBrowser.ts";
import { isTabNavigationAllowedOrInternal } from "../../packages/shell/src/main/browserNavigationAllowlist.ts";

describe("标签页内允许的导航协议", () => {
  it("http/https/空白页放行", () => {
    expect(isInTabNavigationAllowed("https://douyin.com")).toBe(true);
    expect(isInTabNavigationAllowed("http://localhost:3000/")).toBe(true);
    expect(isInTabNavigationAllowed("about:blank")).toBe(true);
    expect(isInTabNavigationAllowed("blob:https://a.example/123")).toBe(true);
  });

  it("自定义协议一律拦截（否则交给 Windows 会弹「没有可打开的应用」）", () => {
    expect(isInTabNavigationAllowed("bitbrowser://open?id=1")).toBe(false);
    expect(isInTabNavigationAllowed("mailto:someone@example.com")).toBe(false);
    expect(isInTabNavigationAllowed("file:///C:/Windows/win.ini")).toBe(false);
    expect(isInTabNavigationAllowed("javascript:alert(1)")).toBe(false);
  });

  it("空串与非法串不阻断（交给 Chromium 自己报错）", () => {
    expect(isInTabNavigationAllowed("")).toBe(true);
    expect(isInTabNavigationAllowed("不是网址")).toBe(true);
  });

  it("内置 PDF 查看器的 chrome-extension:// 子框架导航必须放行（否则外壳在、正文空）", () => {
    const pdfViewerFrame =
      "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/a17bea4e-308c-46fb-af70-682cfcdaafa6";
    expect(isTabNavigationAllowedOrInternal(pdfViewerFrame)).toBe(true);
    expect(isTabNavigationAllowedOrInternal("devtools://devtools/bundled/inspector.html")).toBe(true);
    // 普通网页协议与空白页照旧放行；本地文件与自定义协议仍被挡
    expect(isTabNavigationAllowedOrInternal("https://example.com/")).toBe(true);
    expect(isTabNavigationAllowedOrInternal("blob:https://a.example/1")).toBe(true);
    expect(isTabNavigationAllowedOrInternal("file:///C:/Windows/win.ini")).toBe(false);
    expect(isTabNavigationAllowedOrInternal("bitbrowser://open?id=1")).toBe(false);
    expect(isTabNavigationAllowedOrInternal("mailto:a@b.c")).toBe(false);
  });
});
