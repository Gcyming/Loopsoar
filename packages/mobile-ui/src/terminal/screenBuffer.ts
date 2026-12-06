/**
 * 轻量终端屏幕缓冲（纯逻辑，零 DOM 依赖，可直接单测）。
 *
 * 为什么不用 xterm.js：它是移动端包里最重的外部依赖（约 290KB + 一份外部 CSS），
 * 而 Loopsoar 终端要显示的东西很朴素——我们自己写的内建 shell 只产出文本、退格、
 * 清行、少量光标移动和 16 色 SGR。为这点需求背一整套 VT 仿真器不划算，
 * 而且它的 DOM/CSS 结构在 Android WebView 上还有一堆兼容性坑。
 *
 * 保留「够用且正确」的语义：
 *   · 打印字符、CR、LF、BS、TAB；
 *   · SGR（0-37/90-97 前景、40-47/100-107 背景、1/2/3/4/7/22/23/24/27/39/49）；
 *   · CSI：K（清到行尾）、J（清屏）、H（归位）、nA/B/C/D（上下左右）、nG（列定位）；
 *   · 其它 CSI / OSC 一律安全跳过（绝不把 ESC 泄进 DOM）。
 * 明确不做：滚动区域、备用屏幕、真彩色、精确的双宽列宽（按 2 列近似）。
 *
 * 结构：整屏 = 一维逻辑行数组（含回滚），光标是 (row, col) 的绝对坐标。
 * 软换行插入 continuation 行；CR 回到「本逻辑行的首行」——提示符重绘依赖这一点。
 */

/** ANSI 16 色索引；null 表示默认色。 */
export type AnsiColor = number | null;

export interface CellStyle {
  fg: AnsiColor;
  bg: AnsiColor;
  bold: boolean;
  dim: boolean;
  italic: boolean;
  underline: boolean;
  inverse: boolean;
}

export const EMPTY_STYLE: CellStyle = Object.freeze({
  fg: null,
  bg: null,
  bold: false,
  dim: false,
  italic: false,
  underline: false,
  inverse: false,
});

interface Cell {
  ch: string;
  style: CellStyle;
}

export interface StyledRun {
  text: string;
  style: CellStyle;
}

export interface RenderLine {
  runs: StyledRun[];
  /** 软换行续行：渲染时不额外留缩进，也不会重新开启一行逻辑。 */
  continuation: boolean;
}

export const MAX_BUFFER_LINES = 4000;

/** 解析器状态：ground 正常打印；esc 已见 ESC；csi 累积参数；osc 吞到 BEL/ST。 */
type ParserState = "ground" | "esc" | "csi" | "osc" | "oscEsc";

const BEL = String.fromCharCode(7);
const ESC = String.fromCharCode(27);
const BACKSLASH = String.fromCharCode(92);

function sameStyle(a: CellStyle, b: CellStyle): boolean {
  return (
    a.fg === b.fg &&
    a.bg === b.bg &&
    a.bold === b.bold &&
    a.dim === b.dim &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.inverse === b.inverse
  );
}

/** 东亚洲宽字符近似：这些区段的字符占两列。 */
export function charWidth(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code === 0) return 0;
  if (code < 0x20) return 0;
  if (code < 0x7f) return 1;
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

function emptyCell(): Cell {
  return { ch: " ", style: EMPTY_STYLE };
}

function clampCols(value: number): number {
  if (!Number.isFinite(value)) return 80;
  return Math.min(400, Math.max(20, Math.floor(value)));
}

function clampRows(value: number): number {
  if (!Number.isFinite(value)) return 24;
  return Math.min(200, Math.max(4, Math.floor(value)));
}

export class ScreenBuffer {
  private lines: Cell[][] = [[]];
  private continuation: boolean[] = [false];
  private cursorRow = 0;
  private cursorCol = 0;
  /** 当前逻辑行的首行行号（软换行时不变，CR 用它回行首）。 */
  private logicalStart = 0;
  private style: CellStyle = { ...EMPTY_STYLE };
  private cols: number;
  private rows: number;
  private state: ParserState = "ground";
  private csi = "";

  constructor(opts: { cols?: number; rows?: number } = {}) {
    this.cols = clampCols(opts.cols ?? 80);
    this.rows = clampRows(opts.rows ?? 24);
  }

  get size(): { cols: number; rows: number } {
    return { cols: this.cols, rows: this.rows };
  }

  get lineCount(): number {
    return this.lines.length;
  }

  /** 光标在缓冲里的绝对位置（渲染高亮块用）。 */
  get cursor(): { row: number; col: number } {
    return { row: this.cursorRow, col: this.cursorCol };
  }

  reset(): void {
    this.lines = [[]];
    this.continuation = [false];
    this.cursorRow = 0;
    this.cursorCol = 0;
    this.logicalStart = 0;
    this.style = { ...EMPTY_STYLE };
    this.state = "ground";
    this.csi = "";
  }

