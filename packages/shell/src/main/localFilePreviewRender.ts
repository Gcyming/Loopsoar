/**
 * 本地文件预览页的 HTML 生成器。
 *
 * 所有页面都走同一套 Loopsoar 审阅外壳与严格 CSP；动态内容只通过 escapeHtml 或
 * 专用安全渲染器进入页面。这里不执行脚本，媒体/字体/SVG 只引用当前标签已登记的源文件 URL。
 */
import {
  detectKnownMagicLabel,
  escapeHtml,
  formatBytes,
  LOCAL_PREVIEW_TEXT_MAX_BYTES,
  type LocalPreviewEncoding,
} from "./localFilePreviewModel.js";
import {
  detectDelimitedSeparator,
  formatReviewCode,
  parseDelimitedText,
  renderCodeLines,
  renderDelimitedTable,
} from "./localFilePreviewCode.js";
import { renderMarkdownDocument } from "./localFilePreviewMarkdown.js";

const BASE_CSS = `
:root{color-scheme:dark light;--bg:#17181c;--panel:#1d1f24;--panel-2:#22252b;--line:#30343c;--text:#e9e5dc;--muted:#a9a397;--faint:#777a82;--accent:#d39a55;--accent-soft:#3a2d1d;--link:#79add8;--ok:#72be8e;--warn:#d8a55d;--danger:#dd7f70;--code:#14161a;--paper:#1b1c20;--mono:"Cascadia Mono","JetBrains Mono","SFMono-Regular",Consolas,"Microsoft YaHei",monospace;--sans:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;--serif:Georgia,"Noto Serif SC","Source Han Serif SC","Microsoft YaHei",serif}
*{box-sizing:border-box}
html,body{height:100%;margin:0;background:var(--bg);color:var(--text);font:13px/1.6 var(--sans)}
body{display:flex;flex-direction:column;overflow:hidden}
.preview-header{flex:none;padding:11px 16px 10px;border-bottom:1px solid var(--line);background:var(--panel);display:grid;gap:4px}
.preview-heading{display:flex;align-items:center;gap:9px;min-width:0}
.preview-mark{width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 18%,transparent);flex:none}
.preview-title{font-size:14px;font-weight:680;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.preview-path{font:11px/1.35 var(--mono);color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;direction:ltr;unicode-bidi:plaintext}
.preview-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:1px}
.meta-chip{display:inline-flex;align-items:center;height:19px;padding:0 7px;border:1px solid var(--line);border-radius:999px;color:var(--muted);font-size:10.5px;line-height:1;background:rgba(255,255,255,.02);white-space:nowrap}
.meta-chip.accent{color:var(--accent);border-color:color-mix(in srgb,var(--accent) 38%,var(--line));background:var(--accent-soft)}
.preview-main{flex:1;min-height:0;overflow:auto;position:relative}
.preview-main.center{display:flex;align-items:center;justify-content:center;padding:24px}
.preview-notice{max-width:980px;margin:14px auto 0;padding:9px 12px;border:1px solid color-mix(in srgb,var(--warn) 38%,var(--line));border-radius:8px;background:color-mix(in srgb,var(--warn) 9%,var(--panel));color:var(--warn);font-size:12px}
.preview-notice.danger{border-color:color-mix(in srgb,var(--danger) 42%,var(--line));background:color-mix(in srgb,var(--danger) 10%,var(--panel));color:var(--danger)}
.document-wrap{max-width:980px;margin:0 auto;padding:30px 42px 72px}
.document-body{font:15px/1.85 var(--serif);color:#ddd9cf;word-break:break-word;overflow-wrap:anywhere}
.document-body:not(.markdown-body){white-space:pre-wrap;tab-size:4}
.markdown-body h1,.markdown-body h2,.markdown-body h3,.markdown-body h4,.markdown-body h5,.markdown-body h6{font-family:var(--sans);line-height:1.35;color:#f1ede4;margin:1.55em 0 .62em;letter-spacing:0}
.markdown-body h1{font-size:28px;border-bottom:1px solid var(--line);padding-bottom:.32em;margin-top:.2em}
.markdown-body h2{font-size:22px;border-bottom:1px solid color-mix(in srgb,var(--line) 72%,transparent);padding-bottom:.25em}
.markdown-body h3{font-size:18px}.markdown-body h4{font-size:16px}.markdown-body h5,.markdown-body h6{font-size:14px}
.markdown-body p{margin:.78em 0}
.markdown-body a{color:var(--link);text-decoration:none;border-bottom:1px solid color-mix(in srgb,var(--link) 42%,transparent)}
.markdown-body a:hover{border-bottom-color:var(--link)}
.markdown-body code{padding:1px 5px;border:1px solid var(--line);border-radius:4px;background:var(--code);color:#e4c07e;font:0.9em/1.5 var(--mono)}
.markdown-body blockquote{margin:1em 0;padding:.25em 0 .25em 15px;border-left:3px solid var(--accent);color:var(--muted)}
.markdown-body blockquote p{margin:.35em 0}
.markdown-body ul,.markdown-body ol{padding-left:25px;margin:.7em 0}
.markdown-body li{margin:.25em 0}
.task-item{display:inline-flex;align-items:flex-start;gap:7px}
.task-item input{margin:.42em 0 0;accent-color:var(--accent)}
.markdown-body hr{height:1px;border:0;background:var(--line);margin:1.55em 0}
.md-code-block{margin:1em 0;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--code)}
.md-code-head{padding:5px 10px;border-bottom:1px solid var(--line);color:var(--faint);font:10.5px/1.3 var(--mono);letter-spacing:.04em;text-transform:uppercase;background:rgba(255,255,255,.02)}
.md-code-block pre{margin:0;padding:11px 13px;overflow:auto;color:#d8dde6;font:12.5px/1.65 var(--mono);tab-size:2}
.md-table-wrap{margin:1em 0;overflow:auto;border:1px solid var(--line);border-radius:8px}
.md-table-wrap table{width:max-content;min-width:100%;border-collapse:collapse;font:12.5px/1.55 var(--sans)}
.md-table-wrap th,.md-table-wrap td{padding:7px 10px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
.md-table-wrap th{background:var(--panel-2);color:var(--text);font-weight:650}
.md-table-wrap tr:last-child td{border-bottom:0}
.md-image{display:inline-block;padding:1px 6px;border:1px solid var(--line);border-radius:4px;color:var(--muted);font:12px var(--sans)}
.code-shell{height:100%;display:flex;flex-direction:column;min-height:0}
.code-toolbar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 14px;border-bottom:1px solid var(--line);background:var(--panel)}
.code-lang{font:600 11px/1.2 var(--mono);color:var(--accent);text-transform:uppercase;letter-spacing:.05em}
.code-hint{color:var(--faint);font-size:11px}
.code-surface{flex:1;min-height:0;margin:0;padding:12px 0 48px;overflow:auto;background:var(--code);color:#d8dde6;font:12.5px/1.65 var(--mono);tab-size:2;counter-reset:line}
.code-surface code{display:block;min-width:max-content}
.code-line{display:block;min-height:1.65em;padding-right:24px}
.line-no{display:inline-block;width:6ch;padding-right:1.4em;color:#555b66;text-align:right;user-select:none;font-variant-numeric:tabular-nums}
.line-text{white-space:pre}
.tok-comment{color:#73806f;font-style:italic}
.tok-string{color:#b9c98a}
.tok-key{color:#8eb8dd}
.tok-number{color:#d0a56a}
.tok-keyword{color:#c58fd8}
.tok-literal{color:#d99177}
.tok-tag{color:#e08f65}
.tok-attr{color:#d8bd77}
.tok-op{color:#8793a5}
.table-page{padding:16px 18px 40px;min-width:0}
.table-summary{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 12px;color:var(--muted);font-size:11.5px}
.table-scroll{max-width:100%;overflow:auto;border:1px solid var(--line);border-radius:8px;background:var(--panel)}
.review-table{width:max-content;min-width:100%;border-collapse:separate;border-spacing:0;font-size:12px}
.review-table th,.review-table td{padding:8px 11px;border-right:1px solid var(--line);border-bottom:1px solid var(--line);text-align:left;vertical-align:top;white-space:pre-wrap;overflow-wrap:anywhere;max-width:440px}
.review-table th:last-child,.review-table td:last-child{border-right:0}
.review-table tbody tr:last-child th,.review-table tbody tr:last-child td{border-bottom:0}
.review-table thead th{position:sticky;top:0;z-index:2;background:var(--panel-2);color:var(--text);font-weight:680}
.review-table .row-no{position:sticky;left:0;z-index:1;width:4.5em;padding-left:6px;padding-right:8px;background:var(--panel);color:var(--faint);font:11px/1.5 var(--mono);text-align:right;user-select:none;font-variant-numeric:tabular-nums}
.review-table thead .row-no{z-index:3;background:var(--panel-2)}
.empty-cell{color:#5e626b}
.log-surface{padding:10px 0 44px;background:var(--code);min-height:100%;font:12px/1.65 var(--mono)}
.log-line{display:block;min-height:1.65em;padding-right:20px}
.log-no{display:inline-block;width:6ch;padding-right:1.3em;text-align:right;color:#555b66;user-select:none}
.log-text{white-space:pre-wrap;overflow-wrap:anywhere}
.log-error{color:var(--danger);font-weight:650}.log-warn{color:var(--warn);font-weight:600}.log-info{color:#8bb8df}.log-debug{color:#8c91a0}
.subtitle-wrap{max-width:920px;margin:0 auto;padding:22px 28px 60px}
.subtitle-list{list-style:none;margin:0;padding:0;display:grid;gap:12px}
.subtitle-item{display:grid;grid-template-columns:206px minmax(0,1fr);gap:16px;padding-bottom:12px;border-bottom:1px solid var(--line)}
.subtitle-time{font:11px/1.5 var(--mono);color:var(--accent);font-variant-numeric:tabular-nums}
.subtitle-text{font-size:15px;line-height:1.7;color:var(--text)}
.stage{width:100%;height:100%;display:flex;align-items:center;justify-content:center}
.media-frame{width:min(100%,1080px);display:grid;gap:12px;justify-items:center}
.media-frame.audio-frame{width:min(100%,720px);padding:26px;border:1px solid var(--line);border-radius:12px;background:var(--panel)}
.media-frame video{display:block;max-width:100%;max-height:calc(100vh - 190px);background:#08090b;border:1px solid var(--line);border-radius:8px}
.media-frame audio{width:100%;height:44px}
.media-meta{display:flex;gap:7px;flex-wrap:wrap;justify-content:center}
.svg-stage{width:min(100%,1080px);padding:24px;border:1px solid var(--line);border-radius:10px;background:conic-gradient(#24262b 90deg,#1e2025 90deg 180deg,#24262b 180deg 270deg,#1e2025 270deg) 0 0/22px 22px}
.svg-stage img{display:block;width:100%;height:auto;max-height:calc(100vh - 260px);object-fit:contain;filter:drop-shadow(0 6px 18px rgba(0,0,0,.32))}
.source-details{width:min(100%,1040px);margin:14px auto 0;border:1px solid var(--line);border-radius:8px;background:var(--panel);overflow:hidden}
.source-details summary{padding:9px 12px;cursor:pointer;color:var(--muted);font-size:12px;user-select:none}
.source-details[open] summary{border-bottom:1px solid var(--line)}
.source-details pre{margin:0;max-height:46vh;overflow:auto;padding:10px 0;background:var(--code);font:12px/1.6 var(--mono)}
.font-page{width:min(100%,1060px);padding:24px;display:grid;gap:18px}
.font-card{border:1px solid var(--line);border-radius:10px;background:var(--panel);overflow:hidden}
.font-card-head{padding:9px 13px;border-bottom:1px solid var(--line);color:var(--faint);font:11px/1.3 var(--sans);display:flex;justify-content:space-between;gap:10px}
.font-sample{padding:19px 22px;border-bottom:1px solid var(--line);word-break:break-word}
.font-sample:last-child{border-bottom:0}
.font-xl{font-size:38px;line-height:1.3}.font-lg{font-size:26px;line-height:1.4}.font-md{font-size:18px;line-height:1.55}.font-sm{font-size:13px;line-height:1.7}
.binary-page{width:min(100%,1040px);margin:0 auto;padding:22px 24px 54px}
.info-title{font-size:16px;font-weight:680;color:var(--text);margin:0 0 6px}
.info-copy{color:var(--muted);margin:0 0 18px}
.meta-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:1px;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--line)}
.meta-item{padding:10px 12px;background:var(--panel);min-width:0}
.meta-key{color:var(--faint);font-size:10.5px;margin-bottom:2px}
.meta-val{color:var(--text);font-size:12px;word-break:break-all}
.hex-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin:18px 0 8px;color:var(--muted);font-size:11.5px}
.hex-dump{overflow:auto;border:1px solid var(--line);border-radius:8px;background:var(--code);padding:9px 0;font:11.5px/1.65 var(--mono)}
.hex-row{display:grid;grid-template-columns:8ch minmax(378px,auto) minmax(120px,1fr);gap:12px;padding:0 12px;white-space:pre}
.hex-offset{color:#6f7682;user-select:none}.hex-bytes{color:#c8cfda}.hex-ascii{color:#8fa383;border-left:1px solid var(--line);padding-left:12px}
.empty-state{padding:36px 18px;text-align:center;color:var(--faint)}
.page-message{max-width:620px;text-align:center;padding:28px;border:1px solid var(--line);border-radius:10px;background:var(--panel)}
.page-message .glyph{width:34px;height:34px;margin:0 auto 12px;border:1px solid var(--line);border-radius:8px;display:grid;place-items:center;color:var(--accent);font:700 17px/1 var(--mono);background:var(--accent-soft)}
.page-message h2{margin:0 0 7px;font-size:15px;color:var(--text)}
.page-message p{margin:0;color:var(--muted);font-size:12.5px;line-height:1.7}
@media (max-width:720px){.document-wrap{padding:22px 20px 56px}.document-body{font-size:14.5px}.preview-header{padding:10px 12px}.subtitle-item{grid-template-columns:1fr;gap:3px}.font-xl{font-size:31px}.font-lg{font-size:23px}}
@media (prefers-color-scheme:light){:root{--bg:#f2f0eb;--panel:#faf8f3;--panel-2:#efebe3;--line:#d8d2c7;--text:#262521;--muted:#686258;--faint:#8b857a;--accent:#9a5f20;--accent-soft:#f2e4cf;--link:#276893;--ok:#2b8050;--warn:#94601e;--danger:#a94335;--code:#f7f5ef;--paper:#fcfaf6}.document-body{color:#35322c}.markdown-body h1,.markdown-body h2,.markdown-body h3,.markdown-body h4,.markdown-body h5,.markdown-body h6{color:#1f1e1a}.line-no,.log-no,.hex-offset{color:#a49e93}.code-surface,.md-code-block pre{color:#35332e}.tok-comment{color:#777d70}.tok-string{color:#5b6e30}.tok-key{color:#2f6894}.tok-number{color:#96602c}.tok-keyword{color:#814b96}.tok-literal{color:#a25239}.tok-tag{color:#a6532b}.tok-attr{color:#80671d}.tok-op{color:#777f8c}.log-surface,.hex-dump,.code-surface{background:var(--code)}.hex-ascii{color:#4c653d}.media-frame video{background:#151515}.svg-stage{background:conic-gradient(#e7e2d9 90deg,#f4f1ea 90deg 180deg,#e7e2d9 180deg 270deg,#f4f1ea 270deg) 0 0/22px 22px}}
`;

