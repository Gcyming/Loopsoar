/**
 * 本地非 Office 文件的审阅式标签页预览入口。
 *
 * 链路：路径/文件头 → 格式与编码分类 → 专用安全页面（文档/源码/表格/媒体/字体/二进制）
 * → 写入 <dataDir>/local-preview 缓存 → BrowserHost 作为受控 file:// 标签页打开。
 *
 * 安全边界：
 *   · HTML 不执行脚本，源码与 Markdown 原始 HTML 一律转义；
 *   · SVG 只作为受控本地图片加载，不内联进页面 DOM；
 *   · 音视频/字体复制到 local-preview/assets 后再由相对路径加载，不放开任意 file://；
 *   · 所有缓存页面使用 default-src 'none' 起始的严格 CSP。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  classifyLocalFilePreview,
  decodeTextBuffer,
  detectKnownMagicLabel,
  LOCAL_PREVIEW_TEXT_MAX_BYTES,
  type LocalPreviewEncoding,
  type LocalPreviewView,
} from "./localFilePreviewModel.js";
import {
  renderArchivePreviewPage,
  renderBinaryPreviewPage,
  renderCodeReviewPage,
  renderDocumentReviewPage,
  renderFontReviewPage,
  renderLogPreviewPage,
  renderMediaReviewPage,
  renderSubtitlePreviewPage,
  renderSvgPreviewPage,
  renderTableReviewPage,
} from "./localFilePreviewRender.js";

export {
  classifyLocalFilePreview,
  decodeTextBuffer,
  escapeHtml,
  formatBytes,
} from "./localFilePreviewModel.js";
export { parseDelimitedText } from "./localFilePreviewCode.js";
export { renderMarkdownDocument } from "./localFilePreviewMarkdown.js";
export {
  renderBinaryPreviewPage,
  renderFileInfoPage,
  renderTextPreviewPage,
} from "./localFilePreviewRender.js";

/** 兼容现有调用方的粗粒度分类。 */
export type LocalPreviewKind = "image" | "text" | "binary";

export interface LocalFilePreview {
  ok: boolean;
  kind?: LocalPreviewKind;
  category?: LocalPreviewView;
  /** 可直接交给 BrowserHost.openLocalPreview 的地址。 */
  url?: string;
  title?: string;
  encoding?: LocalPreviewEncoding;
  /** 需要由 BrowserHost 登记到当前标签白名单的源文件绝对路径。 */
  assets?: string[];
  error?: string;
}

const SAMPLE_BYTES = 32 * 1024;
const BINARY_SUMMARY_BYTES = 512;
const CACHE_VERSION = "local-preview-review-v3";

function kindForView(view: LocalPreviewView): LocalPreviewKind {
  if (view === "image" || view === "svg") return "image";
  if (view === "markdown" || view === "document" || view === "code" || view === "table" || view === "log" || view === "subtitle") {
    return "text";
  }
  return "binary";
}

/** 兼容旧的粗粒度判断（纯函数）。 */
export function localPreviewKind(file: string, sample: Buffer): LocalPreviewKind {
  return kindForView(classifyLocalFilePreview(file, sample).view);
}

