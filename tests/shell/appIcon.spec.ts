import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { resolveAppIconPath } from "../../packages/shell/src/main/appIcon.ts";

const ROOT = process.cwd();

describe("应用图标路径探测（dist/src/打包三种目录深度）", () => {
  it("dist bundle 运行（__dirname = packages/shell/dist）能找到 shell/resources/icon.ico", () => {
    const found = resolveAppIconPath({
      dirname: path.join(ROOT, "packages/shell/dist"),
      platform: "win32",
    });
    expect(found).toBeTruthy();
    expect(found).toBe(path.join(ROOT, "packages", "shell", "resources", "icon.ico"));
    expect(fs.existsSync(found as string)).toBe(true);
  });

  it("src 运行（__dirname = packages/shell/src/main）同样能找到", () => {
    const found = resolveAppIconPath({
      dirname: path.join(ROOT, "packages/shell/src/main"),
      platform: "win32",
    });
    expect(found).toBe(path.join(ROOT, "packages", "shell", "resources", "icon.ico"));
  });

  it("打包后从 resourcesPath 探测；非 Windows 优先 png", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-icon-"));
    fs.writeFileSync(path.join(dir, "icon.png"), "png");
    fs.writeFileSync(path.join(dir, "icon.ico"), "ico");
    const onLinux = resolveAppIconPath({ dirname: path.join(dir, "nope"), resourcesPath: dir, platform: "linux" });
    expect(onLinux).toBe(path.join(dir, "icon.png"));
    const onWindows = resolveAppIconPath({ dirname: path.join(dir, "nope"), resourcesPath: dir, platform: "win32" });
    expect(onWindows).toBe(path.join(dir, "icon.ico"));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("都没有时返回 undefined（调用方保留 Electron 兜底）", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-icon-empty-"));
    expect(resolveAppIconPath({ dirname: dir, platform: "win32" })).toBeUndefined();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("主进程接线：Windows 开发态与打包态都设品牌 AUMID，主窗口/会话窗口都传图标", () => {
    const src = fs.readFileSync(path.join(ROOT, "packages/shell/src/main/index.ts"), "utf8");
    const paths = fs.readFileSync(path.join(ROOT, "packages/shell/src/main/mainPaths.ts"), "utf8");
    const mainWindow = fs.readFileSync(path.join(ROOT, "packages/shell/src/main/mainWindowFactory.ts"), "utf8");
    const brand = fs.readFileSync(path.join(ROOT, "packages/shell/src/shared/brand.ts"), "utf8");
    expect(brand).toContain('APP_ID = "com.loopsoar.app"');
    // 开发态（pnpm dev 直接跑 electron.exe）也必须设品牌 AUMID：
    //   · 不设时 Windows 11 任务栏按 electron.exe 的身份取图标，窗口的 icon 选项只在标题栏生效，
    //     任务栏显示的是 Electron 原子图标（用户实机复现，PrintWindow 实拍任务栏确认）；
    //   · 设成 com.loopsoar.app 后 dev 任务栏同样显示 Loopsoar 图标（探针实拍确认），
    //     且分组身份与打包版一致（打包版本来就是同一个 appId）。
    // 旧实现用 `&& app.isPackaged` 只在打包态设，正是 dev 任务栏回退成 Electron 图标的原因。
    expect(src).toContain('if (process.platform === "win32") app.setAppUserModelId(APP_ID);');
    expect(src).not.toContain('process.platform === "win32" && app.isPackaged) app.setAppUserModelId');
    expect(paths).toContain("resolveAppIconPath(");
    expect(mainWindow).toContain("icon: appIcon,");
    // 会进任务栏的会话栏独立窗口也要图标（否则显示 Electron 默认）
    expect(src).toContain("icon: iconPath(),");
  });
});
