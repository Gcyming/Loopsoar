/**
 * 旧版 Excel（`.xls`，BIFF8）的单元格文本提取。
 *
 * BIFF8 把工作表存在 `Workbook`（或旧名 `Book`）流里，是一串记录：
 *   · 0x0809 BOF      工作簿/工作表开始
 *   · 0x0085 BOUNDSHEET 工作表名与流内偏移
 *   · 0x00FD LABELSST  指向 SST 的字符串单元格
 *   · 0x0204 LABEL     内联字符串（老文件）
 *   · 0x0203 NUMBER / 0x027E RK / 0x00BD MULRK 数值
 *   · 0x0006 FORMULA   公式（取缓存结果或字符串）
 *   · 0x00FC SST       共享字符串表
 *
 * 只抽文本：数值转成字符串保留（用户常需要看数字），公式取缓存值。
 * 边界：记录长度越界即停；SST 条目数与总长度有上限。
 */

const REC = {
  bof: 0x0809,
  boundsheet: 0x0085,
  sst: 0x00fc,
  continue: 0x003c,
  labelsst: 0x00fd,
  label: 0x0204,
  number: 0x0203,
  rk: 0x027e,
  mulrk: 0x00bd,
  formula: 0x0006,
  eof: 0x000a,
  dimension: 0x0200,
} as const;

/** 工作表元信息（名称 + 流内偏移）。 */
interface SheetInfo {
  name: string;
  offset: number;
}

export interface XlsSheet {
  name: string;
  rows: string[][];
}

export interface XlsText {
  sheets: XlsSheet[];
  warnings: string[];
}

/** 读一条 BIFF 记录：[类型, 数据, 下一条偏移]。 */
function readRecord(stream: Buffer, offset: number): [number, Buffer, number] | null {
  if (offset + 4 > stream.length) return null;
  const type = stream.readUInt16LE(offset);
  const length = stream.readUInt16LE(offset + 2);
  const start = offset + 4;
  if (start + length > stream.length) return null;
  return [type, stream.subarray(start, start + length), start + length];
}

/**
 * 解析 SST（共享字符串表）。
 *
 * 难点在 CONTINUE 记录：一个长字符串可能被拆到后续 CONTINUE 里，且**拆点处的
 * 字符标志位会重新出现**。这里做「拼接所有 SST+CONTINUE 数据后连续解析」，
 * 并对跨记录边界的字符串按规范补读标志位。
 */
function parseSst(chunks: Buffer[]): string[] {
  if (chunks.length === 0) return [];
  const data = Buffer.concat(chunks);
  if (data.length < 8) return [];
  const unique = data.readUInt32LE(4);
  const strings: string[] = [];
  let offset = 8;
  const limit = Math.min(unique, 1_048_576);
  while (strings.length < limit && offset + 3 <= data.length) {
    const cch = data.readUInt16LE(offset);
    const flags = data[offset + 2]!;
    offset += 3;
    const highByte = (flags & 0x01) !== 0;
    /**
     * 标志位顺序按 MS-XLS 的 XLUnicodeRichExtendedString：
     *   bit2 = fExtSt（带扩展数据）→ 先读 cbExtRst(4)
     *   bit3 = fRichSt（带格式串）→ 读 cRun(2)
     * 两个字段的**读取顺序是 cRun 在前、cbExtRst 在后**，与位序相反；
     * 搞反会让后面所有字符串整体错位（表现为读出乱码或空）。
     */
    const extFlag = (flags & 0x04) !== 0;
    const richFlag = (flags & 0x08) !== 0;
    let richRuns = 0;
    let extSize = 0;
    if (richFlag) {
      if (offset + 2 > data.length) break;
      richRuns = data.readUInt16LE(offset);
      offset += 2;
    }
    if (extFlag) {
      if (offset + 4 > data.length) break;
      extSize = data.readUInt32LE(offset);
      offset += 4;
    }
    const byteLength = highByte ? cch * 2 : cch;
    if (offset + byteLength > data.length) {
      // 跨 CONTINUE 的字符串：按剩余长度尽力读（不抛错，宁可少几个字）
      const rest = data.subarray(offset);
      strings.push(highByte ? rest.toString("utf16le") : rest.toString("latin1"));
      break;
    }
    const raw = data.subarray(offset, offset + byteLength);
    strings.push(highByte ? raw.toString("utf16le") : decodeLegacy(raw));
    offset += byteLength + richRuns * 4 + extSize;
  }
  return strings;
}

