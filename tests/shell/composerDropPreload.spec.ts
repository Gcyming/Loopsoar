/**
 * 主窗口 preload 的文件拖放分流（用户：拖哪都别白屏、别弹系统对话框）。
 *
 * 三类回归：
 *   ① 输入框内：任何扩展名都变成 composer chip，绝不调 documents.open；
 *   ② 输入框外：统一走 documents.open（Office 转 PDF，其它类型由主进程分流预览）；
 *   ③ 落点判定：iframe / Shadow DOM / 文本节点 / 坐标兜底都能判成「内部」。
 * preload 是 CJS，Node 单测里 require("electron") 只得到可执行文件路径字符串，
 * 因此不装监听器、只导出纯函数（见 index.cjs 末尾的 module.exports）。
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const preload = require("../../packages/shell/src/preload/index.cjs") as {
  composerZoneAt: (input: {
    target?: unknown;
    x?: number;
    y?: number;
    elementFromPoint?: (x: number, y: number) => unknown;
    zones?: unknown[];
  }) => unknown;
  droppedFilePaths: (files: unknown[], getPath?: (file: unknown) => string) => string[];
  planFileDrop: (input: { inComposer: boolean; paths: string[] }) => { action: string; paths: string[] };
  uniquePaths: (paths: unknown[]) => string[];
};

/** 最小 DOM 桩：只需要 closest / nodeType / getBoundingClientRect 这几个被用到的行为。 */
function fakeElement(input: { zone?: boolean; rect?: { left: number; top: number; right: number; bottom: number } }) {
  const el = {
    nodeType: 1,
    closest: (selector: string) => (input.zone && selector === "[data-composer-dropzone]" ? el : null),
    getBoundingClientRect: () => input.rect ?? { left: 0, top: 0, right: 0, bottom: 0 },
  };
  return el;
}

function textNode(parent: unknown) {
  return { nodeType: 3, parentElement: parent };
}

describe("preload 拖放：输入框内外分流", () => {
  it("输入框内：任意扩展名（图片/Office/PDF/压缩包/代码）都进 composer，不打开文档", () => {
    for (const path of [
      "D:/work/a.png",
      "D:/work/report.docx",
      "D:/work/manual.pdf",
      "D:/work/bundle.zip",
      "D:/work/main.ts",
      "D:/work/noext",
    ]) {
      expect(preload.planFileDrop({ inComposer: true, paths: [path] })).toEqual({ action: "composer", paths: [path] });
    }
  });

  it("输入框外：任何类型都走打开本地文件（新标签页），不再只限 Office", () => {
    expect(preload.planFileDrop({ inComposer: false, paths: ["D:/work/a.txt"] })).toEqual({
      action: "open",
      paths: ["D:/work/a.txt"],
    });
    expect(preload.planFileDrop({ inComposer: false, paths: ["D:/work/a.docx", "D:/work/b.zip"] })).toEqual({
      action: "open",
      paths: ["D:/work/a.docx", "D:/work/b.zip"],
    });
  });

  it("取不到本地路径时给出 ignore，由调用方提示用户（不能静默丢）", () => {
    expect(preload.planFileDrop({ inComposer: true, paths: ["  ", ""] })).toEqual({ action: "ignore", paths: [] });
    expect(preload.planFileDrop({ inComposer: false, paths: [] })).toEqual({ action: "ignore", paths: [] });
  });

  it("路径去空白去重：同一文件重复拖入只处理一次", () => {
    expect(preload.uniquePaths([" a.txt ", "a.txt", "", "b.txt", null])).toEqual(["a.txt", "b.txt"]);
  });

  it("droppedFilePaths 丢弃解析不到路径的条目", () => {
    const files = [{ n: 1 }, { n: 2 }, { n: 3 }];
    expect(preload.droppedFilePaths(files, (file) => ((file as { n: number }).n === 2 ? "" : `D:/f${(file as { n: number }).n}.txt`))).toEqual([
      "D:/f1.txt",
      "D:/f3.txt",
    ]);
  });
});

describe("preload 拖放：落点判定兜底", () => {
  it("target 直接命中 dropzone", () => {
    expect(preload.composerZoneAt({ target: fakeElement({ zone: true }) })).not.toBeNull();
  });

  it("文本节点：从父元素起查", () => {
    expect(preload.composerZoneAt({ target: textNode(fakeElement({ zone: true })) })).not.toBeNull();
  });

  it("Shadow DOM / iframe：target.closest 取不到时用 elementFromPoint", () => {
    const zone = fakeElement({ zone: true });
    expect(
      preload.composerZoneAt({
        target: { nodeType: 1, closest: () => null },
        x: 10,
        y: 20,
        elementFromPoint: (x: number, y: number) => (x === 10 && y === 20 ? zone : null),
      }),
    ).toBe(zone);
  });

  it("elementFromPoint 也不可用时，落在 composer 的 bounding rect 内仍算内部", () => {
    const zone = fakeElement({ zone: true, rect: { left: 100, top: 100, right: 400, bottom: 300 } });
    expect(
      preload.composerZoneAt({ target: { nodeType: 1, closest: () => null }, x: 200, y: 200, zones: [zone] }),
    ).toBe(zone);
    expect(
      preload.composerZoneAt({ target: { nodeType: 1, closest: () => null }, x: 10, y: 10, zones: [zone] }),
    ).toBeNull();
  });

  it("没有坐标也没有命中：判为外部（不走 composer 分支）", () => {
    expect(preload.composerZoneAt({ target: { nodeType: 1, closest: () => null } })).toBeNull();
  });
});
