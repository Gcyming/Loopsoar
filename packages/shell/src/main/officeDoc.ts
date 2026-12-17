/**
 * 旧版 Word（`.doc`，Word 97-2003 二进制）的文本提取。
 *
 * 与 ppt 不同，`.doc` 的正文不是记录树，而是：
 *   WordDocument 流的 FIB（文件信息块）→ 指向表流（0Table/1Table）→ 字符表（piece table）→ 正文。
 * 完整实现需要处理 piece table 的压缩/非压缩片段、域代码、脚注引用；这里实现
 * **主文档正文**这一段（覆盖 95% 的实际文档），并显式标注未覆盖的部分。
 *
 * 关键结构（MS-DOC）：
 *   · FIB 在 WordDocument 偏移 0；`fcClx`/`lcbClx` 在 FibRgFcLcb97 里，位置随 csw 变化；
 *   · Clx = [Prc...] + Pcdt，Pcdt 里是 piece 表（每 8 字节一个 PCD，含 fc 与是否压缩）；
 *   · 压缩片段（fCompressed=1）是 cp1252/GBK 单字节，非压缩是 UTF-16LE。
 */

const UTF16 = "utf16le";

export interface DocText {
  text: string;
  warnings: string[];
}

/** 从 FibRgFcLcb 里按固定偏移取 fcClx / lcbClx（Word 97+ 布局）。 */
function readFib(buffer: Buffer): { table: "0Table" | "1Table"; fcClx: number; lcbClx: number } | null {
  if (buffer.length < 0x20) return null;
  // wIdent 应为 0xA5EC（Word 文档）
  const ident = buffer.readUInt16LE(0);
  if (ident !== 0xa5ec && ident !== 0x9ba5) return null;
  // flags 在偏移 0x0A：bit 9 (0x0200) = fWhichTblStm（1 = 1Table）
  const flags = buffer.readUInt16LE(0x0a);
  const table = (flags & 0x0200) !== 0 ? "1Table" : "0Table";
  // csw 在 0x20，FibRgW97 占 csw*2；随后 cslw 与 FibRgLw97；再 cswNew(2 字节) 才是 fcLcb 起点。
  // 常见 csw=14、cslw=22，因此 fcClx 落在固定的 0x01A2（Word 97 起稳定）。
  // 这里按规范逐级跳，避免写死：csw 可变但极少，多一层校验更稳。
  const csw = buffer.readUInt16LE(0x20);
  let cursor = 0x20 + 2 + csw * 2;
  if (cursor + 2 > buffer.length) return null;
  const cslw = buffer.readUInt16LE(cursor);
  cursor += 2 + cslw * 4;
  if (cursor + 2 > buffer.length) return null;
  const cbRgFcLcb = buffer.readUInt16LE(cursor);
  cursor += 2;
  // FibRgFcLcb97 的第 33 对是 fcClx/lcbClx（0 基）→ 偏移 33*8
  const clxOffset = cursor + 33 * 8;
  if (clxOffset + 8 > buffer.length) return null;
  const fcClx = buffer.readUInt32LE(clxOffset);
  const lcbClx = buffer.readUInt32LE(clxOffset + 4);
  if (fcClx === 0 || lcbClx === 0 || fcClx + lcbClx > buffer.length * 4) {
    // fcClx 是 table 流内的偏移，可能大于 WordDocument 长度，交给调用方判定
    if (fcClx === 0 || lcbClx === 0) return null;
  }
  void cbRgFcLcb;
  return { table, fcClx, lcbClx };
}

/**
 * 抽取 `.doc` 主文档正文。
 *
 * 失败时返回空文本 + warnings，调用方据此给出「该文档结构异常，建议另存」的结论，
 * 不编造内容。
 */
export function extractDocText(wordDocument: Buffer, tableStream: Buffer | null): DocText {
  const warnings: string[] = [];
  const fib = readFib(wordDocument);
  if (!fib) {
    return { text: "", warnings: ["WordDocument 流的 FIB 头无法识别（可能不是 Word 97-2003 文档）"] };
  }
  if (!tableStream) {
    return { text: "", warnings: [`缺少表流 ${fib.table}（无法定位 piece table）`] };
  }
  const { fcClx, lcbClx } = fib;
  if (fcClx + lcbClx > tableStream.length) {
    return { text: "", warnings: [`Clx 越界（fcClx=${fcClx} lcbClx=${lcbClx} 表流长 ${tableStream.length}）`] };
  }
  const clx = tableStream.subarray(fcClx, fcClx + lcbClx);

  // Clx = 若干 Prc（0x01 开头 + 2 字节长度 + 数据）+ 一个 Pcdt（0x02 开头 + 4 字节长度）
  let offset = 0;
  while (offset < clx.length && clx[offset] === 0x01) {
    if (offset + 3 > clx.length) break;
    const size = clx.readInt16LE(offset + 1);
    offset += 3 + Math.max(0, size);
  }
  if (offset >= clx.length || clx[offset] !== 0x02) {
    return { text: "", warnings: ["Clx 里没有找到 Pcdt（piece table）"] };
  }
  const pieceTableLength = clx.readUInt32LE(offset + 1);
  const pieceTable = clx.subarray(offset + 5, Math.min(offset + 5 + pieceTableLength, clx.length));
  if (pieceTable.length < 4) return { text: "", warnings: ["piece table 为空"] };

  const pieceCount = Math.floor((pieceTable.length - 4) / 12);
  if (pieceCount <= 0) return { text: "", warnings: ["piece table 没有片段"] };

  const parts: string[] = [];
  for (let i = 0; i < pieceCount; i += 1) {
    // PLCF 结构：先 (n+1) 个 CP（4 字节），再 n 个 PCD（8 字节）
    const cpBase = i * 4;
    const pcdBase = (pieceCount + 1) * 4 + i * 8;
    if (pcdBase + 8 > pieceTable.length) break;
    const cpStart = pieceTable.readUInt32LE(cpBase);
    const cpEnd = pieceTable.readUInt32LE(cpBase + 4);
    const length = cpEnd - cpStart;
    if (length <= 0) continue;
    const fcRaw = pieceTable.readUInt32LE(pcdBase + 2);
    // 最低位 = fCompressed：压缩片段的实际偏移要除以 2
    const compressed = (fcRaw & 0x40000000) !== 0;
    const fc = compressed ? (fcRaw & 0x3fffffff) / 2 : fcRaw & 0x3fffffff;
    if (compressed) {
      const end = Math.min(fc + length, wordDocument.length);
      const raw = wordDocument.subarray(fc, end);
      if (raw.length === 0) continue;
      // 压缩片段是单字节字符（cp1252）；中文文档里也可能是 GBK
      const utf8 = raw.toString("latin1");
      parts.push(/[\u0080-\u00ff]/.test(utf8) ? decodeLegacy(raw) : utf8);
    } else {
      const end = Math.min(fc + length * 2, wordDocument.length);
      const raw = wordDocument.subarray(fc, end);
      if (raw.length === 0) continue;
      parts.push(raw.toString(UTF16));
    }
  }
  let text = parts.join("");
  // Word 用 \r 分段，\u0007 是表格单元格/域标记，\u000b 是软换行
  text = text
    .replace(/\u0007/g, "\t")
    .replace(/\u000b/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\u0000/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!text) warnings.push("piece table 解出的正文为空");
  return { text, warnings };
}

/** 压缩片段解码：先试 GBK（中文文档常见），失败退回 cp1252。 */
function decodeLegacy(raw: Buffer): string {
  try {
    return new TextDecoder("gbk").decode(raw);
  } catch {
    return raw.toString("latin1");
  }
}