function decodeLegacy(raw: Buffer): string {
  try {
    return new TextDecoder("gbk").decode(raw);
  } catch {
    return raw.toString("latin1");
  }
}

/** RK 数值解码（BIFF8 的压缩数值格式）。 */
function decodeRk(value: number): number {
  const isInt = (value & 0x02) !== 0;
  const div100 = (value & 0x01) !== 0;
  let result: number;
  if (isInt) {
    // 有符号 30 位整数
    result = value >> 2;
  } else {
    // 高 30 位是 IEEE754 双精度的**高 32 位**
    const buffer = Buffer.alloc(8);
    buffer.writeUInt32LE((value & 0xfffffffc) >>> 0, 4);
    result = buffer.readDoubleLE(0);
  }
  return div100 ? result / 100 : result;
}

/**
 * 抽取 `.xls` 的每张工作表文本（按行聚合，制表符分隔单元格）。
 *
 * 用 `\t` 而不是逐格换行：与 xlsx 分支的输出形态保持一致，调用方无需分支。
 */
export function extractXlsText(stream: Buffer): XlsText {
  const warnings: string[] = [];
  const sheets: SheetInfo[] = [];
  let sst: string[] = [];

  // 第一遍：工作表清单 + SST（都在 BOUNDSHEET/EOF 之前的全局区）
  let offset = 0;
  while (offset < stream.length) {
    const record = readRecord(stream, offset);
    if (!record) {
      warnings.push(`记录在偏移 ${offset} 处截断，后续内容已跳过`);
      break;
    }
    const [type, data, next] = record;
    if (type === REC.boundsheet && data.length >= 8) {
      const sheetOffset = data.readUInt32LE(0);
      // 名称：1 字节长度 + 1 字节标志 + 名称（压缩则单字节）
      const cch = data[6]!;
      const flags = data[7]!;
      const nameRaw = data.subarray(8, 8 + ((flags & 0x01) !== 0 ? cch * 2 : cch));
      const name = (flags & 0x01) !== 0 ? nameRaw.toString("utf16le") : decodeLegacy(nameRaw);
      sheets.push({ name: name || `工作表${sheets.length + 1}`, offset: sheetOffset });
    } else if (type === REC.sst) {
      const chunks: Buffer[] = [data];
      // 紧接着的 CONTINUE 都属于 SST
      let cursor = next;
      for (;;) {
        const cont = readRecord(stream, cursor);
        if (!cont || cont[0] !== REC.continue) break;
        chunks.push(cont[1]);
        cursor = cont[2];
      }
      sst = parseSst(chunks);
    } else if (type === REC.eof) {
      // 全局区结束（第一个 EOF）：工作表清单与 SST 已读完
      break;
    }
    offset = next;
  }
  if (sheets.length === 0) warnings.push("没有找到工作表清单（BOUNDSHEET）");

  const result: XlsSheet[] = [];
  /**
   * 当前工作表的行缓冲。
   *
   * 为什么放在 extractXlsText 作用域而不是 for 块里：`place()` 是函数声明，
   * 它需要写这块缓冲；声明在块内会让 place 看不到 rows（TS 报 Cannot find name）。
   * 每张工作表开始时用 resetRows() 清空。
   */
  let rows: string[][] = [];
  const resetRows = (): void => {
    rows = [];
  };
  for (const sheet of sheets) {
    /** 当前工作表的行缓冲。作用域提到循环外：place() 是函数声明，需要在同一作用域看到它。 */
    resetRows();
    let cursor = sheet.offset;
    // 单表最多扫 200 万次记录：损坏文件不至于把整轮卡死
    for (let guard = 0; guard < 2_000_000; guard += 1) {
      const record = readRecord(stream, cursor);
      if (!record) break;
      const [type, data, next] = record;
      cursor = next;
      if (type === REC.eof) break;
      if (type === REC.dimension && data.length >= 12) {
        // DIMENSION 只是声明表格范围，不需要重置状态（每个单元格记录自带行列）
      } else if (type === REC.labelsst && data.length >= 10) {
        const row = data.readUInt16LE(0);
        const column = data.readUInt16LE(2);
        const index = data.readUInt32LE(6);
        place(row, column, sst[index] ?? "");
      } else if (type === REC.label && data.length >= 8) {
        const row = data.readUInt16LE(0);
        const column = data.readUInt16LE(2);
        const cch = data.readUInt16LE(6);
        const flags = data[8] ?? 0;
        const start = 9;
        const raw = data.subarray(start, start + ((flags & 0x01) !== 0 ? cch * 2 : cch));
        place(row, column, (flags & 0x01) !== 0 ? raw.toString("utf16le") : decodeLegacy(raw));
      } else if (type === REC.number && data.length >= 14) {
        const row = data.readUInt16LE(0);
        const column = data.readUInt16LE(2);
        place(row, column, formatNumber(data.readDoubleLE(6)));
      } else if (type === REC.rk && data.length >= 10) {
        const row = data.readUInt16LE(0);
        const column = data.readUInt16LE(2);
        place(row, column, formatNumber(decodeRk(data.readInt32LE(6))));
      } else if (type === REC.mulrk && data.length >= 6) {
        const row = data.readUInt16LE(0);
        const first = data.readUInt16LE(2);
        const count = Math.floor((data.length - 6) / 6);
        for (let i = 0; i < count; i += 1) {
          place(row, first + i, formatNumber(decodeRk(data.readInt32LE(4 + i * 6 + 2))));
        }
      } else if (type === REC.formula && data.length >= 20) {
        const row = data.readUInt16LE(0);
        const column = data.readUInt16LE(2);
        /**
         * 缓存结果在偏移 6..14。
         *
         * 字符串/布尔/错误结果是 SpecialCachedValue（不是合法浮点），
         * 直接按 double 解会得到 NaN 或天文数字。这里只接受**有限数**，
         * 其它情况统一标 `[公式]`（诚实：公式在、值没缓存成数）。
         * 不猜 SpecialCachedValue 的字段布局 —— 猜错会把「求和=42」读成「求和=1.9e-314」。
         */
        const cached = data.readDoubleLE(6);
        place(row, column, Number.isFinite(cached) ? formatNumber(cached) : "[公式]");
      }
    }
    const text = rows
      .filter((cells) => cells.some((cell) => cell !== ""))
      .map((cells) => cells.map((cell) => cell.replace(/[\t\r\n]+/g, " ")).join("\t"));
    result.push({ name: sheet.name, rows: text.map((line) => line.split("\t")) });
  }
  return { sheets: result, warnings };

  function place(r: number, c: number, value: string): void {
    if (!value) return;
    if (r < 0 || c < 0) return;
    // 单表 10 万行上限：与 CSV 的上限一致，防失控表格吃内存
    if (r > 100_000) return;
    while (rows.length <= r) rows.push([]);
    const target = rows[r]!;
    while (target.length <= c) target.push("");
    target[c] = value;
  }
}

/** 数值转字符串：去掉浮点噪声（1.2000000000000002 → 1.2）。 */
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  if (Number.isInteger(value)) return String(value);
  return String(Number(value.toPrecision(12)));
}
