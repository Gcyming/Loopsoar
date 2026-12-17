/**
 * 旧版 PowerPoint（`.ppt`，PowerPoint 97-2003 二进制）的文本提取。
 *
 * 为什么值得实现：`.ppt` 的文本存在 `PowerPoint Document` 流里的**记录树**中，
 * 记录类型是公开的（MS-PPT）。用户手上大量课件/讲义就是这种格式，
 * 「请另存为 pptx」等于让人先装 Office 再手动转一遍。
 *
 * 关键记录（只挑与文本相关的）：
 *   · 0x03E8 Slide        幻灯片容器（按出现顺序编号，用于「第 N 页」）
 *   · 0x03EE Notes        备注容器
 *   · 0x0FA0 TextCharsAtom  UTF-16LE 文本
 *   · 0x0FA8 TextBytesAtom  ANSI/GBK 文本（老中文课件常见）
 *   · 0x0FBA CString       单行字符串（部分标题/占位符）
 *   · 0x1772 / 0x0B5A     正文样式与段落（不解析，仅跳过）
 *
 * 边界：记录头是 8 字节（ver:2 + inst:2 + type:2 + len:4），长度越界即停，
 * 不做「尽力猜测」——解析失败要给可读结论而不是编造文本。
 */

/** 记录头长度。 */
const RECORD_HEADER = 8;

const REC = {
  slide: 0x03e8,
  notes: 0x03ee,
  textChars: 0x0fa0,
  textBytes: 0x0fa8,
  cString: 0x0fba,
  document: 0x03e5,
  /**
   * 母版/版式/讲义等**模板**容器。
   *
   * 为什么必须显式跳过：真实课件的母版里带着一整套占位符文本
   * （"单击此处编辑母版文本样式"、"第二级"…"第五级"、公司抬头、模板名），
   * 每个版式各一份。不跳过的话，一份 200 页的课件会先被几十份模板文本淹没，
   * 用户拿到的「正文」全是模板噪声 —— 实测第三章输出 684 行里有 600 行是模板。
   */
  mainMaster: 0x03f8,
  notesMaster: 0x03f0,
  handout: 0x0404,
  /** 大纲视图的文本索引：与 Slide 内的文本重复，跳过避免每句出现两次。 */
  slideListWithText: 0x0ff0,
  /** 文本头的字体/字符属性（用于识别 Symbol 字体）。 */
  textHeaderAtom: 0x0f9f,
  styleTextPropAtom: 0x0fa1,
} as const;

/**
 * 母版占位符与内嵌工程名：这些不是课件内容。
 *
 * 单独列出来而不是只靠「跳过母版容器」：个别文件的版式不在母版容器下，
 * 直接出现在文档流里；这层过滤是兜底，不会误删真实正文（这些串是固定的模板文案）。
 */
const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /编辑母版(?:文本|标题)样式/, // "单击此处编辑母版文本样式"
  /^第[一二三四五六七八九十]级$/, // 母版正文的层级提示
  /^___PPT\d+$/i, // 内嵌 VBA 工程/字体名
  /^\d*_\S*设计模板$/, // "1_默认设计模板"
  /^默认设计模板$/,
  /**
   * 内嵌 OLE 对象的名字：公式编辑器 / 图表 / 画图。
   *
   * 真实课件里公式是 `Microsoft Equation 3.0` 对象，每个对象都会在文本层留下
   * 名字与 progID（`Equation.3`）。一份 200 页的课件能留下上百条，
   * 与真实正文混在一起会完全淹没内容。
   */
  /^Microsoft\s+(?:Equation|Graph|Excel|Word|PowerPoint|Visio|Draw)/i,
  /**
   * 内嵌对象的 progID 与产品名。真实文件里出现的形态（实测算出）：
   * `Equation.3`、`Equation.DSMT4`（MathType）、`MathType 6.0 Equation`、
   * `Visio.Drawing.11`、`COMMONDATA`（元数据流名）。
   * 它们都是"对象叫什么"，不是课件里的话。
   */
  /^Equation\.(?:DSMT\d*|\d+(?:\.\d+)?)$/i,
  /^MathType\b/i,
  /^Visio\.Drawing(?:\.\d+)?$/i,
  /^MSDraw/i,
  /^Paint\.Picture$/i,
  /^COMMONDATA$/i,
  /** 母版项目符号占位（单独一个 `*`）。 */
  /^\*$/,
  /^__WPP\d+$/i, // 内嵌 VBA 工程名
  /**
   * 内嵌元数据的 base64 串（形如 `eyJoZGlkIjoi…`）。
   *
   * 这是 PowerPoint 存的「文档 ID / 指纹」之类元数据，JSON 的 base64。
   * 判据取「长且只由 base64 字符组成」：真实正文里不会出现 60 字符以上的纯 base64 片段。
   */
  /^[A-Za-z0-9+/]{40,}={0,2}$/,
];