function encodingLabel(encoding: LocalPreviewEncoding): string {
  if (encoding === "utf-8") return "UTF-8";
  if (encoding === "gb18030") return "GB18030";
  if (encoding === "utf-16le") return "UTF-16 LE";
  if (encoding === "utf-16be") return "UTF-16 BE";
  if (encoding === "windows-1252") return "Windows-1252";
  return "二进制";
}

/** 预览页公共外壳：标题、路径、类型徽章与严格 CSP。 */
export function pageShell(input: {
  title: string;
  file: string;
  subtitle: string;
  meta?: string[];
  body: string;
  extraCsp?: string;
  mainClass?: string;
}): string {
  const title = escapeHtml(input.title);
  const file = escapeHtml(input.file);
  const subtitle = escapeHtml(input.subtitle);
  const meta = (input.meta ?? []).map((item, index) =>
    `<span class="meta-chip${index === 0 ? " accent" : ""}">${escapeHtml(item)}</span>`,
  ).join("");
  const csp = escapeHtml(`default-src 'none'; style-src 'unsafe-inline'${input.extraCsp ? `; ${input.extraCsp}` : ""}`)
    .replace(/&#39;/g, "'");
  return `<!doctype html><html lang="zh-CN" data-loopsoar-preview="1"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>${BASE_CSS}</style></head><body>
<header class="preview-header"><div class="preview-heading"><span class="preview-mark" aria-hidden="true"></span><div class="preview-title">${title}</div></div><div class="preview-path">${file}</div><div class="preview-meta"><span class="meta-chip accent">${subtitle}</span>${meta}</div></header>
<main class="preview-main${input.mainClass ? ` ${input.mainClass}` : ""}">${input.body}</main></body></html>`;
}

function truncationNotice(truncated: boolean, size: number, limit = LOCAL_PREVIEW_TEXT_MAX_BYTES): string {
  if (!truncated) return "";
  return `<div class="preview-notice">文件较大：当前共 ${escapeHtml(formatBytes(size))}，仅展示前 ${escapeHtml(formatBytes(limit))}；其余内容不会进入预览页。</div>`;
}

export function renderDocumentReviewPage(input: {
  title: string;
  file: string;
  label: string;
  text: string;
  encoding: LocalPreviewEncoding;
  truncated: boolean;
  size: number;
  markdown: boolean;
}): string {
  const bodyContent = input.markdown
    ? renderMarkdownDocument(input.text)
    : escapeHtml(input.text);
  const bodyClass = input.markdown ? "document-body markdown-body" : "document-body";
  const subtitle = `${formatBytes(input.size)} · ${input.label}${input.truncated ? " · 已截断" : ""}`;
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle,
    meta: [encodingLabel(input.encoding), input.markdown ? "审阅模式" : "阅读模式"],
    body: `${truncationNotice(input.truncated, input.size)}<div class="document-wrap"><article class="${bodyClass}">${bodyContent}</article></div>`,
  });
}

