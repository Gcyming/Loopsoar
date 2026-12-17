/**
 * 输入框拖放的 UI 侧守卫（用户：拖进去必须变成附件 chip，拖放通道失效时也不能静默）。
 *
 * 逻辑在 packages/ui/src/composerDrop.ts（Composer 只挂 dropProps），这里覆盖：
 *   ① dropFallbackPlan：带 Files 必须 preventDefault 并起兜底，普通拖放不干预；
 *   ② Composer 仍保留 data-composer-dropzone（preload 的唯一判定依据）、挂 dropProps、
 *      preload 消息落点先 markHandled（同一次拖放不重复提示）、高亮用现有 BRAND token；
 *   ③ 「附件消息序列化 ↔ splitAttachments 往返」：
 *      tr("composer.insertAttachment") 写出的【附件】path【/附件】必须能原样拆回
 *      （含 Windows 反斜杠、带空格的中文文件名，中英文界面同一协议）。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { splitAttachments } from "../../packages/ui/src/attachments.ts";
import { DROP_FALLBACK_DELAY_MS, dropFallbackPlan } from "../../packages/ui/src/composerDrop.ts";
import { t } from "../../packages/ui/src/i18n.ts";

const ROOT = process.cwd();
const read = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), "utf8");

describe("Composer 拖放：dropzone 与 onDrop 兜底", () => {
  const composer = read("packages/ui/src/Composer.tsx");

  it("根节点保留 data-composer-dropzone（preload 的唯一判定依据）", () => {
    expect(composer).toContain('data-composer-dropzone="true"');
  });

  it("根节点挂 dropProps（拖放逻辑集中在 composerDrop.ts）", () => {
    expect(composer).toContain("{...fileDrop.dropProps}");
    expect(composer).toContain('useComposerFileDrop({ onUnavailable: () => notify(tr("composer.dropUnavailable")) })');
  });

  it("preload 消息落点先 markHandled：同一次拖放不会重复提示", () => {
    const add = composer.slice(composer.indexOf("const addAttachments ="), composer.indexOf("const addAttachments =") + 1200);
    expect(add).toContain("fileDrop.markHandled()");
    const source = read("packages/ui/src/composerDrop.ts");
    const mark = source.slice(source.indexOf("const markHandled"), source.indexOf("const markHandled") + 300);
    expect(mark).toContain("window.clearTimeout(timerRef.current)");
  });

  it("dragover 高亮、dragleave/drop 恢复，颜色用现有 BRAND token", () => {
    const source = read("packages/ui/src/composerDrop.ts");
    expect(source).toContain("const [dragActive, setDragActive] = React.useState(false)");
    expect(source).toContain("setDragActive(true)");
    expect(source).toContain("setDragActive(false)");
    expect(composer).toContain("fileDrop.dragActive");
    expect(composer).toContain("composerDragActive");
    const style = composer.slice(composer.indexOf("composerDragActive:"), composer.indexOf("composerDragActive:") + 300);
    expect(style).toContain("BRAND.ochre");
    expect(style).toContain("BRAND.ochreSoft");
  });

  it("dropFallbackPlan：带 Files 才 preventDefault + 起兜底，普通拖放不干预", () => {
    expect(dropFallbackPlan(["Files"])).toEqual({ preventDefault: true, armFallback: true });
    expect(dropFallbackPlan(["text/plain"])).toEqual({ preventDefault: false, armFallback: false });
    expect(dropFallbackPlan([])).toEqual({ preventDefault: false, armFallback: false });
    expect(dropFallbackPlan(null)).toEqual({ preventDefault: false, armFallback: false });
    // 兜底必须在 message 事件派发之后才可能触发（同一任务末尾派发，600ms 留足余量）
    expect(DROP_FALLBACK_DELAY_MS).toBeGreaterThanOrEqual(50);
  });
});

describe("附件消息序列化 ↔ splitAttachments 往返", () => {
  const serialize = (paths: string[], body = ""): string =>
    [...paths.map((p) => t("zh-CN", "composer.insertAttachment", { path: p })), body].filter(Boolean).join("\n\n");

  it("Windows 路径、中文与空格文件名逐个还原", () => {
    const paths = [
      "C:\\Users\\me\\第五章 基带信号.ppt",
      "D:/work/a b/c (1).png",
      "D:\\tool\\AI\\real-project\\Loopsoar\\Parent file\\main.ts",
    ];
    const text = serialize(paths, "看看这几个文件");
    const { body, docs } = splitAttachments(text);
    expect(docs).toEqual(paths);
    expect(body).toBe("看看这几个文件");
  });

  it("没有正文时只有附件，正文为空", () => {
    const { body, docs } = splitAttachments(serialize(["D:\\a.txt"]));
    expect(docs).toEqual(["D:\\a.txt"]);
    expect(body).toBe("");
  });

  it("重复路径在解析时去重（与 chip 去重一致）", () => {
    const { docs } = splitAttachments(serialize(["D:\\a.txt", "D:\\a.txt"]));
    expect(docs).toEqual(["D:\\a.txt"]);
  });

  it("英文界面同协议往返（附件标记是协议，不随语言翻译）", () => {
    const text = `${t("en-US", "composer.insertAttachment", { path: "C:\\a b\\c.docx" })}\n\nhello`;
    const { body, docs } = splitAttachments(text);
    expect(docs).toEqual(["C:\\a b\\c.docx"]);
    expect(body).toBe("hello");
  });
});
