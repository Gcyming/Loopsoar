/**
 * 任意类型本地文件的标签页预览（用户：拖到输入框外要「正常显示」，不能白屏/弹系统对话框）。
 *
 * 覆盖：
 *   ① 类型判定：图片按扩展名、含 NUL 视为二进制、其余按文本；
 *   ② 文本预览页：正文/文件名转义，截断时明确说明，CSP 禁止执行；
 *   ③ 文件信息页：二进制也给可读信息，不是空白；
 *   ④ prepareLocalFilePreview：图片直接返回原路径，文本/其它生成缓存 HTML，大小上限生效，
 *      同一文件第二次命中同一页，不存在/目录返回可读错误而不是抛异常。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  escapeHtml,
  formatBytes,
  localPreviewKind,
  prepareLocalFilePreview,
  renderFileInfoPage,
  renderTextPreviewPage,
} from "../../packages/shell/src/main/localFilePreview.ts";

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-local-preview-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("本地文件预览：类型判定", () => {
  it("图片扩展名走 image（与附件缩略图同一白名单），大小写不敏感", () => {
    for (const file of ["a.png", "b.JPG", "c.jpeg", "d.webp", "e.gif"]) {
      expect(localPreviewKind(file, Buffer.from("whatever"))).toBe("image");
    }
  });

  it("含 NUL 字节视为二进制，其余按文本", () => {
    expect(localPreviewKind("a.exe", Buffer.from([0x4d, 0x5a, 0x00, 0x01]))).toBe("binary");
    expect(localPreviewKind("a.ts", Buffer.from("const a = 1;\n"))).toBe("text");
    expect(localPreviewKind("a.log", Buffer.alloc(0))).toBe("text");
  });
});

describe("本地文件预览：页面渲染", () => {
  it("escapeHtml 覆盖五个字符，防止预览内容变成可执行页面", () => {
    expect(escapeHtml(`<img src=x onerror="alert('1')">&`)).toBe("&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;");
  });

  it("文本页转义正文，截断时说明原始大小", () => {
    const page = renderTextPreviewPage({
      title: "a<b>.md",
      file: "D:/work/a<b>.md",
      text: "<script>alert(1)</script>",
      truncated: true,
      size: 1024 * 1024,
    });
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(page).not.toContain("<script>alert(1)</script>");
    expect(page).toContain("已截断");
    expect(page).toContain("1.0 MB");
    expect(page).toContain("a&lt;b&gt;.md");
    expect(page).toContain("default-src 'none'");
  });

  it("未截断的文本页不显示截断提示", () => {
    const page = renderTextPreviewPage({ title: "a.txt", file: "D:/a.txt", text: "hello", truncated: false, size: 5 });
    expect(page).not.toContain("已截断");
    expect(page).toContain("hello");
  });

  it("二进制信息页给出大小与修改时间，而不是空白", () => {
    const page = renderFileInfoPage({
      title: "setup.exe",
      file: "D:/work/setup.exe",
      size: 2048,
      mtime: new Date("2026-01-02T03:04:05Z"),
    });
    expect(page).toContain("setup.exe");
    expect(page).toContain("2.0 KB");
    expect(page).toContain("无法在应用内预览");
    expect(page).toContain("default-src 'none'");
  });

  it("formatBytes 走 1024 进制并保留可读精度", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(999)).toBe("999 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1024 * 1024 * 3.5)).toBe("3.5 MB");
  });
});

describe("本地文件预览：prepareLocalFilePreview", () => {
  it("图片直接返回原文件路径（交给 Chromium 渲染）", () => {
    const dir = tempDir();
    const file = path.join(dir, "pic.png");
    fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const result = prepareLocalFilePreview(file, { previewDir: path.join(dir, "preview") });
    expect(result).toMatchObject({ ok: true, kind: "image", url: path.resolve(file), title: "pic.png" });
  });

  it("文本文件生成 HTML 预览页，重复调用命中同一页", () => {
    const dir = tempDir();
    const file = path.join(dir, "notes.ts");
    fs.writeFileSync(file, "export const a = 1;\n");
    const previewDir = path.join(dir, "preview");
    const first = prepareLocalFilePreview(file, { previewDir });
    expect(first.ok).toBe(true);
    expect(first.kind).toBe("text");
    const page = fs.readFileSync(first.url!, "utf8");
    expect(page.replace(/<[^>]+>/g, "")).toContain("export const a = 1;");
    const second = prepareLocalFilePreview(file, { previewDir });
    expect(second.url).toBe(first.url);
    // 文件改动后缓存键变化，生成新页
    fs.writeFileSync(file, "export const a = 2;\n");
    const third = prepareLocalFilePreview(file, { previewDir });
    expect(third.url).not.toBe(first.url);
    expect(fs.readFileSync(third.url!, "utf8").replace(/<[^>]+>/g, "")).toContain("export const a = 2;");
  });

  it("二进制文件生成信息页（不是空白页）", () => {
    const dir = tempDir();
    const file = path.join(dir, "blob.bin");
    fs.writeFileSync(file, Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const result = prepareLocalFilePreview(file, { previewDir: path.join(dir, "preview") });
    expect(result).toMatchObject({ ok: true, kind: "binary", title: "blob.bin" });
    expect(fs.readFileSync(result.url!, "utf8")).toContain("无法在应用内预览");
  });

  it("超长文本只预览前 512KB 并标注截断", () => {
    const dir = tempDir();
    const file = path.join(dir, "big.log");
    fs.writeFileSync(file, "x".repeat(600 * 1024));
    const result = prepareLocalFilePreview(file, { previewDir: path.join(dir, "preview") });
    const page = fs.readFileSync(result.url!, "utf8");
    expect(page).toContain("已截断");
  });

  it("不存在/目录/不可读：返回 ok:false + 可读错误，不抛异常", () => {
    const dir = tempDir();
    const missing = prepareLocalFilePreview(path.join(dir, "nope.txt"), { previewDir: path.join(dir, "preview") });
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain("无法读取文件");
    const asDir = prepareLocalFilePreview(dir, { previewDir: path.join(dir, "preview") });
    expect(asDir).toEqual({ ok: false, error: "目标不是文件" });
  });
});
