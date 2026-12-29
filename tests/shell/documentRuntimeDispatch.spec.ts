/**
 * documents 域的任意类型入口（documents:open）：拖到输入框外的文件必须开新标签页预览。
 *
 * 覆盖：
 *   ① Office/PDF：走 prepareOfficePreview → PDF 预览（已有能力，回归保证）；
 *   ② 图片/文本/二进制：走 localFilePreview 生成的页面，仍是同一个本地预览通道；
 *   ③ 失败（文件不存在）：返回 ok:false + 可读错误并提示，不抛异常、不留空白标签。
 * 用假 BrowserHost（不 import electron），warm:false 防止真的拉起 LibreOffice。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { createDocumentRuntime } from "../../packages/shell/src/main/documentRuntime.ts";
import type { BrowserHost } from "../../packages/shell/src/main/browserHost.ts";

interface PreviewCall {
  file: string;
  title?: string;
  tabId?: string;
  assets?: string[];
}

function fakeHost(): { host: BrowserHost; calls: PreviewCall[] } {
  const calls: PreviewCall[] = [];
  const host = {
    async openLocalPreview(
      file: string,
      _sessionId?: string,
      title?: string,
      options: { tabId?: string; assets?: string[] } = {},
    ) {
      calls.push({
        file,
        title,
        ...(options.tabId ? { tabId: options.tabId } : {}),
        ...(options.assets?.length ? { assets: options.assets } : {}),
      });
      return { ok: true, tabId: `tab-${calls.length}`, url: file.startsWith("data:") ? "data:" : pathToFileURL(file).href };
    },
  } as unknown as BrowserHost;
  return { host, calls };
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-doc-runtime-"));
}

describe("documents:open 任意类型分流", () => {
  it("文本文件：生成 HTML 预览页并在标签页显示", async () => {
    const dir = tempDir();
    const file = path.join(dir, "notes.md");
    fs.writeFileSync(file, "# 标题\n正文");
    const { host, calls } = fakeHost();
    const runtime = createDocumentRuntime({ getHost: () => host, dataDir: dir, warm: false });
    const result = await runtime.openAny(file);
    expect(result).toMatchObject({ ok: true, title: "notes.md" });
    expect(calls).toHaveLength(1);
    expect(calls[0].file.endsWith(".html")).toBe(true);
    const page = fs.readFileSync(calls[0].file, "utf8");
    expect(page).toContain("<h1>标题</h1>");
    expect(page).not.toContain("<pre># 标题</pre>");
  });

  it("图片：直接把原文件路径交给预览通道（Chromium 自己渲染）", async () => {
    const dir = tempDir();
    const file = path.join(dir, "pic.png");
    fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const { host, calls } = fakeHost();
    const runtime = createDocumentRuntime({ getHost: () => host, dataDir: dir, warm: false });
    await expect(runtime.openAny(file)).resolves.toMatchObject({ ok: true, title: "pic.png" });
    expect(calls[0].file).toBe(path.resolve(file));
  });

  it("PDF：复制到受控缓存 + 文档标题（不走 HTML 预览）", async () => {
    const dir = tempDir();
    const file = path.join(dir, "report.pdf");
    fs.writeFileSync(file, "%PDF-1.4\n%%EOF\n");
    const { host, calls } = fakeHost();
    const runtime = createDocumentRuntime({ getHost: () => host, dataDir: dir, warm: false });
    await expect(runtime.openAny(file)).resolves.toMatchObject({ ok: true, title: "report.pdf" });
    expect(calls).toHaveLength(1);
    expect(calls[0].file).not.toBe(file);
    expect(calls[0].file.startsWith(path.join(dir, "office-preview"))).toBe(true);
    expect(calls[0].file.endsWith(".pdf")).toBe(true);
  });

  it("文件不存在：ok:false + 可读错误，并提示用户；不打开标签页", async () => {
    const dir = tempDir();
    const notices: string[] = [];
    const { host, calls } = fakeHost();
    const runtime = createDocumentRuntime({ getHost: () => host, dataDir: dir, notify: (m) => notices.push(m), warm: false });
    const result = await runtime.openAny(path.join(dir, "missing.txt"), undefined, true);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("无法读取文件");
    expect(notices).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it("浏览器未就绪：明确报错而不是静默失败", async () => {
    const dir = tempDir();
    const runtime = createDocumentRuntime({ getHost: () => null, dataDir: dir, warm: false });
    await expect(runtime.openAny(path.join(dir, "a.txt"))).resolves.toEqual({ ok: false, error: "浏览器尚未就绪" });
  });

  it("onDrop（网页里拖入）同样走任意类型入口", async () => {
    const dir = tempDir();
    const file = path.join(dir, "data.csv");
    fs.writeFileSync(file, "a,b\n1,2\n");
    const { host, calls } = fakeHost();
    const runtime = createDocumentRuntime({ getHost: () => host, dataDir: dir, warm: false });
    runtime.onDrop(file, "session-1");
    // onDrop 是 fire-and-forget：等一轮微任务
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toHaveLength(1);
    // CSV 是审阅表格，不应再绕到 Office/LibreOffice 转换。
    expect(calls[0].file.endsWith(".html")).toBe(true);
    expect(fs.readFileSync(calls[0].file, "utf8")).toContain("<table");
  });

  it("音视频：预览页直接引用源文件，并把源路径作为标签专用资源传给宿主", async () => {
    const dir = tempDir();
    const file = path.join(dir, "voice sample.mp3");
    fs.writeFileSync(file, "ID3fake");
    const { host, calls } = fakeHost();
    const runtime = createDocumentRuntime({ getHost: () => host, dataDir: dir, warm: false });
    await expect(runtime.openAny(file)).resolves.toMatchObject({ ok: true, title: "voice sample.mp3" });
    expect(calls).toHaveLength(1);
    expect(calls[0].assets).toEqual([path.resolve(file)]);
    const page = fs.readFileSync(calls[0].file, "utf8");
    expect(page).toContain("<audio controls");
    expect(page).toContain(pathToFileURL(file).href);
  });
});
