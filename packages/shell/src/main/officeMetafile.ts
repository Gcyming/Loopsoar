/**
 * 图片载体里的**文字**抽取：WMF / EMF（Windows 元文件）。
 *
 * 为什么需要：很多老课件把公式/框图做成嵌入图片，文字层里一个字都没有。
 * 但 WMF/EMF 不是位图——它们是**绘图命令流**，`ExtTextOut` / `TextOut` 这类记录
 * 明确携带字符与坐标。只要按记录头解析，就能把公式原样读出来，不需要 OCR。
 *
 * 两种真实变体都要认（这是实测踩出来的）：
 *   1. 标准 WMF：`0xD7CDC69A` 占位头 + 18 字节头 + 记录；
 *   2. **PowerPoint 嵌入的 WMF**：14 字节自定义头 + **zlib 压缩**的 META 记录流。
 *      把它当标准 WMF 读会在 `maxRecord` 上错位（那是 4 字节 DWORD，不是 WORD），
 *      解析出满屏乱码。这里先探 zlib，成功才解，失败回退标准。
 *
 * 边界：记录数与字符数有上限；坐标只用于排序（不改动字符本身）。
 */
import zlib from "node:zlib";
import { decodeSymbolSegment } from "./officeSymbol.js";

/** 一条被抽出来的文字（带坐标，供跨记录排序）。 */
export interface MetafileText {
  text: string;
  /** 逻辑坐标（WMF 是 16 位，EMF 是 32 位）；缺失时为 0。 */
  x: number;
  y: number;
}

export interface MetafileResult {
  texts: MetafileText[];
  /** 解析器认定的实际格式（标准/压缩/EMF）。 */
  format: "wmf" | "wmf-zlib" | "emf" | "unknown";
  warnings: string[];
}

/** 安全上限：单文件最多收这么多记录/字符。 */
const MAX_RECORDS = 2_000_000;
const MAX_CHARS = 2_000_000;

/** WMF 里与文字相关的记录类型（META_*）。 */
const WMF_TEXT_OUT = 0x0521;
const WMF_EXT_TEXT_OUT = 0x0a32;
const WMF_SET_TEXT_ALIGN = 0x012e;
const WMF_SET_TEXT_CHAR_EXTRA = 0x0104;
/** META_CREATEFONTINDIRECT：创建字体对象，带 LOGFONT（含字体名）。 */
const WMF_CREATE_FONT_INDIRECT = 0x02fb;
/** META_SELECTOBJECT：切换到某个已创建的对象（这里只关心字体）。 */
const WMF_SELECT_OBJECT = 0x012d;

/** EMF 里与文字相关的记录类型（EMR_*）。 */
const EMR_EXTTEXTOUTW = 84;
const EMR_EXTTEXTOUTA = 83;

/** 标准 WMF 头：前 4 字节是可放置元文件标记。 */
const WMF_PLACEABLE = 0x9ac6cdd7;
/**
 * EMF 头里的 ` EMF` 签名，位置在偏移 **40**（0x28），不是 0。
 *
 * EMR_HEADER 的结构是：iType(4) nSize(4) rclBounds(16) rclFrame(16) **dSignature(4)** nVersion(4)…
 * 偏移 0 是 iType（恒为 1）。早期把签名当在偏移 0 判断，于是永远识别不出 EMF。
 */
const EMF_SIGNATURE_OFFSET = 40;
const EMF_SIGNATURE = 0x464d4520;

/**
 * 尝试把「14 字节头 + zlib」这种 PowerPoint 变体解压成 META 记录流。
 *
 * 判据取「前 14 字节之后能否 inflate 出一段以 META 记录开头的合理数据」：
 * 不看魔数（各家写的头字节不一样），只看解压结果像不像记录流。
 */
function tryInflateWrapped(buffer: Buffer): Buffer | null {
  if (buffer.length < 32) return null;
  // 14 字节头之后可能是原始 deflate（最常见），也可能是带 zlib 头的
  for (const candidate of [
    () => zlib.inflateSync(buffer.subarray(14), { maxOutputLength: 64 * 1024 * 1024 }),
    () => zlib.inflateRawSync(buffer.subarray(14), { maxOutputLength: 64 * 1024 * 1024 }),
    () => zlib.inflateSync(buffer.subarray(8), { maxOutputLength: 64 * 1024 * 1024 }),
  ]) {
    try {
      const out = candidate();
      if (out.length < 6) continue;
      // 合理的 META 记录：类型在 0x0000-0x0BFF、长度 <= 输出长度
      const size = out.readUInt32LE(2);
      const type = out.readUInt16LE(0);
      if (type <= 0x0c00 && size >= 6 && size <= out.length) return out;
    } catch {
      // 不是这个变体，继续试
    }
  }
  return null;
}

