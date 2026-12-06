/**
 * 品牌资源回归：图标表、PWA 图标必须齐全且非空。
 *
 * 为什么值得测：图标是「构建期从设计 SVG 生成 + 运行期内联」两段式，
 * 生成脚本漏一个文件不会报错，只会在界面上出现一个空白方块——
 * 这种失败必须由用例抓住，而不是靠人盯着屏幕看。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ICON_PATHS, type IconName } from "../../packages/mobile-ui/src/icons/index.js";

const root = path.resolve(__dirname, "../..");
const uiPublic = path.join(root, "packages/mobile-ui/public");
const svgDir = path.join(root, "packages/mobile-ui/src/icons/svg");

/** UI 里实际用到的语义名；漏一个就会有图标渲染成空白。 */
const REQUIRED: IconName[] = [
  "chat",
  "terminal",
  "files",
  "folder",
  "file",
  "settings",
  "menu",
  "more",
  "close",
  "check",
  "warning",
  "clock",
  "stop",
  "send",
  "plus",
  "refresh",
  "back",
  "todo",
  "think",
  "steer",
  "compact",
  "search",
  "code",
  "history",
  "help",
  "agent",
];

describe("品牌图标", () => {
  it("所有用到的语义图标都在表里，且有 viewBox 与非空内容", () => {
    for (const name of REQUIRED) {
      const icon = ICON_PATHS[name];
      expect(icon, `缺少图标：${name}`).toBeTruthy();
      // viewBox 必须逐项保留：设计图标不全是正方形画布，归一化会拉伸变形
      expect(icon.viewBox).toMatch(/^0 0 \d+ \d+$/);
      expect(icon.body.length, `图标 ${name} 内容为空`).toBeGreaterThan(20);
      // 颜色必须是 currentColor，否则跟随不了主题
      expect(icon.body).not.toMatch(/fill="#/);
      expect(icon.body).not.toMatch(/stroke="#/);
    }
  });

  it("设计源 SVG 都在仓库里（可重新生成）", () => {
    const files = fs.readdirSync(svgDir).filter((name) => name.endsWith(".svg"));
    expect(files.length).toBeGreaterThanOrEqual(20);
    for (const file of files) {
      const raw = fs.readFileSync(path.join(svgDir, file), "utf8");
      expect(raw).toContain("<svg");
      expect(raw).toContain("viewBox");
    }
  });

  it("PWA 图标齐全（原图 192/512/apple-touch/favicon + 生成的 maskable + svg 标）", () => {
    for (const file of ["icon-192.png", "icon-512.png", "apple-touch-icon.png", "favicon.ico"]) {
      const full = path.join(uiPublic, file);
      expect(fs.existsSync(full), `缺少 ${file}`).toBe(true);
      expect(fs.statSync(full).size).toBeGreaterThan(1000);
    }
    expect(fs.existsSync(path.join(uiPublic, "icon.svg"))).toBe(true);
    expect(fs.existsSync(path.join(uiPublic, "icon-maskable-512.png"))).toBe(true);
  });

  it("manifest 指向真实存在的图标，且主题色是品牌黑", () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(uiPublic, "manifest.webmanifest"), "utf8")) as {
      theme_color: string;
      background_color: string;
      display: string;
      orientation: string;
      icons: { src: string; purpose?: string }[];
    };
    expect(manifest.theme_color).toBe("#000000");
    expect(manifest.background_color).toBe("#000000");
    expect(manifest.display).toBe("standalone");
    expect(manifest.orientation).toBe("portrait");
    const purposes = manifest.icons.map((icon) => icon.purpose ?? "any");
    expect(purposes).toContain("any");
    expect(purposes).toContain("maskable");
    for (const icon of manifest.icons) {
      const file = path.join(uiPublic, icon.src.replace(/^\//, ""));
      expect(fs.existsSync(file), `manifest 指向的 ${icon.src} 不存在`).toBe(true);
    }
  });
});