export interface PptSlide {
  /** 幻灯片序号（从 1 开始，按文件中 Slide 容器出现顺序）。 */
  index: number;
  /** 是否来自备注页。 */
  notes: boolean;
  lines: string[];
}

export interface PptText {
  slides: PptSlide[];
  /** 解析过程中遇到的问题（越界、非法记录等）；空数组表示干净解析。 */
  warnings: string[];
}

/** 一条记录：类型 + 数据区间。 */
interface RecordNode {
  type: number;
  start: number;
  end: number;
  /** recVer（verInst 低 4 位）：0xF 表示该记录是**容器**，其余是原子。 */
  version: number;
}

/**
 * 读取一条记录的头；越界返回 null（调用方据此停止，而不是瞎猜长度）。
 */
function readRecord(buffer: Buffer, offset: number, limit: number): RecordNode | null {
  if (offset + RECORD_HEADER > Math.min(limit, buffer.length)) return null;
  const verInst = buffer.readUInt16LE(offset);
  /**
   * 记录类型是**完整 16 位**，不能掩码。
   *
   * 早期版本按「recVer 占低 4 位」的思路写成 `& 0x03ff`，于是
   * 0x0FA0（TextCharsAtom）被读成 0x03A0、0x0FA8 变成 0x03A8 ——
   * Slide 容器（0x03E8 < 0x0400）不受影响，文字记录却全部对不上，
   * 表现是「页码都在、一个字都没有」。
   */
  const type = buffer.readUInt16LE(offset + 2);
  const length = buffer.readUInt32LE(offset + 4);
  // inst 在高 6 位；个别文档会写入非法长度，按「不超过文件剩余」截断
  const dataStart = offset + RECORD_HEADER;
  if (length < 0 || dataStart > buffer.length) return null;
  // 上限同时受容器边界约束：越界的子记录不能把读取带进兄弟容器的数据里
  const end = Math.min(dataStart + length, buffer.length, limit);
  return { type, start: dataStart, end, version: verInst & 0x000f };
}

/**
 * 从 `PowerPoint Document` 流里抽取每页文本。
 *
 * 递归下降：容器记录（Slide / Notes）携带若干子记录，文本记录是叶子。
 * 不做严格树校验 —— 真实文件的记录长度偶有偏差，宁可多读一层也不要整份放弃，
 * 但每层都有深度上限，避免损坏文件把栈打爆。
 */