/** 兼容旧接口：普通文本不再用裸 `<pre>`，而是文档阅读排版。 */
export function renderTextPreviewPage(input: {
  title: string;
  file: string;
  text: string;
  truncated: boolean;
  size: number;
}): string {
  return renderDocumentReviewPage({
    title: input.title,
    file: input.file,
    label: "文本文档",
    text: input.text,
    encoding: "utf-8",
    truncated: input.truncated,
    size: input.size,
    markdown: false,
  });
}

export function renderCodeReviewPage(input: {
  title: string;
  file: string;
  label: string;
  language: string;
  text: string;
  encoding: LocalPreviewEncoding;
  truncated: boolean;
  size: number;
  sourceTruncatedNote?: string;
}): string {
  const formatted = formatReviewCode(input.text, input.language);
  const notices: string[] = [];
  if (input.sourceTruncatedNote) notices.push(`<div class="preview-notice">${escapeHtml(input.sourceTruncatedNote)}</div>`);
  if (formatted.note) notices.push(`<div class="preview-notice danger">${escapeHtml(formatted.note)}</div>`);
  const subtitle = `${formatBytes(input.size)} · ${input.label}${input.truncated ? " · 已截断" : ""}`;
  const body = `${notices.join("")}${truncationNotice(input.truncated, input.size)}<div class="code-shell"><div class="code-toolbar"><span class="code-lang">${escapeHtml(input.language || "code")}</span><span class="code-hint">${formatted.validJson ? "JSON 已格式化 · 只读审阅" : "只读源码审阅"}</span></div><pre class="code-surface" tabindex="0"><code>${renderCodeLines(formatted.text, input.language)}</code></pre></div>`;
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle,
    meta: [encodingLabel(input.encoding), input.language],
    body,
  });
}

