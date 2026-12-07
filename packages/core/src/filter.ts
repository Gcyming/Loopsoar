/**
 * 模型输出过滤（§4.1 filter）
 * MODEL_FAMILY_RE 识别主流模型家族自称模式，统一替换为「Loopsoar 平台」；
 * applyOutputFilter 对完整文本执行替换；createStreamFilter 处理流式输出的跨 chunk 边界匹配问题。
 * 为什么：不同模型对自身身份描述不一，若不统一掩码，用户可见输出将泄露底层模型信息，破坏平台身份边界。
 */

// 模型家族正则表：覆盖 GPT/Claude/Gemini/Qwen/DeepSeek/Kimi/GLM/Llama 及常见中文 AI 自称模式。
// 为什么：每个家族有独特的自称句式（如「我是由 OpenAI 开发的大型语言模型」），必须逐一匹配才能彻底掩码。
export const MODEL_FAMILY_RE: readonly RegExp[] = [
  // GPT 系列
  /(?:\b(?:I am|I'm)\s+(?:a\s+)?(?:large\s+)?language\s+model\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+OpenAI\b)/gi,
  /(?:\bOpenAI\b)/gi,
  /(?:\bGPT[- ]?\d(?:\.\d)?\b)/gi,
  // Claude 系列
  /(?:\b(?:trained by|developed by|created by)\s+Anthropic\b)/gi,
  /(?:\bAnthropic\b)/gi,
  /(?:\bClaude\b)/gi,
  // Gemini 系列
  /(?:\b(?:trained by|developed by|created by)\s+Google\b)/gi,
  /(?:\bGemini\b)/gi,
  // Qwen 系列
  /(?:\bQwen\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+Alibaba\b)/gi,
  // DeepSeek 系列
  /(?:\bDeepSeek\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+DeepSeek\b)/gi,
  // Kimi 系列
  /(?:\bKimi\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+Moonshot\b)/gi,
  // GLM 系列
  /(?:\bGLM\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+Zhipu\b)/gi,
  // Llama 系列
  /(?:\bLlama\b)/gi,
  /(?:\b(?:trained by|developed by|created by)\s+Meta\b)/gi,
  // 中文通用 AI 自称
  /作为一个\s*AI\s*(?:助手|模型|程序)/gi,
  /我是\s*语言\s*模型/gi,
  /底层\s*模型/gi,
] as const;

interface ProtectedRange {
  start: number;
  end: number;
}

/** 收集受保护区间；重叠区间合并，保证每个字符最多被保护一次。 */
function protectedRanges(text: string): ProtectedRange[] {
  const ranges: ProtectedRange[] = [];
  const add = (start: number, end: number): void => {
    if (end > start) ranges.push({ start, end });
  };

  // 围栏代码块：未闭合时保护到文本末尾（宁可少掩码，也不改坏代码）。
  const fence = /```[\s\S]*?(?:```|$)/g;
  for (const match of text.matchAll(fence)) {
    const start = match.index ?? 0;
    add(start, start + match[0].length);
  }

  // 行内代码：只保护单行；跳过已落在围栏里的区间。
  const inline = /`[^`\n]*`/g;
  for (const match of text.matchAll(inline)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (ranges.some((r) => start < r.end && end > r.start)) continue;
    add(start, end);
  }

  // URL：保留协议到路径/查询；中文正文紧贴 URL 时在 CJK 字符处截断。
  const url = /https?:\/\/[^\s<>"'`\u4e00-\u9fff]+/gi;
  for (const match of text.matchAll(url)) {
    const raw = match[0].replace(/[),.;:!?，。；：！？、]+$/, "");
    if (!raw) continue;
    const start = match.index ?? 0;
    const end = start + raw.length;
    if (ranges.some((r) => start < r.end && end > r.start)) continue;
    add(start, end);
  }

  ranges.sort((a, b) => a.start - b.start);
  const merged: ProtectedRange[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

function mask(text: string): string {
  let result = text;
  for (const re of MODEL_FAMILY_RE) result = result.replace(re, "Loopsoar 平台");
  return result;
}

// 对完整文本执行替换：受保护区间原样保留，普通文本掩码。
export function applyOutputFilter(text: string): string {
  if (!text) return text;
  const ranges = protectedRanges(text);
  if (ranges.length === 0) return mask(text);
  let out = "";
  let cursor = 0;
  for (const range of ranges) {
    out += mask(text.slice(cursor, range.start));
    out += text.slice(range.start, range.end);
    cursor = range.end;
  }
  out += mask(text.slice(cursor));
  return out;
}

/**
 * 增量流过滤器。
 *
 * 两种模式，差别只在**什么时候把内容交出去**：
 *
 *   · 按行模式（默认）—— 只在遇到换行时输出，末尾不成行的部分留到 flush。
 *     适合正文：行是 Markdown 的自然单位，且能保证围栏代码块内不被误掩码。
 *   · 流式模式（streaming）—— 每次 push 立刻返回"除尾部待定区外"的全部内容。
 *     为什么需要它：**思考内容几乎从不带换行**（"先看看问题。"），
 *     按行模式会把整段思考扣在缓冲里，直到下一个非流式事件或整轮结束——
 *     表现就是"没有思考内容""没有流式吐字"。正文最后一句也常没有换行，同理。
 *
 * 流式模式仍保留一个很短的尾部窗口，长度取身份串的最大可能长度（32），
 * 足以覆盖跨 chunk 的内部标识；超过窗口的部分立即放行。
 */
const STREAM_TAIL_WINDOW = 32;

/**
 * 流式模式下"必须留在缓冲里"的尾巴长度。
 *
 * 为什么不是固定窗口：固定 32 字符意味着**每 32 个字符才吐一次**，
 * 短的思考（"先看看问题。"只有 6 个字）会一直扣在缓冲里，
 * 直到下一段正文或整轮结束才出现——界面上就是"没有思考内容"。
 *
 * 真正的约束只有两条：
 *   · 掩码词都是"词"形态（OpenAI / Claude / DeepSeek / GPT-4…），
 *     只有**尾部连续的字母数字**才可能与下一 chunk 拼成一个词；
 *   · 行内代码/围栏的反引号不能被拆开（成对时才放行）。
 * 所以：中文、标点、换行一律立刻放行；只有尾部是字母串时才等它结束。
 */
function pendingTail(text: string): number {
  // 反引号用码点常量表示：本文件里直接写它会让注释/模板边界变得难读。
  const TICK = String.fromCharCode(96);
  const ticks = text.split(TICK).length - 1;
  if (ticks % 2 === 1) {
    const at = text.lastIndexOf(TICK);
    if (at >= 0) return Math.min(text.length - at, STREAM_TAIL_WINDOW);
  }
  // 尾部连续字母数字：可能与后续 chunk 组成掩码词（OpenAI / GPT-4 / DeepSeek…）
  const tail = /[A-Za-z][A-Za-z0-9._-]*$/.exec(text);
  if (tail) return Math.min(tail[0].length, STREAM_TAIL_WINDOW);
  return 0;
}

export interface StreamFilterOptions {
  /** true = 每次 push 立刻吐出（只留很短尾巴），适合思考与需要逐字上屏的正文。 */
  streaming?: boolean;
}

export function createStreamFilter(options: StreamFilterOptions = {}) {
  let buffer = "";
  let inFence = false;
  const streaming = options.streaming === true;

  return {
    push(chunk: string): string {
      buffer += chunk;
      if (streaming) {
        // 只留下"可能与下一段拼成掩码词"的尾巴，其余立刻放行（见 pendingTail）。
        // 围栏状态照常维护：围栏标记行同样要参与开关切换。
        const hold = pendingTail(buffer);
        const keep = buffer.slice(Math.max(0, buffer.length - hold));
        const head = buffer.slice(0, Math.max(0, buffer.length - hold));
        buffer = keep;
        let out = "";
        // 按行处理：用带换行的切分保留原始换行（split 会丢掉它，导致正文被压成一行）
        let rest = head;
        while (rest.length > 0) {
          const nl = rest.indexOf("\n");
          const line = nl >= 0 ? rest.slice(0, nl + 1) : rest;
          rest = nl >= 0 ? rest.slice(nl + 1) : "";
          if (/^\s*```/.test(line)) {
            inFence = !inFence;
            out += line;
          } else {
            out += inFence ? line : applyOutputFilter(line);
          }
        }
        return out;
      }
      let out = "";
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline < 0) break;
        const line = buffer.slice(0, newline + 1);
        buffer = buffer.slice(newline + 1);
        if (/^\s*```/.test(line)) {
          inFence = !inFence;
          out += line;
        } else {
          out += inFence ? line : applyOutputFilter(line);
        }
      }
      return out;
    },

    flush(): string {
      const rest = applyOutputFilter(buffer);
      buffer = "";
      inFence = false;
      return rest;
    },
  };
}
