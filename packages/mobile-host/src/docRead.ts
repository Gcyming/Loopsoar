/**
 * 零依赖文档读取：docx / xlsx / pdf。
 *
 * 为什么不用现成库：手机包里每加一个解析库就是几 MB（pdfjs 尤其重），而这三件事的
 * 公共部分其实很小——docx/xlsx 都是 ZIP+XML，Node 自带 zlib 就能解；pdf 只需要
 * 解出内容流里的文本片段。自己写既省体积，也避免原生依赖在 Android 上的 ABI 问题。
 *
 * 边界说清楚：只抽**文本**，不还原版面、不做 OCR、不解公式；扫描件会明确告知无文本。
 */
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

/* ────────────────────────── ZIP ────────────────────────── */

interface ZipEntry {
  name: string;
  data: Buffer;
}

/**
 * 读 ZIP 的中央目录并解出每个条目（只支持 store 与 deflate，足够 docx/xlsx）。
 *
 * 只读中央目录（EOCD → 目录项）而不是扫本地头：本地头里的长度字段在有 data descriptor
 * 时会写 0，扫下去会错位——Office 生成的文件正好常带 descriptor。
 */
export function readZip(buffer: Buffer): Map<string, ZipEntry> {
  const entries = new Map<string, ZipEntry>();
  // 从尾部找 EOCD 签名 0x06054b50（注释最长 64KB）
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 ZIP（找不到中央目录）");
  const total = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);

  for (let index = 0; index < total; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    offset += 46 + nameLength + extraLength + commentLength;

    // 本地头的 name/extra 长度可能与中央目录不同，必须重读
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const raw = buffer.subarray(start, start + compressedSize);
    try {
      const data = method === 0 ? Buffer.from(raw) : method === 8 ? zlib.inflateRawSync(raw) : Buffer.alloc(0);
      if (data.length > 0) entries.set(name, { name, data });
    } catch {
      // 单个条目坏了不影响其它
    }
  }
  return entries;
}

/* ────────────────────────── XML 文本 ────────────────────────── */

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

export function decodeXml(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

/** 从 document.xml 里按段落抽文字（<w:p> / <w:t>）。 */
export function docxText(xml: string): string {
  const paragraphs: string[] = [];
  const paraRe = /<w:p[\s>][\s\S]*?<\/w:p>|<w:p\/>/g;
  for (const match of xml.matchAll(paraRe)) {
    const block = match[0];
    const runs = [...block.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((row) => decodeXml(row[1] ?? ""));
    // 制表符与换行在 Word 里是独立标签
    const tabs = (block.match(/<w:tab\s*\/>/g) ?? []).length;
    const text = runs.join("") + (tabs > 0 ? "\t" : "");
    paragraphs.push(text);
  }
  return paragraphs.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/* ────────────────────────── DOCX ────────────────────────── */

export function readDocx(buffer: Buffer, maxChars: number): { text: string; truncated: boolean } {
  const zip = readZip(buffer);
  const document = zip.get("word/document.xml");
  if (!document) throw new Error("docx 里找不到 word/document.xml（可能不是 Word 文档）");
  let text = docxText(document.data.toString("utf8"));
  const truncated = text.length > maxChars;
  if (truncated) text = text.slice(0, maxChars) + "\n…（已截断，全文 " + text.length + " 字符）";
  return { text, truncated };
}

/* ────────────────────────── XLSX ────────────────────────── */

/** 解析 sharedStrings.xml（单元格的共享字符串表）。 */
function sharedStrings(zip: Map<string, ZipEntry>): string[] {
  const file = zip.get("xl/sharedStrings.xml");
  if (!file) return [];
  const xml = file.data.toString("utf8");
  const out: string[] = [];
  for (const match of xml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const block = match[1] ?? "";
    out.push([...block.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((row) => decodeXml(row[1] ?? "")).join(""));
  }
  return out;
}

/** 把 A1 / B12 这样的引用折算成列序号（0 起）。 */
function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref)?.[0] ?? "A";
  let value = 0;
  for (const char of letters) value = value * 26 + (char.charCodeAt(0) - 64);
  return value - 1;
}

export function readXlsx(buffer: Buffer, maxChars: number, maxRows = 200): { text: string; sheets: string[]; truncated: boolean } {
  const zip = readZip(buffer);
  const strings = sharedStrings(zip);
  const sheetFiles = [...zip.keys()].filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort();
  if (sheetFiles.length === 0) throw new Error("xlsx 里没有工作表");
  const out: string[] = [];
  const sheets: string[] = [];
  let rows = 0;
  for (const name of sheetFiles) {
    const xml = zip.get(name)?.data.toString("utf8") ?? "";
    const title = /<sheetPr[^>]*name="([^"]*)"/.exec(xml)?.[1] ?? name.split("/").pop() ?? name;
    sheets.push(title);
    if (rows >= maxRows) break;
    out.push("### " + title);
    for (const rowMatch of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      if (rows >= maxRows) break;
      const cells: string[] = [];
      for (const cellMatch of (rowMatch[1] ?? "").matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cellMatch[1] ?? "";
        const body = cellMatch[2] ?? "";
        const ref = /r="([A-Z]+\d+)"/.exec(attrs)?.[1] ?? "A1";
        const type = /t="([^"]*)"/.exec(attrs)?.[1] ?? "n";
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
        let value = "";
        if (type === "s") value = strings[Number(raw)] ?? "";
        else if (type === "inlineStr") value = decodeXml(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/.exec(body)?.[1] ?? "");
        else value = decodeXml(raw);
        const index = columnIndex(ref);
        while (cells.length < index) cells.push("");
        cells[index] = value;
      }
      rows += 1;
      if (cells.some((cell) => cell.trim().length > 0)) out.push(cells.join("\t").replace(/\t+$/, ""));
    }
  }
  let text = out.join("\n");
  const truncated = text.length > maxChars;
  if (truncated) text = text.slice(0, maxChars) + "\n…（已截断，全文 " + text.length + " 字符）";
  return { text, sheets, truncated };
}