function delimiterLabel(delimiter: string): string {
  if (delimiter === "\t") return "制表符";
  if (delimiter === ";") return "分号";
  return "逗号";
}

export function renderTableReviewPage(input: {
  title: string;
  file: string;
  text: string;
  extension: string;
  encoding: LocalPreviewEncoding;
  truncated: boolean;
  size: number;
}): string {
  const delimiter = detectDelimitedSeparator(input.text, input.extension);
  const parsed = parseDelimitedText(input.text, delimiter);
  const rendered = renderDelimitedTable(parsed.rows);
  const notes: string[] = [];
  if (input.truncated) notes.push(truncationNotice(true, input.size));
  if (rendered.truncatedRows || rendered.truncatedColumns) {
    notes.push(
      `<div class="preview-notice">表格过大：仅展示前 ${Math.min(rendered.rowCount, 2_001)} 行、前 ${Math.min(rendered.columnCount, 100)} 列。</div>`,
    );
  }
  if (parsed.malformedQuotes > 0) {
    notes.push(`<div class="preview-notice danger">检测到 ${parsed.malformedQuotes} 个未闭合引号，已按当前可解析内容显示。</div>`);
  }
  const body = `${notes.join("")}<div class="table-page"><div class="table-summary"><span>${rendered.rowCount} 行</span><span>${rendered.columnCount} 列</span><span>${delimiterLabel(delimiter)}分隔</span><span>${rendered.rowCount > 0 ? "首行作为表头" : "空表"}</span></div>${rendered.html}</div>`;
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle: `${formatBytes(input.size)} · 分隔符表格${input.truncated ? " · 已截断" : ""}`,
    meta: [encodingLabel(input.encoding), `${delimiterLabel(delimiter)}分隔`],
    body,
  });
}

