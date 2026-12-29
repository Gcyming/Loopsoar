/**
 * 主窗口外拖入的任意类型文件：必须新建标签页显示，不能白屏、不能弹系统对话框。
 *
 * 分两层验证：
 *   ① BrowserHost.openLocalPreview（假 View，无 electron）：登记预览页、加载真的 file:// 地址、
 *      图片原文件与生成的 HTML 页都走同一通道；
 *   ② BrowserHost.handleLocalFilePath：只有已登记的预览白名单放行，未登记的 file:// 仍被守卫拦
 *      （fail-closed 不破）；非浏览器来源的 webContents 直接被拒。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { BrowserHost, type HostView } from "../../packages/shell/src/main/browserHost.ts";

interface FakeView extends HostView {
  navigated: string[];
}

function makeHost(extraDeps: Record<string, unknown> = {}) {
  const created: FakeView[] = [];
  const previews: Array<{ webContentsId: number; url: string; active: boolean }> = [];
  const drops: Array<{ file: string; sessionId: string }> = [];
  const host = new BrowserHost({
    createView: (): HostView => {
      const view: FakeView = {
        navigated: [],
        setBounds() {},
        setVisible() {},
        webContents: {
          id: 100 + created.length,
          async loadURL(url: string) {
            view.navigated.push(url);
          },
          getURL: () => view.navigated[view.navigated.length - 1] ?? "",
          async capturePage() {
            return { toPNG: () => Buffer.from("png") };
          },
          async executeJavaScript() {
            return "";
          },
          on() {},
          close() {},
        },
      } as unknown as FakeView;
      created.push(view);
      return view;
    },
    attachView: () => {},
    detachView: () => {},
    getWindowSize: () => ({ width: 1360, height: 860 }),
    onLocalPreview: (webContentsId: number, url: string, active: boolean) => previews.push({ webContentsId, url, active }),
    onLocalFileDrop: (file: string, sessionId: string) => drops.push({ file, sessionId }),
    ...extraDeps,
  });
  return { host, created, previews, drops };
}

function tempFile(name: string, content: string | Buffer): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-open-preview-"));
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

describe("输入框外拖入：任意类型都开新标签页", () => {
  it("图片原文件：登记预览页并加载 file:// 地址", async () => {
    const { host, created, previews } = makeHost();
    const file = tempFile("pic.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const result = await host.openLocalPreview(file, undefined, "pic.png");
    expect(result.ok).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0].navigated[0]).toBe(pathToFileURL(file).href);
    expect(previews).toEqual([{ webContentsId: 100, url: pathToFileURL(file).href, active: true }]);
  });

  it("生成的 HTML 预览页：同样是已登记的本地预览（data:/file: 白名单只认这一种）", async () => {
    const { host, previews } = makeHost();
    const page = tempFile("preview.html", "<!doctype html><title>t</title>");
    const result = await host.openLocalPreview(page, undefined, "notes.ts");
    expect(result.ok).toBe(true);
    expect(previews[0].url).toBe(pathToFileURL(page).href);
  });

  it("预览引用源文件作为受控资源：关闭标签时一并注销白名单", async () => {
    const { host, previews } = makeHost();
    const page = tempFile("preview.html", "<!doctype html><video controls></video>");
    const source = tempFile("clip.mp4", Buffer.from("fake-mp4"));
    const result = await host.openLocalPreview(page, undefined, "clip.mp4", { assets: [source] });
    expect(result.ok).toBe(true);
    expect(previews).toEqual([
      { webContentsId: 100, url: pathToFileURL(page).href, active: true },
      { webContentsId: 100, url: pathToFileURL(source).href, active: true },
    ]);
    await host.closeTab(result.tabId!);
    expect(previews.slice(-2)).toEqual([
      { webContentsId: 100, url: pathToFileURL(page).href, active: false },
      { webContentsId: 100, url: pathToFileURL(source).href, active: false },
    ]);
  });

  it("loadURL 失败：返回 ok:false + error，标签状态记为失败而不是静默空白", async () => {
    const { host } = makeHost({
      createView: (): HostView =>
        ({
          setBounds() {},
          webContents: {
            id: 7,
            async loadURL() {
              throw new Error("ERR_FILE_NOT_FOUND");
            },
            getURL: () => "",
            on() {},
            close() {},
          },
        }) as unknown as HostView,
    });
    const result = await host.openLocalPreview("D:/missing.txt", undefined, "missing");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("ERR_FILE_NOT_FOUND");
  });
});

describe("网页里拖入本地文件：只接管 Office，且不接管预览标签自己", () => {
  it("普通标签拖入 Office 文档：派发给壳层预览（同一路径 2 秒内只派发一次）", async () => {
    const { host, created, drops } = makeHost();
    await host.newTab("https://example.com/");
    const id = Number((created[0].webContents as { id?: number }).id ?? -1);
    const file = tempFile("a.docx", "docx");
    expect(host.handleLocalFilePath(id, file)).toBe(true);
    expect(host.handleLocalFilePath(id, file)).toBe(true);
    expect(drops).toEqual([{ file, sessionId: expect.any(String) }]);
  });

  it("已登记的预览标签自身导航：不算用户拖放（不重复开预览）", async () => {
    const { host, created, drops } = makeHost();
    const file = tempFile("a.pdf", "%PDF-1.4\n");
    await host.openLocalPreview(file, undefined, "a");
    const id = Number(created[0].webContents.id);
    expect(host.handleLocalFilePath(id, file)).toBe(false);
    expect(drops).toEqual([]);
  });

  it("未登记的文件类型（非 Office）不被当作文档接管", async () => {
    const { host, created } = makeHost();
    await host.newTab("https://example.com/");
    const id = Number((created[0].webContents as { id?: number }).id ?? -1);
    expect(host.handleLocalFilePath(id, "D:/work/notes.txt")).toBe(false);
  });

  it("非本宿主标签的 webContents：直接拒绝", () => {
    const { host } = makeHost();
    expect(host.handleLocalFilePath(999, "D:/work/a.docx")).toBe(false);
  });
});