/** 读文件开头最多 length 字节。 */
function readHead(file: string, length: number): Buffer {
  if (length <= 0) return Buffer.alloc(0);
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = fs.readSync(fd, buffer, 0, length, 0);
    return buffer.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

function assetExtension(file: string): string {
  const extension = path.extname(file).toLowerCase();
  return /^\.[a-z0-9]{1,12}$/.test(extension) ? extension : ".bin";
}

function assetNameFor(file: string, size: number, mtimeMs: number, forcedExtension?: string): string {
  const hash = createHash("sha1")
    .update(`${path.resolve(file)}\0${size}\0${mtimeMs}\0${CACHE_VERSION}`)
    .digest("hex")
    .slice(0, 24);
  return `${hash}${forcedExtension ?? assetExtension(file)}`;
}

/** 将需要原生播放/加载的大二进制复制到受控预览目录；先尝试写时复制，不支持则普通复制。 */
function ensurePreviewAsset(file: string, previewDir: string, name: string): string {
  const assetDir = path.join(previewDir, "assets");
  fs.mkdirSync(assetDir, { recursive: true });
  const destination = path.join(assetDir, name);
  if (fs.existsSync(destination)) return `assets/${name}`;
  const temporary = path.join(assetDir, `.${name}.${process.pid}.${Date.now()}.tmp`);
  try {
    try {
      fs.copyFileSync(file, temporary, fs.constants.COPYFILE_FICLONE);
    } catch {
      fs.copyFileSync(file, temporary);
    }
    try {
      fs.renameSync(temporary, destination);
    } catch (err) {
      if (!fs.existsSync(destination)) throw err;
      fs.rmSync(temporary, { force: true });
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return `assets/${name}`;
}

function previewCacheKey(
  file: string,
  stat: fs.Stats,
  view: LocalPreviewView,
  language?: string,
): string {
  return createHash("sha1")
    .update(`${path.resolve(file)}\0${stat.size}\0${stat.mtimeMs}\0${view}\0${language ?? ""}\0${CACHE_VERSION}`)
    .digest("hex");
}

function writePreviewPage(cachePath: string, html: string): void {
  if (fs.existsSync(cachePath)) return;
  const temporary = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temporary, html, "utf8");
    try {
      fs.renameSync(temporary, cachePath);
    } catch (err) {
      if (!fs.existsSync(cachePath)) throw err;
    }
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/**
 * 准备一个本地文件的标签页预览。同步 IO 只读有限头部；媒体/字体使用已存在缓存或写时复制，
 * 避免多 MB 文本进入 HTML 内存字符串，也避免把任意源文件放进浏览器可访问目录。
 */
export function prepareLocalFilePreview(
  file: string,
  options: { previewDir: string },
): LocalFilePreview {
  const resolved = path.resolve(String(file ?? ""));
  const title = path.basename(resolved) || resolved;
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return { ok: false, error: "目标不是文件" };

    const sample = readHead(resolved, Math.min(SAMPLE_BYTES, stat.size));
    const format = classifyLocalFilePreview(resolved, sample);
    const baseKind = kindForView(format.view);

    // 栅格图片继续直接交给 Chromium，保持原始分辨率与缩放体验。
    if (format.view === "image") {
      return { ok: true, kind: "image", category: "image", url: resolved, title };
    }
    const previewDir = path.resolve(options.previewDir);
    // PDF 复制到受控预览目录后再交给内置查看器，避免目录外 file:// 被请求守卫拦截。
    if (format.view === "pdf") {
      fs.mkdirSync(previewDir, { recursive: true });
      const asset = ensurePreviewAsset(
        resolved,
        previewDir,
        assetNameFor(resolved, stat.size, stat.mtimeMs, ".pdf"),
      );
      return {
        ok: true,
        kind: "binary",
        category: "pdf",
        url: path.join(previewDir, asset),
        title,
      };
    }

    fs.mkdirSync(previewDir, { recursive: true });
    const key = previewCacheKey(resolved, stat, format.view, format.language);
    const page = path.join(previewDir, `${key}.html`);
    const directAssets =
      stat.size > 0 &&
      (format.view === "svg" ||
        format.view === "audio" ||
        format.view === "video" ||
        format.view === "font")
        ? [resolved]
        : undefined;
    if (fs.existsSync(page)) {
      return {
        ok: true,
        kind: baseKind,
        category: format.view,
        url: page,
        title,
        ...(directAssets ? { assets: directAssets } : {}),
        ...(format.isText
          ? { encoding: decodeTextBuffer(sample, { truncated: stat.size > sample.length }).encoding }
          : {}),
      };
    }

    let html: string;
    let encoding: LocalPreviewEncoding | undefined;
    let assets: string[] | undefined;

    if (
      format.view === "markdown" ||
      format.view === "document" ||
      format.view === "code" ||
      format.view === "table" ||
      format.view === "log" ||
      format.view === "subtitle"
    ) {
      const head = readHead(resolved, LOCAL_PREVIEW_TEXT_MAX_BYTES);
      const truncated = stat.size > head.length;
      const decoded = decodeTextBuffer(head, { truncated });
      if (!decoded.ok) {
        html = renderBinaryPreviewPage({
          title,
          file: resolved,
          size: stat.size,
          mtime: stat.mtime,
          bytes: head.subarray(0, BINARY_SUMMARY_BYTES),
          detected: `${format.label}（内容不是可解码文本）`,
        });
        encoding = "binary";
      } else {
        encoding = decoded.encoding;
        if (format.view === "markdown" || format.view === "document") {
          html = renderDocumentReviewPage({
            title,
            file: resolved,
            label: format.label,
            text: decoded.text,
            encoding: decoded.encoding,
            truncated,
            size: stat.size,
            markdown: format.view === "markdown",
          });
        } else if (format.view === "table") {
          html = renderTableReviewPage({
            title,
            file: resolved,
            text: decoded.text,
            extension: path.extname(resolved).toLowerCase(),
            encoding: decoded.encoding,
            truncated,
            size: stat.size,
          });
        } else if (format.view === "log") {
          html = renderLogPreviewPage({
            title,
            file: resolved,
            text: decoded.text,
            encoding: decoded.encoding,
            truncated,
            size: stat.size,
          });
        } else if (format.view === "subtitle") {
          html = renderSubtitlePreviewPage({
            title,
            file: resolved,
            text: decoded.text,
            encoding: decoded.encoding,
            truncated,
            size: stat.size,
            extension: path.extname(resolved).toLowerCase(),
          });
        } else {
          html = renderCodeReviewPage({
            title,
            file: resolved,
            label: format.label,
            language: format.language ?? "text",
            text: decoded.text,
            encoding: decoded.encoding,
            truncated,
            size: stat.size,
          });
        }
      }
    } else if (format.view === "svg") {
      const sourceHead = readHead(resolved, Math.min(stat.size, LOCAL_PREVIEW_TEXT_MAX_BYTES));
      const sourceTruncated = stat.size > sourceHead.length;
      const decoded = decodeTextBuffer(sourceHead, { truncated: sourceTruncated });
      encoding = decoded.encoding;
      const asset = stat.size > 0 ? pathToFileURL(resolved).href : undefined;
      if (asset) assets = [resolved];
      html = renderSvgPreviewPage({
        title,
        file: resolved,
        size: stat.size,
        text: decoded.ok ? decoded.text : sample.toString("utf8"),
        sourceTruncated,
        ...(asset ? { asset } : {}),
      });
    } else if (format.view === "audio" || format.view === "video") {
      if (stat.size > 0) {
        assets = [resolved];
        html = renderMediaReviewPage({
          title,
          file: resolved,
          kind: format.view,
          label: format.label,
          mime: format.mime,
          size: stat.size,
          asset: pathToFileURL(resolved).href,
        });
      } else {
        html = renderBinaryPreviewPage({
          title,
          file: resolved,
          size: stat.size,
          mtime: stat.mtime,
          bytes: sample.subarray(0, BINARY_SUMMARY_BYTES),
          detected: `${format.label}（空文件）`,
        });
      }
    } else if (format.view === "font") {
      if (stat.size > 0) {
        assets = [resolved];
        html = renderFontReviewPage({
          title,
          file: resolved,
          extension: path.extname(resolved).toLowerCase(),
          size: stat.size,
          asset: pathToFileURL(resolved).href,
        });
      } else {
        html = renderBinaryPreviewPage({
          title,
          file: resolved,
          size: stat.size,
          mtime: stat.mtime,
          bytes: sample.subarray(0, BINARY_SUMMARY_BYTES),
          detected: `${format.label}（空文件）`,
        });
      }
    } else if (format.view === "archive") {
      html = renderArchivePreviewPage({
        title,
        file: resolved,
        size: stat.size,
        mtime: stat.mtime,
        detected: detectKnownMagicLabel(sample) || format.label,
      });
    } else {
      const bytes = readHead(resolved, BINARY_SUMMARY_BYTES);
      html = renderBinaryPreviewPage({
        title,
        file: resolved,
        size: stat.size,
        mtime: stat.mtime,
        bytes,
        detected: detectKnownMagicLabel(sample) || format.label,
      });
    }

    writePreviewPage(page, html);
    return {
      ok: true,
      kind: baseKind,
      category: format.view,
      url: page,
      title,
      ...(assets ? { assets } : {}),
      ...(encoding ? { encoding } : {}),
    };
  } catch (err) {
    return { ok: false, error: `无法读取文件：${err instanceof Error ? err.message : String(err)}` };
  }
}
