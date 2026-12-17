/**
 * 旧版 Office 二进制格式（OLE 复合文档）读取：`.ppt` / `.doc` / `.xls` 的容器层。
 *
 * 为什么必须自己实现：这几个格式是 97-2003 时代的 OLE Compound File（CFB），
 * 不是 ZIP 也不是纯文本；`office_read` 原来直接报「请另存为」——那等于把
 * 「本机没装 Office」转嫁成用户的工作量。而它们的容器结构是有公开规范的
 * （MS-CFB），用 Node 的 Buffer 足够读出来。
 *
 * 边界（与 officeZip 同样的思路，失败给可读文案而不是抛异常）：
 *   · 只读、不落盘；扇区数与链长有上限，防恶意文件把内存吃光；
 *   · 只支持 v3/v4 的 512/4096 扇区；损坏的 FAT 链按「读到哪算哪」处理并标注。
 */

/** CFB 签名（OLE 复合文档头）。 */
const CFB_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);

/** 扇区占用的目录项类型。 */
const ENTRY_EMPTY = 0;
const ENTRY_STORAGE = 1;
const ENTRY_STREAM = 2;
const ENTRY_ROOT = 5;

/** 链结束标记。 */
const END_OF_CHAIN = 0xfffffffe;
const FREE_SECT = 0xffffffff;

/** 安全上限：避免损坏文件导致无限循环/超大分配。 */
const MAX_SECTORS = 262_144;
const MAX_DIR_ENTRIES = 4096;

export interface CfbEntry {
  /** 条目名（UTF-16LE 解码后的可读名）。 */
  name: string;
  type: number;
  /** 起始扇区号。 */
  start: number;
  /** 数据长度（字节）。 */
  size: number;
}

export interface CfbFile {
  /** 扇区大小（512 或 4096）。 */
  sectorSize: number;
  /** 全部目录项（含目录/存储）。 */
  entries: CfbEntry[];
  /** 读一个流（按需解链，不预先展开全部）。 */
  readStream(entry: CfbEntry): Buffer;
  /** 按名字找流（大小写不敏感；只匹配 STREAM 类型）。 */
  stream(name: string): Buffer | null;
  /** 是否有该名字的流。 */
  has(name: string): boolean;
}

export class CfbError extends Error {
  constructor(
    public readonly code: "not-cfb" | "corrupt" | "too-large",
    message: string,
  ) {
    super(message);
    this.name = "CfbError";
  }
}

export function isCfb(buffer: Buffer): boolean {
  return buffer.length >= CFB_MAGIC.length && buffer.subarray(0, 8).equals(CFB_MAGIC);
}

/**
 * 解析 OLE 复合文档的容器结构（FAT / MiniFAT / 目录树）。
 *
 * 只解析元数据，流的字节在 readStream 时才按需解链——一个 30MB 的 ppt
 * 里通常只有 `PowerPoint Document` 一个流需要读。
 */
