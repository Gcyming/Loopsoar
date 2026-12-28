/**
 * 登录凭据 preload 回归守卫：
 * 真实站点可能是「同源 iframe + 隐藏密码框/可见占位框 + 无文字脚本按钮 + form.submit()」。
 * 该组合无法用纯 Node DOM 单测覆盖，这里钉住关键实现边界；真实 Electron 行为由
 * scripts/e2e-credentials-legacy.mjs 与 scripts/e2e-credentials.mjs 验证。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const source = readFileSync(
  path.resolve(process.cwd(), "packages/shell/src/preload/browser.cjs"),
  "utf8",
);

describe("登录凭据 preload 兼容性守卫", () => {
  it("支持遍历同源 iframe，并把坐标换算回顶层浮层", () => {
    expect(source).toContain("function accessibleDocuments()");
    expect(source).toContain('doc.querySelectorAll("iframe, frame")');
    expect(source).toContain("frames[i].contentDocument");
    expect(source).toContain("function rectInTopFrame(el)");
    expect(source).toContain("win.frameElement");
  });

  it("识别隐藏真实字段与可见占位框，并兼容脚本登录按钮", () => {
    expect(source).toContain("function pairedInputOf(input)");
    expect(source).toContain('otherId === id + "_text"');
    expect(source).toContain("function revealPairedInput(real, proxy)");
    expect(source).toContain('input[type="button"]');
    expect(source).toContain("SECONDARY_CONTROL");
    expect(source).toContain("btn.hasAttribute(\"onclick\")");
  });

  it("登录成功确认等待稳定，失败回到登录页时不误弹保存密码", () => {
    expect(source).toContain("function hasHiddenLegacyLoginForm()");
    expect(source).toContain("missingSince");
    expect(source).toContain("now - a.missingSince >= 1500");
    expect(source).toContain("loginReturned");
    expect(source).toContain("destroyPanel();");
  });
});
