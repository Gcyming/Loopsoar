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

import { estimateTokens } from "../contextCompress.js";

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

/**
 * 上下文压力感知的「本轮工具结果预算规划」。
 *
 * 背景：固定 20k 字符上限在中等窗口下仍然太大——一轮 4~6 个工具结果就可能把上下文
 * 顶到压缩阈值，导致下一轮立刻压缩掉刚读到的内容（白读）。这里按当前已用 token、
 * 窗口大小与目标占比，返回每个结果各自的上限（而不是统一下调），调用方再把
 * 每个原始结果交给 clipToolOutput。
 *
 * 语义：
 *   · 未提供 windowTokens（<=0）→ 永远返回 defaultMaxChars，保持旧行为；
 *   · 本轮原始结果总 token 未超过目标余量 → 也返回 defaultMaxChars；
 *   · 超过时按 token 余量做「水位分配」：小结果完整保留，大结果等比收紧；
 *   · 每条上限夹在 [minChars, defaultMaxChars]；溢出文本仍由调用方负责落盘。
 */
export interface RoundToolResultBudgetInput {
  /** 本批每个工具结果回灌前的完整文本（与调用顺序一一对应）。 */
  rawTexts: readonly string[];
  /** 默认单条上限（默认 DEFAULT_TOOL_OUTPUT_MAX_CHARS = 20k 字符）。 */
  defaultMaxChars?: number;
  /** 上下文窗口 token；省略/<=0 时不做压力收紧。 */
  windowTokens?: number;
  /** 当前已用 token（请求前消息估算 + 本轮 assistant 文本 + 工具定义）。 */
  usedTokens?: number;
  /** 压缩触发比例（默认 0.75）与目标压缩比例（默认 0.55）。 */
  triggerRatio?: number;
  targetRatio?: number;
  /** 收紧后单条仍保留的最小上限（默认 600 字符）。 */
  minChars?: number;
}

export interface RoundToolResultBudgetPlan {
  /** 与 rawTexts 一一对应的单条字符上限。 */
  maxChars: number[];
  /** 是否有结果因上下文压力被收紧到低于默认上限。 */
  tightened: boolean;
  /** 本轮原始结果的总 token 估算。 */
  rawTokens: number;
  /** 可用于本轮工具结果的 token 余量（未提供窗口时为 null）。 */
  availableTokens: number | null;
  /** 平均每条可用 token（诊断用）。 */
  perResultTokens: number | null;
}

export function planRoundToolResultBudget(input: RoundToolResultBudgetInput): RoundToolResultBudgetPlan {
  const defaultMax = Math.max(
    1,
    Math.floor(input.defaultMaxChars ?? DEFAULT_TOOL_OUTPUT_MAX_CHARS),
  );
  const texts = input.rawTexts.map((text) => (typeof text === "string" ? text : ""));
  const rawTokensList = texts.map((text) => (text ? estimateTokens(text) : 0));
  const rawTokens = rawTokensList.reduce((sum, value) => sum + value, 0);
  const defaults: RoundToolResultBudgetPlan = {
    maxChars: texts.map(() => defaultMax),
    tightened: false,
    rawTokens,
    availableTokens: null,
    perResultTokens: null,
  };

  const windowTokens = Number(input.windowTokens ?? 0);
  if (!Number.isFinite(windowTokens) || windowTokens <= 0 || texts.length === 0) return defaults;

  const trigger = Math.min(1, Math.max(0.3, Number(input.triggerRatio ?? 0.75)));
  const target = Math.min(trigger, Math.max(0.2, Number(input.targetRatio ?? 0.55)));
  const targetTokens = Math.floor(windowTokens * target);
  const used = Math.max(0, Math.ceil(Number(input.usedTokens ?? 0)));
  const available = Math.max(0, targetTokens - used);
  const plan: RoundToolResultBudgetPlan = {
    ...defaults,
    availableTokens: available,
    perResultTokens: Math.floor(available / texts.length),
  };
  if (rawTokens <= available) return plan;

  const minChars = Math.max(1, Math.min(defaultMax, Math.floor(input.minChars ?? 600)));
  const allowTokens = new Array<number>(texts.length).fill(0);
  let remaining = available;
  let remainingIndices = texts.map((_, index) => index).filter((index) => rawTokensList[index]! > 0);

  // 水位分配：token 需求小于平均份额的结果整条放行，余量留给更大的结果。
  while (remainingIndices.length > 0) {
    const share = remaining / remainingIndices.length;
    const small = remainingIndices.filter((index) => rawTokensList[index]! <= share);
    if (small.length === 0) {
      for (const index of remainingIndices) allowTokens[index] = share;
      remaining = 0;
      break;
    }
    for (const index of small) {
      allowTokens[index] = rawTokensList[index]!;
      remaining -= rawTokensList[index]!;
    }
    remainingIndices = remainingIndices.filter((index) => rawTokensList[index]! > share);
    if (remaining <= 0) break;
  }

  const maxChars = texts.map((text, index) => {
    if (!text) return defaultMax;
    const tokens = rawTokensList[index]!;
    if (tokens <= 0) return defaultMax;
    const charsPerToken = text.length / tokens;
    const allowance = Math.max(0, allowTokens[index] ?? 0);
    // 水位分配已完整覆盖该结果：不施加额外压力，只保留默认上限。
    if (allowance >= tokens) return defaultMax;
    const targetChars = Math.floor(allowance * charsPerToken);
    return Math.max(minChars, Math.min(defaultMax, targetChars));
  });

  return {
    ...plan,
    maxChars,
    tightened: maxChars.some((limit, index) => limit < defaultMax && texts[index]!.length > limit),
  };
}