/**
 * 解析 WMF 记录流（已是解压后的 META 记录）。
 *
 * 每条记录：size(DWORD) + function(WORD) + params。文字类记录的布局：
 *   · META_EXTTEXTOUT (0x0A32)：y(2) x(2) count(2) options(2) [rect(8) if options&6] string
 *   · META_TEXTOUT (0x0521)：count(2) string x(2) y(2)
 * 字符串是 ANSI（含 GBK 字节），需按内容判断编码。
 */
function parseWmfRecords(records: Buffer, texts: MetafileText[], warnings: string[]): void {
  let offset = 0;
  let count = 0;
  let chars = 0;
  /**
   * 当前字体名（用于 Symbol → 希腊字母转换）。
   *
   * 为什么必须跟踪而不是全局转换：Symbol 字体下 `w` 是 ω，但普通字体下 `w` 就是 w。
   * 无条件映射会把正文里的速度/宽度变量全改掉 —— 那是制造错误而不是修复。
   * WMF 的 CreateFontIndirect 记录里带 LOGFONT，字体名就在末尾的 32 字节里。
   */
  let currentFont: string | undefined;
  /** 对象表：CreateFontIndirect 的下标 → 字体名（SelectObject 用它切换）。 */
  const fontObjects = new Map<number, string>();
  let objectIndex = 0;
  while (offset + 6 <= records.length && count < MAX_RECORDS) {
    const size = records.readUInt32LE(offset);
    const fn = records.readUInt16LE(offset + 4);
    // size 至少 6（自身头）且不能超过剩余长度，否则判定为误判流
    if (size < 6 || offset + size > records.length) break;
    const params = records.subarray(offset + 6, offset + size);
    count += 1;
    offset += size;

    if (fn === WMF_EXT_TEXT_OUT && params.length >= 8) {
      const y = params.readInt16LE(0);
      const x = params.readInt16LE(2);
      const length = params.readInt16LE(4);
      const options = params.readInt16LE(6);
      let cursor = 8;
      // options 的 bit1/bit2 表示后面带一个矩形（8 字节）
      if ((options & 0x06) !== 0) cursor += 8;
      const raw = params.subarray(cursor, cursor + Math.max(0, length));
      const text = decodeSymbolSegment(decodeMetafileString(raw), currentFont);
      if (text) {
        texts.push({ text, x, y });
        chars += text.length;
        if (chars > MAX_CHARS) {
          warnings.push("文字总量超过上限，后续已停止");
          return;
        }
      }
    } else if (fn === WMF_TEXT_OUT && params.length >= 2) {
      const length = params.readInt16LE(0);
      const raw = params.subarray(2, 2 + Math.max(0, length));
      const text = decodeSymbolSegment(decodeMetafileString(raw), currentFont);
      const rest = params.subarray(2 + Math.max(0, length));
      const x = rest.length >= 4 ? rest.readInt16LE(2) : 0;
      const y = rest.length >= 4 ? rest.readInt16LE(0) : 0;
      if (text) {
        texts.push({ text, x, y });
        chars += text.length;
        if (chars > MAX_CHARS) {
          warnings.push("文字总量超过上限，后续已停止");
          return;
        }
      }
    } else if (fn === WMF_CREATE_FONT_INDIRECT) {
      // LOGFONT 的前 18 字节是数值字段，之后 32 字节是 face name（ANSI）
      if (params.length >= 18 + 32) {
        // subarray 返回的是 Uint8Array 视图，filter 后仍是 Uint8Array（toString 不带编码参数），
        // 所以先按 Buffer 收集非零字节再解码。
        const face = Buffer.from(Array.from(params.subarray(18, 50)).filter((byte) => byte !== 0)).toString("latin1").trim();
        if (face) fontObjects.set(objectIndex, face);
      }
      objectIndex += 1;
    } else if (fn === WMF_SELECT_OBJECT && params.length >= 2) {
      const selected = params.readUInt16LE(0);
      const face = fontObjects.get(selected);
      if (face !== undefined) currentFont = face;
      objectIndex += 1;
    } else if (fn === WMF_SET_TEXT_ALIGN || fn === WMF_SET_TEXT_CHAR_EXTRA) {
      // 只影响排版，不产出文字
    }
  }
  if (count === 0) warnings.push("WMF 记录流里没有可读记录（可能不是元文件）");
}

/**
 * 解析 EMF 记录流。
 *
 * EMF 记录头：type(4) size(4)；EXTTEXTOUTW 的布局与 WMF 不同
 * （参考点 POINTL 在前，字符数是 4 字节，字符串是 UTF-16LE）。
 */