  resize(cols: number, rows: number): void {
    this.cols = clampCols(cols);
    this.rows = clampRows(rows);
  }

  /**
   * 追加服务端输出。任意长度都安全：解析状态跨调用保留，
   * 一条转义序列被切成两片（网络分片）也不会解析错。
   */
  write(text: string): void {
    if (!text) return;
    for (const ch of text) {
      switch (this.state) {
        case "csi":
          this.consumeCsi(ch);
          continue;
        case "esc":
          this.consumeEsc(ch);
          continue;
        case "osc":
          if (ch === BEL) this.state = "ground";
          else if (ch === ESC) this.state = "oscEsc";
          continue;
        case "oscEsc":
          this.state = ch === BACKSLASH ? "ground" : "osc";
          continue;
        default:
          break;
      }
      switch (ch) {
        case ESC:
          this.state = "esc";
          break;
        case "\r":
          this.carriageReturn();
          break;
        case "\n":
          this.newline();
          break;
        case "\b":
          this.cursorCol = Math.max(0, this.cursorCol - 1);
          break;
        case "\t":
          this.cursorCol = Math.min(this.cols - 1, (Math.floor(this.cursorCol / 8) + 1) * 8);
          break;
        case BEL:
          break;
        default: {
          const code = ch.codePointAt(0) ?? 0;
          if (code < 0x20) break;
          this.putChar(ch);
        }
      }
    }
    this.trim();
  }

  private consumeEsc(ch: string): void {
    if (ch === "[") {
      this.state = "csi";
      this.csi = "";
      return;
    }
    if (ch === "]") {
      this.state = "osc";
      return;
    }
    // ESC ( ) # 之类的单字符转义：直接回到 ground
    this.state = "ground";
  }

  private consumeCsi(ch: string): void {
    if (ch >= "0" && ch <= "9") {
      this.csi += ch;
      return;
    }
    if (ch === ";" || ch === "?" || ch === ">" || ch === "!" || ch === " ") {
      this.csi += ch;
      return;
    }
    this.state = "ground";
    const body = this.csi;
    this.csi = "";
    this.applyCsi(ch, body);
  }

  private applyCsi(final: string, body: string): void {
    if (final === "m") {
      this.applySgr(body);
      return;
    }
    if (final === "K") {
      const mode = body === "" ? 0 : Number.parseInt(body, 10);
      const line = this.line();
      if (mode === 0) line.length = Math.min(line.length, this.cursorCol);
      else if (mode === 2) line.length = 0;
      return;
    }
    if (final === "J") {
      const mode = body === "" ? 0 : Number.parseInt(body, 10);
      if (mode === 0) {
        this.line().length = Math.min(this.line().length, this.cursorCol);
        this.lines.length = this.cursorRow + 1;
        this.continuation.length = this.cursorRow + 1;
      } else if (mode === 1) {
        for (let row = 0; row < this.cursorRow && row < this.lines.length; row += 1) this.lines[row] = [];
        this.line().length = Math.min(this.line().length, this.cursorCol);
      } else {
        this.reset();
      }
      return;
    }
    if (final === "H" || final === "f") {
      const [rowRaw, colRaw] = body.split(";");
      const row = Number.parseInt(rowRaw === undefined || rowRaw === "" ? "1" : rowRaw, 10);
      const col = Number.parseInt(colRaw === undefined || colRaw === "" ? "1" : colRaw, 10);
      this.cursorRow = Math.min(Math.max(0, (Number.isFinite(row) ? row : 1) - 1), Math.max(0, this.lines.length - 1));
      this.cursorCol = Math.min(Math.max(0, (Number.isFinite(col) ? col : 1) - 1), this.cols - 1);
      this.logicalStart = this.cursorRow;
      return;
    }
    if (final === "A" || final === "B" || final === "C" || final === "D") {
      const amount = body === "" ? 1 : Math.max(1, Number.parseInt(body, 10) || 1);
      if (final === "A") this.cursorRow = Math.max(0, this.cursorRow - amount);
      else if (final === "B") this.cursorRow = Math.min(this.lines.length - 1, this.cursorRow + amount);
      else if (final === "C") this.cursorCol = Math.min(this.cols - 1, this.cursorCol + amount);
      else this.cursorCol = Math.max(0, this.cursorCol - amount);
      return;
    }
    if (final === "G") {
      const col = body === "" ? 1 : Number.parseInt(body, 10);
      this.cursorCol = Math.min(Math.max(0, (Number.isFinite(col) ? col : 1) - 1), this.cols - 1);
      return;
    }
    // 其它（?25l 隐藏光标、r 设滚动区等）：安全跳过
  }

