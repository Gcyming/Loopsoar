/**
 * 本地非 Office 文件的标签页预览：图片原样显示，文本渲染成 HTML 预览页，其它给文件信息页。
 *
 * 为什么需要：把任意文件拖到输入框之外时，Chromium 的默认行为是导航到 file://（白屏）、
 * 触发下载弹窗或干脆什么都不做。这里统一给出「能看就看、看不了也有信息页」的结果。
 *
 * 为什么不塞 data: URL：文本正文可以很大，data: URL 会随正文线性变长并最终加载失败；
 * 生成物写到 <dataDir>/local-preview/ 的临时 HTML 文件，再作为已登记的本地预览页打开。
 *
 * 安全：扩展名/内容只用于选择展示方式，不提供任意文件写能力；HTML 里的文件名、路径与正文
 * 一律转义，并加 CSP（default-src 'none'）防止被预览内容变成可执行页面。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { IMAGE_MIME } from "./imageRead.js";

/** 判断文本/二进制时最多看 8KB（含 NUL 即视为二进制）。 */
const TEXT_SNIFF_BYTES = 8 * 1024;
/** 文本预览最多读 512KB：再大也只是「看一眼」，截断比卡住主进程好。 */
const TEXT_PREVIEW_MAX_BYTES = 512 * 1024;

export type LocalPreviewKind = "image" | "text" | "binary";

export interface LocalFilePreview {
  ok: boolean;
  kind?: LocalPreviewKind;
  /**
   * 可直接交给 BrowserHost.openLocalPreview 的地址：
   * 图片 = 原文件路径（Chromium 自己渲染），文本/二进制 = 生成的 HTML 预览页。
   */
  url?: string;
  title?: string;
  error?: string;
}

/** HTML 转义（预览页与错误页共用；预览内容来自用户文件，绝不原样插入）。 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}

/**
 * 按扩展名 + 内容判断展示方式（纯函数，便于单测）：
 *   · 图片扩展名（与附件缩略图同一白名单）→ image；
 *   · 样本里有 NUL 字节 → binary；
 *   · 其余按文本处理（即使不是 UTF-8，也比给一个空白页有用）。
 */
export function localPreviewKind(file: string, sample: Buffer): LocalPreviewKind {
  if (IMAGE_MIME[path.extname(file).toLowerCase()]) return "image";
  return sample.indexOf(0) >= 0 ? "binary" : "text";
}

/** 预览页公共外壳：深色底 + 顶部文件名/路径 + 正文区域。 */
function pageShell(input: { title: string; file: string; subtitle: string; body: string }): string {
  const title = escapeHtml(input.title);
  const file = escapeHtml(input.file);
  const subtitle = escapeHtml(input.subtitle);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${title}</title><style>
html,body{height:100%;margin:0;background:#1d1f24;color:#d9d4c8;font:13px/1.6 "Segoe UI","Microsoft YaHei",sans-serif}
body{display:flex;flex-direction:column}
header{flex:none;padding:12px 18px;border-bottom:1px solid #2f333b;background:#191b20}
.t{font-size:14px;font-weight:600;color:#f1e9dc}
.p{margin-top:2px;font-size:11.5px;color:#8f887c;word-break:break-all}
.s{margin-top:2px;font-size:11.5px;color:#a9a294}
main{flex:1;min-height:0;overflow:auto;padding:12px 18px}
pre{margin:0;white-space:pre-wrap;word-break:break-word;font:12.5px/1.55 "Cascadia Mono","Consolas","Microsoft YaHei",monospace}
.note{color:#d2a15a}
</style></head><body>
<header><div class="t">${title}</div><div class="p">${file}</div><div class="s">${subtitle}</div></header>
<main>${input.body}</main></body></html>`;
}

/** 文本预览页：正文转义后放 <pre>，截断时明确说明。 */
export function renderTextPreviewPage(input: {
  title: string;
  file: string;
  text: string;
  truncated: boolean;
  size: number;
}): string {
  const note = input.truncated
    ? `\n\n… 已截断：文件共 ${formatBytes(input.size)}，只预览前 ${formatBytes(TEXT_PREVIEW_MAX_BYTES)}。`
    : "";
  const body = `<pre>${escapeHtml(input.text)}${escapeHtml(note)}</pre>`;
  const subtitle = `${formatBytes(input.size)} · 文本预览${input.truncated ? "（已截断）" : ""} · 若显示为乱码，文件可能不是 UTF-8 编码`;
  return pageShell({ title: input.title, file: input.file, subtitle, body });
}

/** 二进制/未知类型的文件信息页：至少让用户看到这是什么、有多大、在哪。 */
export function renderFileInfoPage(input: { title: string; file: string; size: number; mtime: Date }): string {
  const body = `<pre>无法在应用内预览此类型的文件内容。

文件：${escapeHtml(input.file)}
大小：${escapeHtml(formatBytes(input.size))}
修改：${escapeHtml(input.mtime.toLocaleString("zh-CN"))}

提示：该文件仍可正常作为附件拖进输入框，或交给 Agent 读取。</pre>`;
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle: `${formatBytes(input.size)} · 文件信息`,
    body,
  });
}

/** 人类可读大小（1024 进制）。 */
export function formatBytes(bytes: number): string {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
}

/** 读文件开头最多 length 字节（超出文件自带长度的部分自然截断）。 */
function readHead(file: string, length: number): Buffer {
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * 准备一个本地文件的标签页预览（同步 IO，调用方在 IPC handler 里 await 即可）。
 * 返回 ok:false 时带可读错误（不抛异常），调用方负责提示用户。
 */
export function prepareLocalFilePreview(file: string, options: { previewDir: string }): LocalFilePreview {
  const resolved = path.resolve(String(file ?? ""));
  const title = path.basename(resolved) || resolved;
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { ok: false, error: "目标不是文件" };
    const sample = readHead(resolved, Math.min(TEXT_SNIFF_BYTES, stat.size));
    const kind = localPreviewKind(resolved, sample);
    // 图片交给 Chromium 直接显示：file:// 原文件已由 BrowserHost 登记为预览页。
    if (kind === "image") return { ok: true, kind, url: resolved, title };

    let html: string;
    if (kind === "text") {
      // 样本已读过开头，但预览上限远大于 8KB，重新读到上限（简单、只读一次大块）。
      const head = readHead(resolved, TEXT_PREVIEW_MAX_BYTES);
      html = renderTextPreviewPage({
        title,
        file: resolved,
        text: head.toString("utf8"),
        truncated: stat.size > head.length,
        size: stat.size,
      });
    } else {
      html = renderFileInfoPage({ title, file: resolved, size: stat.size, mtime: stat.mtime });
    }
    const previewDir = path.resolve(options.previewDir);
    fs.mkdirSync(previewDir, { recursive: true });
    // 缓存键含大小/修改时间：同一个文件改动后重新生成，没改就直接复用旧页。
    const key = createHash("sha1").update(`${resolved}\0${stat.size}\0${stat.mtimeMs}\0${kind}`).digest("hex");
    const page = path.join(previewDir, `${key}.html`);
    // 已存在同键页面就不重写：既省 IO，也避免预览标签正在显示时被半截写入。
    if (!fs.existsSync(page)) fs.writeFileSync(page, html, "utf8");
    return { ok: true, kind, url: page, title };
  } catch (err) {
    return { ok: false, error: `无法读取文件：${err instanceof Error ? err.message : String(err)}` };
  }
}
