/**
 * 自动更新界面守卫：设置·关于面板、状态栏入口与 App 接线不得退化成
 * “只有检查/下载两个按钮、取消不可达、进度只剩百分比”的旧版本。
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), "utf8");

describe("自动更新界面完整性守卫", () => {
  const about = read("packages/ui/src/AboutToolsSection.tsx");
  const status = read("packages/ui/src/StatusBar.tsx");
  const bottom = read("packages/ui/src/AppBottomPanels.tsx");
  const app = read("packages/ui/src/App.tsx");

  it("关于页接齐检查/下载/取消/安装四条动作，且错误与数据导出提示分离", () => {
    expect(about).toContain("api.update.status()");
    expect(about).toContain('api.on("update:state"');
    expect(about).toContain("api.update.check()");
    expect(about).toContain("api.update.download()");
    expect(about).toContain("api.update.cancel()");
    expect(about).toContain("api.update.install()");
    expect(about).toContain("updateActionError");
    expect(about).toContain("dataMessage");
  });

  it("关于页覆盖取消中、安装重试、下载重试与错误码本地化", () => {
    expect(about).toContain('case "cancelling"');
    expect(about).toContain('case "downloaded"');
    expect(about).toContain('case "installing"');
    expect(about).toContain('update.errorStage === "download"');
    expect(about).toContain('update.errorStage === "install"');
    expect(about).toContain("settings.about.update.retryCheck");
    expect(about).toContain("settings.about.update.retryDownload");
    expect(about).toContain("settings.about.update.retryInstall");
    expect(about).toContain("ERROR_KEYS");
    expect(about).toContain("installer-launch");
  });

  it("关于页展示完整进度、通道、检查时间与更新说明", () => {
    expect(about).toContain("transferredBytes");
    expect(about).toContain("totalBytes");
    expect(about).toContain("bytesPerSecond");
    expect(about).toContain("remainingMs");
    expect(about).toContain("role=\"progressbar\"");
    expect(about).toContain("releaseNotes");
    expect(about).toContain("checkedAt");
    expect(about).toContain("update?.channel");
    expect(about).toContain("update?.currentVersion");
  });

  it("状态栏订阅更新事件并打开设置·关于，不把高频进度抬到 App", () => {
    expect(status).toContain('api.on("update:state"');
    expect(status).toContain('data-testid="status-update"');
    expect(status).toContain("onOpenUpdate");
    expect(status).toContain('case "available"');
    expect(status).toContain('case "downloading"');
    expect(status).toContain('case "cancelling"');
    expect(status).toContain('case "downloaded"');
    expect(status).toContain('case "installing"');
    expect(status).toContain('case "error"');
    expect(bottom).toContain("api={api}");
    expect(bottom).toContain("onOpenUpdate={onOpenUpdate}");
    expect(app).toContain('onOpenUpdate={() => openSettings("about")}');
  });
});