function parseEmfRecords(records: Buffer, texts: MetafileText[], warnings: string[]): void {
  let offset = 0;
  let count = 0;
  while (offset + 8 <= records.length && count < MAX_RECORDS) {
    const type = records.readUInt32LE(offset);
    const size = records.readUInt32LE(offset + 4);
    if (size < 8 || offset + size > records.length) break;
    const params = records.subarray(offset + 8, offset + size);
    const recordStart = offset;
    count += 1;
    offset += size;
    if (type !== EMR_EXTTEXTOUTW && type !== EMR_EXTTEXTOUTA) continue;
    /**
     * EMRTEXT 的位置：记录头(8) + rclBounds(16) + iGraphicsMode(4) + exScale(4) + eyScale(4) = 36 起。
     * 因此（相对 params，已跳过 8 字节头）：
     *   ptlReference.x @ 28、.y @ 32、nChars @ 36、offString @ 40、fOptions @ 44、rcl @ 48。
     * offString 是**相对整条记录起点**的偏移，取值时要减掉记录头。
     */
    if (params.length < 48) continue;
    const x = params.readInt32LE(28);
    const y = params.readInt32LE(32);
    const nChars = params.readUInt32LE(36);
    const offString = params.readUInt32LE(40);
    const stringAt = offString - 8;
    if (stringAt < 0 || stringAt >= params.length) continue;
    const byteLength = type === EMR_EXTTEXTOUTW ? nChars * 2 : nChars;
    const raw = params.subarray(stringAt, Math.min(stringAt + byteLength, params.length));
    const text = type === EMR_EXTTEXTOUTW ? raw.toString("utf16le").replace(/\u0000+/g, "") : decodeMetafileString(raw);
    if (text) texts.push({ text, x, y });
    void recordStart;
  }
  if (count === 0) warnings.push("EMF 记录流里没有可读记录");
}

/**
 * 元文件里的字符串解码：先按 UTF-8 试，出现替换字符就按 GBK。
 *
 * 不能一律 latin1：中文课件的公式说明是 GBK 双字节，按 latin1 会变成 Ã·Â± 这种。
 */
function decodeMetafileString(raw: Buffer): string {
  const cleaned = raw.subarray(0, raw.length).filter((byte) => byte !== 0x00);
  const buffer = Buffer.from(cleaned);
  if (buffer.length === 0) return "";
  const utf8 = buffer.toString("utf8");
  if (!utf8.includes("\uFFFD")) return utf8.trim();
  try {
    return new TextDecoder("gbk").decode(buffer).trim();
  } catch {
    return buffer.toString("latin1").trim();
  }
}

/**
 * 入口：从一段图片字节里抽出文字。
 *
 * 自动判别 EMF / 标准 WMF / PowerPoint 压缩 WMF。
 */
export function extractMetafileText(buffer: Buffer): MetafileResult {
  const texts: MetafileText[] = [];
  const warnings: string[] = [];

  // EMF
  if (buffer.length >= EMF_SIGNATURE_OFFSET + 4 && buffer.readUInt32LE(EMF_SIGNATURE_OFFSET) === EMF_SIGNATURE) {
    parseEmfRecords(buffer, texts, warnings);
    return { texts, format: "emf", warnings };
  }

  // PowerPoint 的「14 字节头 + zlib」
  const inflated = tryInflateWrapped(buffer);
  if (inflated) {
    parseWmfRecords(inflated, texts, warnings);
    if (texts.length > 0) return { texts, format: "wmf-zlib", warnings };
  }

  // 标准 WMF：先跳过可放置头（22 字节）或直接是 18 字节头
  let start = 0;
  if (buffer.length >= 22 && buffer.readUInt32LE(0) === WMF_PLACEABLE) start = 22;
  else if (buffer.length >= 18) {
    // 头：type(2) headersize(2) version(2) size(4) objects(2) maxrecord(4) params(2)
    const headerSize = buffer.readUInt16LE(2);
    if (headerSize === 9) start = 18;
  }
  if (start > 0 && start < buffer.length) {
    parseWmfRecords(buffer.subarray(start), texts, warnings);
    return { texts, format: "wmf", warnings };
  }

  // 兜底：有的文件直接就是记录流（没有头）
  parseWmfRecords(buffer, texts, warnings);
  return { texts, format: texts.length > 0 ? "wmf" : "unknown", warnings };
}

/**
 * 把抽出的文字按**版面顺序**重排（同 `y` 归一行、行内按 `x` 升序）。
 *
 * 为什么重要：元文件的绘制顺序不是阅读顺序（公式常从中间画起），
 * 直接按记录顺序拼接会得到「= + 2 1」这种不可读结果。
 */
export function layoutMetafileText(texts: MetafileText[]): string {
  if (texts.length === 0) return "";
  const sorted = [...texts].sort((a, b) => (a.y === b.y ? a.x - b.x : a.y - b.y));
  const lines: { y: number; parts: { x: number; text: string }[] }[] = [];
  // 同一行的判定阈值：元文件坐标单位不一，取「相邻两段 y 差 <= 2」为同行
  const LINE_TOLERANCE = 2;
  for (const item of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - item.y) <= LINE_TOLERANCE) {
      last.parts.push({ x: item.x, text: item.text });
      continue;
    }
    lines.push({ y: item.y, parts: [{ x: item.x, text: item.text }] });
  }
  return lines
    .map((line) => line.parts.sort((a, b) => a.x - b.x).map((part) => part.text).join("").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}