function highlightLogLine(line: string): string {
  return escapeHtml(line).replace(
    /\b(FATAL|ERROR|ERR|WARN|WARNING|INFO|DEBUG|TRACE)\b/gi,
    (token) => {
      const level = token.toLowerCase();
      const klass = level === "fatal" || level === "error" || level === "err"
        ? "log-error"
        : level === "warn" || level === "warning"
          ? "log-warn"
          : level === "info"
            ? "log-info"
            : "log-debug";
      return `<span class="${klass}">${token}</span>`;
    },
  );
}

export function renderLogPreviewPage(input: {
  title: string;
  file: string;
  text: string;
  encoding: LocalPreviewEncoding;
  truncated: boolean;
  size: number;
}): string {
  const lines = input.text.replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const body = `<div class="log-surface">${lines
    .map((line, index) => `<span class="log-line"><span class="log-no" aria-hidden="true">${index + 1}</span><span class="log-text">${highlightLogLine(line)}</span></span>`)
    .join("")}</div>`;
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle: `${formatBytes(input.size)} · 日志${input.truncated ? " · 已截断" : ""}`,
    meta: [encodingLabel(input.encoding), `${lines.length} 行`],
    body: `${truncationNotice(input.truncated, input.size)}${body}`,
  });
}

function subtitleTimestamp(line: string): string | null {
  const arrow = line.indexOf("-->");
  if (arrow < 0) return null;
  return line.trim();
}

