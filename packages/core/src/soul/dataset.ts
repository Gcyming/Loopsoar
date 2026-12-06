/**
 * 数据文件解析（纯函数）——真实世界的数据不会像测试夹具那么干净。
 *
 * ## 为什么单独成模块，而不是留在工具里
 *
 * 这些规则每一条都对应一个**真实故障**，而且都会**静默出错**：
 *   · Excel「另存为 CSV」默认 UTF-8 **带 BOM**：`\uFEFFcity` 与 `city` 是两个列名，
 *     用户按看的表头写 target，解析却说"不在表头里"。
 *   · 中文 Excel 常导出 **GBK**：按 UTF-8 读会得到替换字符，整张表变成"乱码列名"。
 *   · 金额/数量带**千分位**（`1,200`）或货币符号：要么切错列，要么拿字符串比大小永远不相等。
 *   · Excel 导出常有**尾部空行/空列**：空行被当成"一行数据"，结论列判不出真假 → 全被跳过。
 *   · 分号/制表符分隔（欧洲区域设置、从浏览器复制）：按逗号切只有一列。
 *
 * 放到 core 是因为它们都是纯字符串处理，可单测、可复用（网页表格、剪贴板、将来的数据源）。
 */

/** 识别到的分隔符。 */
export type CsvDelimiter = "," | ";" | "\t";

/** 解码结果：为什么单列返回 reason，而不是猜一个编码硬转。 */
export interface DecodeResult {
  text: string;
  /** 实际使用的编码（utf-8 / utf-8-bom / gbk）。 */
  encoding: "utf-8" | "utf-8-bom" | "gbk";
  /** 是否是从 GBK 回退解出来的（调用方应在结果里提示"可能是 GBK"）。 */
  fallback: boolean;
}

/**
 * 解码可能是 GBK 的字节。
 *
 * 判据：按 UTF-8 解出替换字符（U+FFFD）就说明不是 UTF-8。
 * 这时用 `TextDecoder("gbk")` 重解——Node 与 Chromium 都内置这个编码，
 * 不需要引第三方库。两者都失败时保留 UTF-8 结果（至少不是空）。
 */
export function decodeText(bytes: Uint8Array): DecodeResult {
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const body = hasBom ? bytes.subarray(3) : bytes;
  let text = new TextDecoder("utf-8").decode(body);
  if (text.includes("\uFFFD")) {
    try {
      const gbk = new TextDecoder("gbk").decode(body);
      // 只在 GBK 解得更干净时采用（替换字符更少），否则保留原结果。
      if (countReplacement(gbk) < countReplacement(text)) {
        return { text: gbk, encoding: "gbk", fallback: true };
      }
    } catch {
      // 环境不支持 gbk：保留 UTF-8 结果，让用户看到乱码而不是空表。
    }
  }
  return { text, encoding: hasBom ? "utf-8-bom" : "utf-8", fallback: false };
}

function countReplacement(text: string): number {
  let count = 0;
  for (const ch of text) if (ch === "\uFFFD") count += 1;
  return count;
}

/** 去掉 BOM（字符串形态；`decodeText` 之外的入口也要防）。 */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * 猜分隔符：看表头行里谁出现得多。
 *
 * 不用"行内逗号数是否一致"这种复杂判据：只判断表头足矣，
 * 而且错判的代价很小（用户可以在报错信息里看到"现有列"，一眼就知道切错了）。
 */
export function detectDelimiter(headerLine: string): CsvDelimiter {
  const counts: Record<CsvDelimiter, number> = {
    ",": (headerLine.match(/,/g) ?? []).length,
    ";": (headerLine.match(/;/g) ?? []).length,
    "\t": (headerLine.match(/\t/g) ?? []).length,
  };
  const best = (Object.entries(counts) as Array<[CsvDelimiter, number]>).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : ",";
}

/**
 * 数值归一：去掉千分位与货币符号，转成可比较的数字。
 *
 * 为什么必须做：`"1,200" > "999"` 在字符串比较里是 false（"1" < "9"），
 * 而用户看到的明明是 1200 > 999。带千分位的数值列如果不归一，
 * 任何"数值大小"的判断都会静默错。
 *
 * 只处理**能确定**的情况：纯数字 / 带千分位 / 带常见货币符号。
 * 其余原样返回——不把 "12个月" 猜成 12。
 */
export function normalizeNumberCell(raw: string): string {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  // 已经是纯数字（含小数、负号）就不动。
  if (/^-?\d+(\.\d+)?$/.test(text)) return text;
  // 货币符号可能是全角（￥）或带空格：两种都去掉。
  const stripped = text.replace(/^[¥￥$€£]\s*/, "").replace(/\s*元$/, "");
  // 剥掉符号后已经是纯数字，就直接用它——否则下面两条"千分位"分支不匹配时会
  // 退回原文（带着货币符号），下游照样比不了大小。
  // 千分位：1,234,567.89（三位分组），或欧式 1.234.567,89。
  if (/^-?\d+(\.\d+)?$/.test(stripped)) return stripped;
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(stripped)) return stripped.replace(/,/g, "");
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(stripped)) return stripped.replace(/\./g, "").replace(",", ".");
  return text;
}

/**
 * 一行是否"实质为空"（Excel 导出常见一整行逗号）。
 *
 * 判据：所有格子 trim 后都是空。这样的行必须丢掉——否则它会被当成
 * "一行数据"，而它的结论列判不出真假，只能计进 skipped，把统计口径弄脏。
 */
export function isBlankRow(cells: readonly string[]): boolean {
  return cells.every((cell) => String(cell ?? "").trim().length === 0);
}