  private applySgr(body: string): void {
    const parts = body === "" ? ["0"] : body.split(";");
    const next: CellStyle = { ...this.style };
    for (const raw of parts) {
      const code = Number.parseInt(raw === "" ? "0" : raw, 10);
      if (!Number.isFinite(code)) continue;
      if (code === 0) {
        next.fg = null;
        next.bg = null;
        next.bold = false;
        next.dim = false;
        next.italic = false;
        next.underline = false;
        next.inverse = false;
      } else if (code === 1) next.bold = true;
      else if (code === 2) next.dim = true;
      else if (code === 3) next.italic = true;
      else if (code === 4) next.underline = true;
      else if (code === 7) next.inverse = true;
      else if (code === 22) {
        next.bold = false;
        next.dim = false;
      } else if (code === 23) next.italic = false;
      else if (code === 24) next.underline = false;
      else if (code === 27) next.inverse = false;
      else if (code === 39) next.fg = null;
      else if (code === 49) next.bg = null;
      else if (code >= 30 && code <= 37) next.fg = code - 30;
      else if (code >= 90 && code <= 97) next.fg = code - 90 + 8;
      else if (code >= 40 && code <= 47) next.bg = code - 40;
      else if (code >= 100 && code <= 107) next.bg = code - 100 + 8;
      else if (code === 38 || code === 48) break; // 真彩色不进模型：吞掉后续参数
    }
    this.style = next;
  }

  private line(): Cell[] {
    this.ensureRow(this.cursorRow);
    return this.lines[this.cursorRow]!;
  }

  private ensureRow(row: number): void {
    while (this.lines.length <= row) {
      this.lines.push([]);
      this.continuation.push(false);
    }
  }

  private putChar(ch: string): void {
    const width = charWidth(ch);
    if (width === 0) return;
    if (this.cursorCol + width > this.cols) this.softWrap();
    const line = this.line();
    while (line.length < this.cursorCol) line.push(emptyCell());
    line[this.cursorCol] = { ch, style: this.style };
    if (width === 2) {
      while (line.length <= this.cursorCol + 1) line.push(emptyCell());
      line[this.cursorCol + 1] = { ch: "", style: this.style };
    }
    this.cursorCol += width;
  }

  private softWrap(): void {
    this.cursorRow += 1;
    this.cursorCol = 0;
    this.ensureRow(this.cursorRow);
    this.continuation[this.cursorRow] = true;
  }

  private carriageReturn(): void {
    this.cursorRow = this.logicalStart;
    this.cursorCol = 0;
  }

  private newline(): void {
    this.cursorRow += 1;
    this.cursorCol = 0;
    this.logicalStart = this.cursorRow;
    this.ensureRow(this.cursorRow);
  }

  /** 超长时从队头丢弃，并把光标/逻辑起点一起平移（否则光标指向已删除的行）。 */
  private trim(): void {
    const overflow = this.lines.length - MAX_BUFFER_LINES;
    if (overflow <= 0) return;
    this.lines.splice(0, overflow);
    this.continuation.splice(0, overflow);
    this.cursorRow = Math.max(0, this.cursorRow - overflow);
    this.logicalStart = Math.max(0, this.logicalStart - overflow);
  }

  /** 取可视窗口：默认贴底；scrollOffset > 0 表示用户往上翻了若干行。 */
  visibleLines(scrollOffset = 0): RenderLine[] {
    const total = this.lines.length;
    const height = this.rows;
    const end = Math.max(height, total - Math.max(0, scrollOffset));
    const start = Math.max(0, end - height);
    const out: RenderLine[] = [];
    for (let row = start; row < end; row += 1) {
      out.push({
        runs: this.runsOf(this.lines[row] ?? []),
        continuation: this.continuation[row] === true,
      });
    }
    return out;
  }

  /** 光标在可视窗口内的相对位置；不在窗口内返回 null（用户上翻时不画光标）。 */
  visibleCursor(scrollOffset = 0): { row: number; col: number } | null {
    const total = this.lines.length;
    const end = Math.max(this.rows, total - Math.max(0, scrollOffset));
    const start = Math.max(0, end - this.rows);
    const relative = this.cursorRow - start;
    if (relative < 0 || relative >= this.rows) return null;
    return { row: relative, col: Math.min(this.cursorCol, this.cols - 1) };
  }

  /** 把一行压成「同色连续段」，渲染时只需按段生成 span。 */
  private runsOf(line: Cell[]): StyledRun[] {
    const runs: StyledRun[] = [];
    let current: StyledRun | null = null;
    for (const cell of line) {
      const ch = cell?.ch ?? " ";
      const style = cell?.style ?? EMPTY_STYLE;
      if (current && sameStyle(current.style, style)) current.text += ch;
      else {
        current = { text: ch, style };
        runs.push(current);
      }
    }
    return runs;
  }

  /** 整屏纯文本（测试/复制用；续行按原样拼接）。 */
  toText(): string {
    return this.lines
      .map((line) => line.map((cell) => cell?.ch ?? " ").join("").replace(/\s+$/, ""))
      .join("\n");
  }
}