export function renderSubtitlePreviewPage(input: {
  title: string;
  file: string;
  text: string;
  encoding: LocalPreviewEncoding;
  truncated: boolean;
  size: number;
  extension: string;
}): string {
  const normalized = input.text.replace(/\r\n?/g, "\n");
  const blocks = normalized.split(/\n{2,}/);
  const cues: Array<{ time: string; text: string }> = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((line, index) => !(index === 0 && line.trim().toUpperCase() === "WEBVTT"));
    const timeIndex = lines.findIndex((line) => subtitleTimestamp(line) !== null);
    if (timeIndex < 0) continue;
    const time = subtitleTimestamp(lines[timeIndex]!)!.replace(/\s+(align|line|position|size|region):.*$/i, "");
    const text = lines.slice(timeIndex + 1).join("\n").replace(/<[^>]*>/g, "").trim();
    if (text) cues.push({ time, text });
  }
  let content: string;
  if (cues.length > 0) {
    content = `<div class="subtitle-wrap"><ol class="subtitle-list">${cues
      .map((cue) => `<li class="subtitle-item"><div class="subtitle-time">${escapeHtml(cue.time)}</div><div class="subtitle-text">${escapeHtml(cue.text).replace(/\n/g, "<br>")}</div></li>`)
      .join("")}</ol></div>`;
  } else {
    content = `<div class="code-shell"><pre class="code-surface" tabindex="0"><code>${renderCodeLines(input.text, input.extension === ".vtt" ? "ini" : "plaintext")}</code></pre></div>`;
  }
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle: `${formatBytes(input.size)} · 字幕${input.truncated ? " · 已截断" : ""}`,
    meta: [encodingLabel(input.encoding), cues.length > 0 ? `${cues.length} 条字幕` : "字幕源码"],
    body: `${truncationNotice(input.truncated, input.size)}${content}`,
  });
}

