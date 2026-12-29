import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_PREFERENCES } from "../../packages/core/src/preferences.ts";
import { SecuritySettingsFields } from "../../packages/ui/src/SettingsGeneralExtras.tsx";

const root = path.resolve(__dirname, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), "utf8");

describe("设置 · 桌面屏幕操作总开关", () => {
  it("权限页安全区实际渲染桌面屏幕操作总开关，关闭态可读", () => {
    const html = renderToStaticMarkup(
      React.createElement(SecuritySettingsFields, {
        prefs: { ...DEFAULT_PREFERENCES, desktopScreenOperationEnabled: false },
        onChange: () => undefined,
      }),
    );
    expect(html).toContain("桌面屏幕操作");
    expect(html).toContain("Windows 桌面上的屏幕观察、引导、代操作及相关请求一律停止");
    expect(html).toContain('data-testid="settings-desktop-screen-toggle"');
    expect(html).toContain('aria-pressed="false"');
  });

  it("权限设置提供开关并持久化 desktopScreenOperationEnabled", () => {
    const settings =
      read("packages/ui/src/Settings.tsx") +
      read("packages/ui/src/SettingsGeneralExtras.tsx");
    expect(settings).toContain("settings.permissions.desktopScreenOperation");
    expect(settings).toContain("prefs.desktopScreenOperationEnabled ?? true");
    expect(settings).toContain('testId="settings-desktop-screen-toggle"');
    expect(settings).toContain("onSave={(next) => void savePrefs(next)}");
  });

  it("左侧搜索可直达桌面屏幕操作开关", () => {
    const nav = read("packages/ui/src/SettingsNav.tsx");
    expect(nav).toContain('anchor: "desktopScreenOperation"');
    expect(nav).toContain("桌面屏幕");
    expect(nav).toContain("desktop screen");
  });

  it("主进程把偏好变化接到桌面运行时撤销，并给运行时空闲检查注入同一读取源", () => {
    const index = read("packages/shell/src/main/index.ts");
    expect(index).toContain("desktopScreenOperationEnabled");
    expect(index).toContain("disableDesktop()");
    expect(index).toContain("getDesktopEnabled");
  });
});
