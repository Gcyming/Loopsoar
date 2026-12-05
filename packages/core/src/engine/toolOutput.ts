/**
 * 工具输出治理：首尾保留式截断 + 溢出可落盘。
 *
 * 为什么不能只用 `slice(0, N)`：
 *   工具输出里「结论」常在尾部（构建失败的最后一行、测试汇总、命令退出前的报错），
 *   只留开头会把真正要看的那几行切掉，模型于是**看不到失败原因却以为自己看全了**。
 *   首尾各留一段 + 中间明确标注省略了多少字符，是唯一既省 token 又不误导的做法。
 *
 * 为什么溢出要能落盘：
 *   截断说明必须可追溯（「完整内容在哪」）。内核不做 IO，所以这里只产出
 *   「该不该落盘 + 落盘后要替换成的提示」，真正写文件由宿主注入的回调完成。
 *   宿主没注入时退化为「完整内容见会话中的工具卡片」——仍然不假装完整。
 */

export interface ClipOptions {
  /** 回灌上限（字符）。<=0 表示不截断。 */
  maxChars: number;
  /** 头部保留比例（0~1，默认 0.6）；其余给尾部。 */
  headRatio?: number;
  /** 溢出文件的路径（宿主已落盘时传入）；未落盘时为 undefined。 */
  spillPath?: string;
}

export interface ClipResult {
  text: string;
  /** 是否发生了截断。 */
  clipped: boolean;
  /** 被省略的字符数（0 = 未截断）。 */
  omittedChars: number;
}

/**
 * 截断工具输出（首 60% + 尾 40%）。
 *
 * 边界处理：
 *   · 不跨越代理对（emoji/生僻字不会被劈成半个）；
 *   · 省略标注里给出**确切**省略字符数与去向，模型能判断「要不要去读原始内容」；
 *   · 未超限时原样返回（不做任何改写，避免破坏 JSON 等结构化输出的可解析性）。
 */
export function clipToolOutput(text: string, opts: ClipOptions): ClipResult {
  const value = typeof text === "string" ? text : "";
  const maxChars = Math.floor(opts.maxChars);
  if (!Number.isFinite(maxChars) || maxChars <= 0 || value.length <= maxChars) {
    return { text: value, clipped: false, omittedChars: 0 };
  }
  const ratio = Math.min(0.9, Math.max(0.1, opts.headRatio ?? 0.6));
  const markerReserve = 160; // 省略标注本身占的预算（中英混排取上界）
  const budget = Math.max(2, maxChars - markerReserve);
  let headChars = Math.floor(budget * ratio);
  let tailChars = budget - headChars;
  // 不劈开代理对：高位代理结尾时回退一位。
  const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
  if (headChars > 0 && isHighSurrogate(value.charCodeAt(headChars - 1))) headChars -= 1;
  const tailStart = value.length - tailChars;
  if (tailStart > 0 && tailStart < value.length && isHighSurrogate(value.charCodeAt(tailStart - 1))) tailChars -= 1;

  const head = value.slice(0, headChars);
  const tail = tailChars > 0 ? value.slice(value.length - tailChars) : "";
  const omittedChars = value.length - head.length - tail.length;
  const where = opts.spillPath
    ? `完整内容已落盘：${opts.spillPath}`
    : "完整内容见会话中的工具卡片（未落盘）";
  const marker = `\n…（此处省略 ${omittedChars} 字符 / 共 ${value.length} 字符；${where}）…\n`;
  return { text: `${head}${marker}${tail}`, clipped: true, omittedChars };
}

/** 为宿主实现准备的默认上限（与 tool_loop 的历史值一致：20k 字符）。 */
export const DEFAULT_TOOL_OUTPUT_MAX_CHARS = 20_000;