export function renderSvgPreviewPage(input: {
  title: string;
  file: string;
  size: number;
  text: string;
  sourceTruncated: boolean;
  asset?: string;
}): string {
  const preview = input.asset
    ? `<div class="stage"><div class="media-frame"><div class="svg-stage"><img src="${escapeHtml(input.asset)}" alt="${escapeHtml(input.title)}"></div></div></div>`
    : `<div class="preview-notice">SVG 文件为空，当前只显示源码。</div>`;
  const sourceNotice = input.sourceTruncated
    ? `<div class="preview-notice">源码仅显示前 ${formatBytes(LOCAL_PREVIEW_TEXT_MAX_BYTES)}；图像预览仍使用完整 SVG 文件。</div>`
    : "";
  const source = `<details class="source-details"><summary>查看 SVG 源码</summary><pre><code>${renderCodeLines(input.text, "xml")}</code></pre></details>`;
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle: `${formatBytes(input.size)} · SVG 矢量图${input.sourceTruncated ? " · 源码已截断" : ""}`,
    meta: ["XML", "脚本已隔离"],
    extraCsp: "img-src 'self' file:",
    body: `<div class="document-wrap">${preview}${sourceNotice}${source}</div>`,
  });
}

export function renderMediaReviewPage(input: {
  title: string;
  file: string;
  kind: "audio" | "video";
  label: string;
  mime: string;
  size: number;
  asset: string;
}): string {
  const element = input.kind === "audio"
    ? `<audio controls preload="metadata" src="${escapeHtml(input.asset)}"></audio>`
    : `<video controls preload="metadata" src="${escapeHtml(input.asset)}"></video>`;
  const body = `<div class="stage"><div class="media-frame${input.kind === "audio" ? " audio-frame" : ""}">${element}<div class="media-meta"><span class="meta-chip">${escapeHtml(input.mime)}</span><span class="meta-chip">${escapeHtml(formatBytes(input.size))}</span></div></div></div>`;
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle: `${formatBytes(input.size)} · ${input.label}`,
    meta: [input.mime, "原生播放器"],
    extraCsp: "media-src 'self' file:",
    body,
    mainClass: "center",
  });
}

function fontFormat(extension: string): string {
  if (extension === ".woff2") return "woff2";
  if (extension === ".woff") return "woff";
  if (extension === ".otf") return "opentype";
  if (extension === ".eot") return "embedded-opentype";
  return "truetype";
}

export function renderFontReviewPage(input: {
  title: string;
  file: string;
  extension: string;
  size: number;
  asset: string;
}): string {
  const format = fontFormat(input.extension);
  const style = `@font-face{font-family:LoopsoarPreviewFont;src:url("${escapeHtml(input.asset)}") format("${format}");font-display:block}`;
  const body = `<style>${style}</style><div class="stage"><div class="font-page"><div class="font-card"><div class="font-card-head"><span>字体样张</span><span>${escapeHtml(format)}</span></div><div class="font-sample font-xl" style="font-family:LoopsoarPreviewFont,var(--sans)">Loopsoar 0123456789 字体预览</div><div class="font-sample font-lg" style="font-family:LoopsoarPreviewFont,var(--sans)">The quick brown fox jumps over the lazy dog.</div><div class="font-sample font-md" style="font-family:LoopsoarPreviewFont,var(--sans)">看着屏幕操作，稳定地完成每一个动作。</div><div class="font-sample font-sm" style="font-family:LoopsoarPreviewFont,var(--sans)">ABCDEFGHIJKLMNOPQRSTUVWXYZ / abcdefghijklmnopqrstuvwxyz / !@#$%^&*()_-+=[]{}:;,.?</div></div></div></div>`;
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle: `${formatBytes(input.size)} · 字体样张`,
    meta: [format.toUpperCase(), "本地字体"],
    extraCsp: "font-src 'self' file:",
    body,
    mainClass: "center",
  });
}