export function extractPptText(stream: Buffer): PptText {
  const slides: PptSlide[] = [];
  const warnings: string[] = [];
  let slideIndex = 0;
  /** 已处理记录数：真实课件十万级记录很常见，但损坏文件可能读出天文数字，必须有闸。 */
  let processed = 0;
  const MAX_PROCESSED = 500_000;

  const walk = (start: number, end: number, state: { slide: number; notes: boolean }, depth: number): void => {
    if (depth > 64) {
      warnings.push("记录嵌套超过 64 层，后续内容已跳过");
      return;
    }
    let offset = start;
    while (offset + RECORD_HEADER <= end) {
      if (processed >= MAX_PROCESSED) {
        warnings.push(`记录数超过上限 ${MAX_PROCESSED}，后续已跳过`);
        return;
      }
      processed += 1;
      const record = readRecord(stream, offset, end);
      if (!record || record.end <= offset) break;
      const inner = { slide: state.slide, notes: state.notes };

      if (record.type === REC.document) {
        walk(record.start, record.end, inner, depth + 1);
      } else if (
        record.type === REC.mainMaster ||
        record.type === REC.notesMaster ||
        record.type === REC.handout ||
        record.type === REC.slideListWithText
      ) {
        // 模板与大纲索引：前者是占位符噪声，后者与 Slide 正文重复
      } else if (record.type === REC.slide) {
        slideIndex += 1;
        slides.push({ index: slideIndex, notes: false, lines: [] });
        inner.slide = slideIndex;
        inner.notes = false;
        walk(record.start, record.end, inner, depth + 1);
      } else if (record.type === REC.notes) {
        /**
         * Notes 容器归到「它前面的那张幻灯片」。
         *
         * 但真实文件里有两种情况要区分：
         *   · 正常备注页：跟在一张 Slide 之后 → 标成「第 N 页（备注）」；
         *   · **封面在 Notes 里**：PPT 会把第一张幻灯片的正文镜像进 Notes 容器
         *     （实测第二章/第三章都是这样），此时 slideIndex 还是 0。
         *     这种情况按正文处理，否则用户看到的封面会被标成"备注"。
         */
        const hasSlide = slideIndex > 0;
        const target = hasSlide ? slideIndex : 1;
        if (!hasSlide) slideIndex = 1;
        slides.push({ index: target, notes: hasSlide, lines: [] });
        inner.slide = target;
        inner.notes = hasSlide;
        walk(record.start, record.end, inner, depth + 1);
      } else if (record.type === REC.textChars) {
        const text = stream.subarray(record.start, record.end).toString("utf16le");
        pushLines(text, inner);
      } else if (record.type === REC.textBytes) {
        // ANSI 文本：中文课件多为 GBK；UTF-8 解出替换字符时再按 GBK 试一次
        const raw = stream.subarray(record.start, record.end);
        const utf8 = raw.toString("utf8");
        const text = utf8.includes("\uFFFD") ? decodeGbk(raw) : utf8;
        pushLines(text, inner);
      } else if (record.type === REC.cString) {
        // CString 是 UTF-16LE，但可能不带结尾 \0
        const text = stream
          .subarray(record.start, record.end)
          .toString("utf16le")
          .replace(/\u0000+$/g, "");
        pushLines(text, inner);
      } else if (record.type === REC.textHeaderAtom || record.type === REC.styleTextPropAtom) {
        // 样式/字体属性：只影响排版，不产出文字
      } else if (record.version === 0x0f && record.end - record.start >= RECORD_HEADER) {
        /**
         * 只有**容器**才递归：recVer（verInst 低 4 位）= 0xF 是 MS-PPT 的硬约定。
         *
         * 早期版本对「所有未知记录」都递归，于是把图片/绘图等二进制原子当成记录流去解析，
         * 随机字节被读成巨大长度，递归爆炸到挂死（实测 5 分钟不返回）。
         * SlideListWithText（大纲文本索引）也是容器，会走到这里，因此不必单列。
         */
        walk(record.start, record.end, inner, depth + 1);
      }

      offset = record.end;
    }
  };

  const pushLines = (text: string, state: { slide: number; notes: boolean }): void => {
    // PPT 的文本用 \r 分段，行内可能残留 \u000b（软换行）与 \u0000
    const cleaned = text
      .replace(/\u000b/g, "\n")
      .replace(/\u0000/g, "")
      .split(/[\r\n]/)
      .map((line) => line.trim())
      // 模板占位符与内嵌工程名不是课件内容：真实文件里它们能占掉 80% 的输出
      .filter((line) => line.length > 0 && !PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(line)));
    if (cleaned.length === 0) return;
    const target =
      slides.find((slide) => slide.index === state.slide && slide.notes === state.notes) ??
      (state.slide === 0 ? ensureFrontMatter() : slides[slides.length - 1]);
    if (!target) return;
    target.lines.push(...cleaned);
  };

  /** 第一个 Slide 之前出现的文本（标题/母版）：单列成「前言」块，不冒充某一页。 */
  const ensureFrontMatter = (): PptSlide => {
    const existing = slides.find((slide) => slide.index === 0 && !slide.notes);
    if (existing) return existing;
    const created: PptSlide = { index: 0, notes: false, lines: [] };
    slides.unshift(created);
    return created;
  };

  walk(0, stream.length, { slide: 0, notes: false }, 0);

  // 空页（只有图形没有文字）不输出，但保留序号信息在标题里由调用方决定
  return { slides: slides.filter((slide) => slide.lines.length > 0 || slide.index > 0), warnings };
}

/** GBK 解码：Node 没有内置 GBK，用 TextDecoder（ICU 自带 gbk）。 */
function decodeGbk(raw: Buffer): string {
  try {
    return new TextDecoder("gbk").decode(raw);
  } catch {
    return raw.toString("latin1");
  }
}