/* ────────────────────────── PDF ────────────────────────── */

/** 解压对象流/内容流里可能的 Flate 数据。 */
function tryInflate(buffer: Buffer): Buffer {
  try { return zlib.inflateSync(buffer); } catch { /* 不是 zlib 流 */ }
  try { return zlib.inflateRawSync(buffer); } catch { /* 不是 raw deflate */ }
  return buffer;
}

/**
 * 从 PDF 抽文本（只认未加密、带文本层的 PDF）。
 *
 * 做法：找所有 stream…endstream，解压后按 BT/ET 文本块提取 Tj / TJ / ' / " 里的字符串。
 * 这不是排版还原，但对"读一份文档/论文/合同"够用；扫描件没有文本层，会得到空串并由调用方提示。
 */
export function readPdf(buffer: Buffer, maxChars: number): { text: string; pages: number; truncated: boolean } {
  if (/\/Encrypt\b/.test(buffer.subarray(0, Math.min(buffer.length, 4096)).toString("latin1"))) {
    throw new Error("PDF 已加密，无法读取");
  }
  const pages = (buffer.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length;
  const chunks: string[] = [];
  let total = 0;
  const streamRe = /stream\r?\n/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(buffer.toString("latin1"))) !== null) {
    const start = match.index + match[0].length;
    const end = buffer.indexOf("endstream", start, "latin1");
    if (end < 0) break;
    const raw = buffer.subarray(start, end);
    const data = tryInflate(raw).toString("latin1");
    if (!/BT[\s\S]*ET/.test(data)) continue;
    let text = "";
    for (const block of data.matchAll(/BT([\s\S]*?)ET/g)) {
      const body = block[1] ?? "";
      for (const token of body.matchAll(/\(((?:\\.|[^\\()])*)\)\s*Tj|\(((?:\\.|[^\\()])*)\)\s*'|\[([\s\S]*?)\]\s*TJ/g)) {
        const single = token[1] ?? token[2];
        if (single !== undefined) text += unescapePdf(single);
        else {
          for (const piece of (token[3] ?? "").matchAll(/\(((?:\\.|[^\\()])*)\)/g)) text += unescapePdf(piece[1] ?? "");
        }
      }
      text += "\n";
    }
    if (text.trim().length > 0) {
      chunks.push(text);
      total += text.length;
      if (total >= maxChars) break;
    }
  }
  let merged = chunks.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const truncated = merged.length > maxChars;
  if (truncated) merged = merged.slice(0, maxChars) + "\n…（已截断，全文 " + merged.length + " 字符）";
  return { text: merged, pages, truncated };
}

function unescapePdf(text: string): string {
  return text.replace(/\\([nrtbf()\\]|[0-7]{1,3})/g, (whole, body: string) => {
    switch (body) {
      case "n": return "\n";
      case "r": return "\r";
      case "t": return "\t";
      case "b": return "\b";
      case "f": return "\f";
      case "(": return "(";
      case ")": return ")";
      case "\\": return "\\";
      default:
        if (/^[0-7]{1,3}$/.test(body)) return String.fromCharCode(Number.parseInt(body, 8));
        return whole;
    }
  });
}

/** 按扩展名分派。 */
export function readDocument(
  file: string,
  maxChars: number,
): { kind: "docx" | "xlsx" | "pdf"; text: string; note?: string } {
  const ext = path.extname(file).toLowerCase();
  const buffer = fs.readFileSync(file);
  if (ext === ".docx") return { kind: "docx", text: readDocx(buffer, maxChars).text };
  if (ext === ".xlsx") {
    const result = readXlsx(buffer, maxChars);
    return { kind: "xlsx", text: result.text, note: result.sheets.length > 1 ? "工作表：" + result.sheets.join("、") : undefined };
  }
  if (ext === ".pdf") {
    const result = readPdf(buffer, maxChars);
    return { kind: "pdf", text: result.text, note: result.pages > 0 ? "共 " + result.pages + " 页" : undefined };
  }
  throw new Error("只支持 .docx / .xlsx / .pdf（收到 " + (ext || "无扩展名") + "）");
}