export function openCfb(buffer: Buffer): CfbFile {
  if (!isCfb(buffer)) throw new CfbError("not-cfb", "不是 OLE 复合文档（缺少 CFB 签名）");
  /**
   * 头部至少要 512 字节才能把 DIFAT/FAT 的第一段读完。
   *
   * 少了这道检查，只有签名的截断文件会在 `readUInt32LE(0x30)` 处抛 RangeError ——
   * 那是 node 的缓冲区越界错误，对用户没有任何意义（看不出是"文件坏了"还是"格式不支持"）。
   */
  if (buffer.length < 512) {
    throw new CfbError("corrupt", `OLE 文件头被截断（只有 ${buffer.length} 字节，至少需要 512）`);
  }

  const sectorShift = buffer.length >= 0x1e + 2 ? buffer.readUInt16LE(0x1e) : 9;
  const sectorSize = 1 << sectorShift;
  if (sectorSize !== 512 && sectorSize !== 4096) {
    throw new CfbError("corrupt", `不支持的扇区大小（2^${sectorShift}）`);
  }
  const miniSectorSize = 1 << (buffer.readUInt16LE(0x20) || 6);
  const firstDirSector = buffer.readUInt32LE(0x30);
  const miniStreamCutoff = buffer.readUInt32LE(0x38);
  const firstMiniFatSector = buffer.readUInt32LE(0x3c);
  const firstDifatSector = buffer.readUInt32LE(0x44);
  const difatCount = buffer.readUInt32LE(0x48);

  /** 扇区号 → 文件内偏移。头部占 1 个扇区（512 时是 512 字节）。 */
  const sectorOffset = (sector: number): number => (sector + 1) * sectorSize;

  /** 读扇区；越界返回空 buffer（损坏文件不炸，交给上层按「读到哪算哪」处理）。 */
  const readSector = (sector: number): Buffer => {
    const start = sectorOffset(sector);
    if (start < 0 || start >= buffer.length) return Buffer.alloc(0);
    return buffer.subarray(start, Math.min(start + sectorSize, buffer.length));
  };

  // ── DIFAT：头部内嵌 109 项 + 后续 DIFAT 扇区链 ──
  const fatSectorIds: number[] = [];
  const headerDifat = Math.min(109, Math.max(0, Math.floor((buffer.length - 0x4c) / 4)));
  for (let i = 0; i < headerDifat; i += 1) {
    const sector = buffer.readUInt32LE(0x4c + i * 4);
    if (sector !== FREE_SECT && sector !== END_OF_CHAIN) fatSectorIds.push(sector);
  }
  let difatSector = firstDifatSector;
  for (let guard = 0; guard < Math.min(difatCount, MAX_SECTORS) && difatSector !== END_OF_CHAIN && difatSector !== FREE_SECT; guard += 1) {
    const data = readSector(difatSector);
    if (data.length < sectorSize) break;
    const perSector = sectorSize / 4 - 1;
    for (let i = 0; i < perSector; i += 1) {
      const sector = data.readUInt32LE(i * 4);
      if (sector !== FREE_SECT && sector !== END_OF_CHAIN) fatSectorIds.push(sector);
    }
    difatSector = data.readUInt32LE(perSector * 4);
  }
  if (fatSectorIds.length > MAX_SECTORS) throw new CfbError("too-large", "FAT 扇区过多");

  // ── FAT：每个扇区存 sectorSize/4 个「下一扇区」指针 ──
  const fat: number[] = [];
  for (const sector of fatSectorIds) {
    const data = readSector(sector);
    for (let i = 0; i + 4 <= data.length; i += 4) fat.push(data.readUInt32LE(i));
  }

  /** 沿 FAT 链收集扇区号（带环检测）。 */
  const chain = (start: number, limit: number): number[] => {
    const sectors: number[] = [];
    const seen = new Set<number>();
    let current = start;
    while (current !== END_OF_CHAIN && current !== FREE_SECT && sectors.length < limit) {
      if (seen.has(current)) break; // 损坏的环：按已读部分返回
      seen.add(current);
      sectors.push(current);
      const next = fat[current];
      if (next === undefined) break;
      current = next;
    }
    return sectors;
  };

  /** 读一条普通（非 mini）流。 */
  const readChain = (start: number, size: number): Buffer => {
    if (size <= 0) return Buffer.alloc(0);
    const needed = Math.ceil(size / sectorSize);
    const sectors = chain(start, needed);
    const parts = sectors.map((sector) => readSector(sector));
    return Buffer.concat(parts).subarray(0, size);
  };

  // ── 目录树：从 firstDirSector 解链，每 128 字节一个条目 ──
  const dirData = readChain(firstDirSector, Number.MAX_SAFE_INTEGER);
  const entries: CfbEntry[] = [];
  const entryCount = Math.min(Math.floor(dirData.length / 128), MAX_DIR_ENTRIES);
  for (let i = 0; i < entryCount; i += 1) {
    const base = i * 128;
    const nameLength = dirData.readUInt16LE(base + 0x40);
    const type = dirData[base + 0x42]!;
    if (type === ENTRY_EMPTY) continue;
    // 名字长度含结尾的 \0，且上限 64 字节（32 个 UTF-16 码元）
    const chars = Math.max(0, Math.min(64, nameLength) / 2 - 1);
    const name = chars > 0 ? dirData.subarray(base, base + chars * 2).toString("utf16le") : "";
    entries.push({
      name,
      type,
      start: dirData.readUInt32LE(base + 0x74),
      size: dirData.readUInt32LE(base + 0x78),
    });
  }
  if (entries.length === 0) throw new CfbError("corrupt", "目录项为空");

  // ── MiniFAT：小流（< cutoff）走 mini 流，存放在根目录项的流里 ──
  const root = entries.find((entry) => entry.type === ENTRY_ROOT);
  const miniFatData = firstMiniFatSector === END_OF_CHAIN ? Buffer.alloc(0) : readChain(firstMiniFatSector, Number.MAX_SAFE_INTEGER);
  const miniFat: number[] = [];
  for (let i = 0; i + 4 <= miniFatData.length; i += 4) miniFat.push(miniFatData.readUInt32LE(i));
  const miniStream = root ? readChain(root.start, root.size) : Buffer.alloc(0);

  /** 读一条 mini 流（每 miniSectorSize 字节一个扇区，扇区号是 mini 流内的偏移单位）。 */
  const readMiniChain = (start: number, size: number): Buffer => {
    if (size <= 0) return Buffer.alloc(0);
    const parts: Buffer[] = [];
    const seen = new Set<number>();
    let current = start;
    const needed = Math.ceil(size / miniSectorSize);
    while (current !== END_OF_CHAIN && current !== FREE_SECT && parts.length < needed) {
      if (seen.has(current)) break;
      seen.add(current);
      const offset = current * miniSectorSize;
      if (offset >= miniStream.length) break;
      parts.push(miniStream.subarray(offset, Math.min(offset + miniSectorSize, miniStream.length)));
      const next = miniFat[current];
      if (next === undefined) break;
      current = next;
    }
    return Buffer.concat(parts).subarray(0, size);
  };

  const readStream = (entry: CfbEntry): Buffer =>
    entry.size < miniStreamCutoff && entry.type === ENTRY_STREAM ? readMiniChain(entry.start, entry.size) : readChain(entry.start, entry.size);

  const findStream = (entryName: string): CfbEntry | null => {
    const lowered = entryName.toLowerCase();
    return entries.find((entry) => entry.type === ENTRY_STREAM && entry.name.toLowerCase() === lowered) ?? null;
  };

  return {
    sectorSize,
    entries,
    readStream,
    stream(name: string): Buffer | null {
      const entry = findStream(name);
      return entry ? readStream(entry) : null;
    },
    has(name: string): boolean {
      return findStream(name) !== null;
    },
  };
}