function renderHexRows(bytes: Buffer): string {
  if (bytes.length === 0) return '<div class="empty-state">无可显示的字节数据。</div>';
  const rows: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const row = bytes.subarray(offset, Math.min(offset + 16, bytes.length));
    const hex = Array.from(row, (byte) => byte.toString(16).padStart(2, "0").toUpperCase()).join(" ");
    const ascii = Array.from(row, (byte) => (byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : ".")).join("");
    rows.push(
      `<div class="hex-row"><span class="hex-offset">${offset.toString(16).padStart(8, "0").toUpperCase()}</span><span class="hex-bytes">${hex}</span><span class="hex-ascii">${escapeHtml(ascii)}</span></div>`,
    );
  }
  return `<div class="hex-dump">${rows.join("")}</div>`;
}

export function renderBinaryPreviewPage(input: {
  title: string;
  file: string;
  size: number;
  mtime: Date;
  bytes: Buffer;
  detected?: string;
}): string {
  const detected = input.detected || detectKnownMagicLabel(input.bytes) || "未识别的二进制格式";
  const shown = Math.min(input.bytes.length, 512);
  const meta = `<div class="meta-grid"><div class="meta-item"><div class="meta-key">文件大小</div><div class="meta-val">${escapeHtml(formatBytes(input.size))}</div></div><div class="meta-item"><div class="meta-key">修改时间</div><div class="meta-val">${escapeHtml(input.mtime.toLocaleString("zh-CN"))}</div></div><div class="meta-item"><div class="meta-key">内容侦测</div><div class="meta-val">${escapeHtml(detected)}</div></div><div class="meta-item"><div class="meta-key">文件路径</div><div class="meta-val">${escapeHtml(input.file)}</div></div></div>`;
  const bytesShown = input.bytes.subarray(0, 512);
  const body = `<div class="binary-page"><h2 class="info-title">无法在应用内预览此类型的原始内容</h2><p class="info-copy">该文件仍可作为附件交给 Agent，或由后续内置文件资源管理器处理。下面保留可读的格式信息与字节摘要。</p>${meta}<div class="hex-head"><span>十六进制摘要</span><span>前 ${shown} 字节${input.size > shown ? ` / 共 ${formatBytes(input.size)}` : ""}</span></div>${renderHexRows(bytesShown)}</div>`;
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle: `${formatBytes(input.size)} · 二进制文件`,
    meta: [detected, `${shown} B 摘要`],
    body,
  });
}

/** 兼容旧接口：只给元数据，不带文件内容摘要。 */
export function renderFileInfoPage(input: { title: string; file: string; size: number; mtime: Date }): string {
  return renderBinaryPreviewPage({ ...input, bytes: Buffer.alloc(0) });
}

export function renderArchivePreviewPage(input: {
  title: string;
  file: string;
  size: number;
  mtime: Date;
  detected?: string;
}): string {
  const detected = input.detected || "压缩包 / 归档容器";
  const body = `<div class="stage"><div class="page-message"><div class="glyph" aria-hidden="true">ZIP</div><h2>压缩包类文件暂不在这里展开</h2><p>Loopsoar 计划在后续内置文件资源管理器中统一显示压缩包、目录与归档内容；本轮只显示容器元数据，不执行解包。</p><div class="preview-meta" style="justify-content:center;margin-top:14px"><span class="meta-chip accent">${escapeHtml(detected)}</span><span class="meta-chip">${escapeHtml(formatBytes(input.size))}</span><span class="meta-chip">${escapeHtml(input.mtime.toLocaleString("zh-CN"))}</span></div></div></div>`;
  return pageShell({
    title: input.title,
    file: input.file,
    subtitle: `${formatBytes(input.size)} · 归档文件`,
    meta: [detected, "暂缓展开"],
    body,
    mainClass: "center",
  });
}
