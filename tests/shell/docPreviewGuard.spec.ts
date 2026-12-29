/**
 * 文档预览页不得被请求守卫拦掉（用户 2026-12-13：办公文档显示本地文件被拦截）。
 *
 * 回归重点不是「能不能放行」，而是**顺序**：本地预览白名单必须先于主导航协议拦截。
 * data:/file: 不在标签导航白名单里，一旦主导航拦截先跑，已登记的预览页会被 cancel，
 * 页面就变成 ERR_BLOCKED_BY_CLIENT(-20)。
 */
import { describe, expect, it, vi } from "vitest";
import { decideEarlyRequest } from "../../packages/shell/src/main/electronBrowser.ts";
import {
  isLocalPreviewRegistered,
  markLocalPreview,
} from "../../packages/shell/src/main/browserPreviewGuard.ts";

const PREVIEW_URL = "data:text/html;charset=utf-8,%3Cdiv%3Eloading%3C%2Fdiv%3E";
const PREVIEW_PDF = "file:///D:/docs/report.pdf";

describe("请求守卫第一段判定", () => {
  it("同一预览资源被多个标签登记时按标签独立注销", () => {
    const url = "file:///C:/Users/me/AppData/Roaming/loopsoar/local-preview/assets/shared.svg";
    markLocalPreview(11, url, true);
    markLocalPreview(22, url, true);
    expect(isLocalPreviewRegistered(url, 11)).toBe(true);
    expect(isLocalPreviewRegistered(url, 22)).toBe(true);
    markLocalPreview(11, url, false);
    expect(isLocalPreviewRegistered(url, 11)).toBe(false);
    expect(isLocalPreviewRegistered(url, 22)).toBe(true);
    markLocalPreview(22, url, false);
  });

  it("已登记的预览页（data: 加载页）放行，不被协议拦截吃掉", () => {
    const decision = decideEarlyRequest({
      url: PREVIEW_URL,
      webContentsId: 42,
      resourceType: "mainFrame",
      isRegisteredPreview: (url, id) => url === PREVIEW_URL && id === 42,
    });
    expect(decision).toEqual({ kind: "allow" });
  });

  it("已登记的预览页（file:// PDF）放行", () => {
    const decision = decideEarlyRequest({
      url: PREVIEW_PDF,
      webContentsId: 7,
      resourceType: "mainFrame",
      isRegisteredPreview: (url, id) => url === PREVIEW_PDF && id === 7,
    });
    expect(decision).toEqual({ kind: "allow" });
  });

  it("未登记的 data:/file: 主导航仍被拦（fail-closed 不破）", () => {
    expect(
      decideEarlyRequest({
        url: "data:text/html,<script>alert(1)</script>",
        webContentsId: 1,
        resourceType: "mainFrame",
        isRegisteredPreview: () => false,
      }),
    ).toEqual({ kind: "cancel" });

    expect(
      decideEarlyRequest({
        url: "file:///C:/Windows/win.ini",
        webContentsId: 1,
        resourceType: "mainFrame",
        isRegisteredPreview: () => false,
      }),
    ).toEqual({ kind: "cancel" });
  });

  it("登记了 URL 但 webContentsId 不匹配：不放行（双重命中才算预览）", () => {
    expect(
      decideEarlyRequest({
        url: PREVIEW_URL,
        webContentsId: 999,
        resourceType: "mainFrame",
        isRegisteredPreview: (url, id) => url === PREVIEW_URL && id === 42,
      }),
    ).toEqual({ kind: "cancel" });
  });

  it("本地文件被壳层接管：取消原始导航（不是放行，避免白页）", () => {
    const onLocalFileRequest = vi.fn(() => true);
    expect(
      decideEarlyRequest({
        url: "file:///D:/docs/drag.xlsx",
        webContentsId: 5,
        resourceType: "mainFrame",
        isRegisteredPreview: () => false,
        onLocalFileRequest,
      }),
    ).toEqual({ kind: "cancel" });
    expect(onLocalFileRequest).toHaveBeenCalledWith(5, "file:///D:/docs/drag.xlsx");
  });

  /**
   * PDF 查看器的真实场景（用户 2026-12-14：文档拖入后一片空白）。
   *
   * Chromium 内置 PDF 查看器由**独立扩展进程**发起 PDF 数据请求，
   * Electron 上报的 webContentsId 与打开它的标签不同 —— 按 id 精确匹配的白名单
   * 永远命不中，数据取不到，界面只剩查看器空壳（工具栏在、内容全白）。
   * 因此白名单必须能按「目录」判定。
   */
  it("自家预览目录内的 file:// 放行（PDF 查看器数据请求走这里）", () => {
    const previewPdf = "file:///C:/Users/me/AppData/Roaming/loopsoar/office-preview/abc123.pdf";
    const decision = decideEarlyRequest({
      url: previewPdf,
      // 故意给一个与「打开它的标签」不同的 id：模拟扩展进程发起请求
      webContentsId: 9999,
      resourceType: "other",
      isRegisteredPreview: () => false,
      isOwnPreviewFile: (url) => url === previewPdf,
    });
    expect(decision).toEqual({ kind: "allow" });
  });

  it("目录外的 file:// 不被第一段放行（交给后续策略拦掉）", () => {
    /**
     * 非 mainFrame 请求第一段只做「放行或交给后续策略」：`continue` 表示落到
     * createBrowserRequestPolicy，而那里的协议白名单只有 http/https/ws/wss，
     * file: 必然被 block。所以这里断言 continue（不是 cancel）才是正确契约。
     */
    expect(
      decideEarlyRequest({
        url: "file:///C:/Windows/win.ini",
        webContentsId: 1,
        resourceType: "other",
        isRegisteredPreview: () => false,
        isOwnPreviewFile: () => false,
      }),
    ).toEqual({ kind: "continue" });
    // 目录外的 file: 若作为主导航，则第一段直接取消
    expect(
      decideEarlyRequest({
        url: "file:///C:/Windows/win.ini",
        webContentsId: 1,
        resourceType: "mainFrame",
        isRegisteredPreview: () => false,
        isOwnPreviewFile: () => false,
      }),
    ).toEqual({ kind: "cancel" });
  });

  it("自定义协议主导航照旧拦截（Windows 不再弹「没有可打开的应用」）", () => {
    expect(
      decideEarlyRequest({
        url: "bitbrowser://open?id=1",
        webContentsId: 1,
        resourceType: "mainFrame",
        isRegisteredPreview: () => false,
      }),
    ).toEqual({ kind: "cancel" });
  });

  /**
   * 用户 m04134 的截图：Office 转换进度页显示成「请求被拦截 / ERR_BLOCKED_BY_CLIENT(-20)」。
   *
   * 原因是那段进度页是 `data:text/html;charset=utf-8,...`，而标签导航白名单只有
   * http/https/ws/wss —— data: 主导航一律被 cancel，用户看到的是浏览器自己的错误页，
   * 于是「文档加载失败」。现在放行带主进程标记的预览页，其余 data: 照旧拦。
   */
  it("应用自造的 data: 预览页放行（转换进度页不再被拦成 ERR_BLOCKED_BY_CLIENT）", () => {
    const loadingPage = `data:text/html;charset=utf-8,${encodeURIComponent(
      '<!doctype html><html lang="zh-CN" data-loopsoar-preview="1"><body>正在准备</body></html>',
    )}`;
    for (const resourceType of ["mainFrame", undefined]) {
      expect(
        decideEarlyRequest({
          url: loadingPage,
          webContentsId: 3,
          ...(resourceType ? { resourceType } : {}),
          // 故意不登记：放行不能只靠「已登记」这条容易错位的判定
          isRegisteredPreview: () => false,
        }),
      ).toEqual({ kind: "allow" });
    }
  });

  it("没有预览标记的 data: 页面仍然被拦（白名单不放宽）", () => {
    expect(
      decideEarlyRequest({
        url: "data:text/html,<h1>hello</h1>",
        webContentsId: 3,
        resourceType: "mainFrame",
        isRegisteredPreview: () => false,
      }),
    ).toEqual({ kind: "cancel" });
  });

  it("预览标记只对主框架生效：子资源里的 data: 走后续策略", () => {
    expect(
      decideEarlyRequest({
        url: 'data:text/html,%3Chtml%20data-loopsoar-preview%3D%221%22%3E',
        webContentsId: 3,
        resourceType: "subFrame",
        isRegisteredPreview: () => false,
      }),
    ).toEqual({ kind: "continue" });
  });

  it("普通网页与非主导航请求交给后续策略判定", () => {
    expect(
      decideEarlyRequest({
        url: "https://example.com/",
        webContentsId: 1,
        resourceType: "mainFrame",
        isRegisteredPreview: () => false,
      }),
    ).toEqual({ kind: "continue" });

    expect(
      decideEarlyRequest({
        url: "data:image/png;base64,AAAA",
        webContentsId: 1,
        resourceType: "image",
        isRegisteredPreview: () => false,
      }),
    ).toEqual({ kind: "continue" });
  });
});
