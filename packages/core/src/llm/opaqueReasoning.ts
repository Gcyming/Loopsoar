/**
 * 加密/不透明推理数据的识别。
 *
 * 为什么需要：部分上游（SubQ 的 savant 系即如此）会把"推理"本身加密后回流，
 * 每帧形如 `rt1.0.<超长 base64url>`，要求客户端**原样回灌**给下一轮，
 * 而不是给人看。旧实现把它当普通思考文本渲染 → 用户屏幕上是一整屏乱码。
 *
 * 为什么单帧判不准：这种数据按 SSE 帧切得很碎（实机日志里最小的一段只有 17 字符，
 * 且不带前缀），单看一段既看不出是加密数据，又会把同一段流的前后帧漏出去。
 * 所以判定带"粘性"：
 *   · 一段命中特征 → 整条加密流标记为不透明，后续纯 base64url 的续段一并丢弃；
 *   · 出现可读文本（空白/中文/常规标点）→ 说明加密段已结束，清除标记，
 *     避免下一段正常思考被误杀（用户实机上"思考永远为空"就是这么发生的）。
 *
 * 判定偏向保守：能确认是"不透明数据"的才丢，正常中英文思考、代码思考一律保留。
 */

/** 加密 blob 的已知前缀：`rt1.0.`（实机日志）、`rt1u0.`（用户截图）、以及 rt<数字>[字母]. 的变体。 */
const OPAQUE_PREFIX_RE = /^rt\d{1,3}[A-Za-z]?\./;

/** 一段"几乎全是 base64url 字符"的数据里，允许出现的最少字符数。 */
const MIN_OPAQUE_RUN = 120;

/** base64url/base64 字符集（含填充）。 */
const B64_CHARS = /[A-Za-z0-9_\-+/=]/;

/** 可读文本的迹象：空白、中日韩文字、常见标点。有这些就说明不是一整段不透明数据。 */
const READABLE_RE = /[\s\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

/** 中日韩文字：续段判定的硬边界（加密数据里不可能出现）。 */
const CJK_RE = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

/**
 * 判断一段字符串是否是加密/不透明推理数据。
 *
 * 两条独立判据（任一命中即算）：
 *   1. 已知前缀（`rt1.0.` 等）且前缀后是长 base64url 串 —— 前缀本身是上游加密格式的标记；
 *   2. 无前缀，但整体长度 ≥ MIN_OPAQUE_RUN、几乎不含可读字符、且最长 base64url 连续段
 *      占全长的绝大多数 —— 这是"不透明数据"的一般形态（换家上游、换个前缀也能拦住）。
 *
 * 纯 base64 的判据特意要求"整段聚合"：正常思考里偶尔出现一段哈希/长标识符不会命中，
 * 因为整段里有空格与中文，可读字符占比远高于阈值。
 */
export function isOpaqueReasoning(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 40) return false;
  if (OPAQUE_PREFIX_RE.test(trimmed)) {
    // 前缀之后必须确实是长串：`rt1.0.` 后面跟一句中文说明时不当成加密数据。
    const rest = trimmed.slice(trimmed.indexOf(".") + 1);
    return rest.length >= 40 && longestB64Run(rest) >= 40;
  }
  if (trimmed.length < MIN_OPAQUE_RUN) return false;
  if (READABLE_RE.test(trimmed)) return false;
  return longestB64Run(trimmed) >= trimmed.length * 0.9;
}

/**
 * 是否像"加密流的续段"：几乎全是 base64url 字符、没有中文。
 *
 * 为什么需要它：加密流被切碎后，后半段常常不带 `rt1.0.` 前缀（实机日志：
 * `gC1vPrTXLRMb1fD6N`）。只看前缀会让这些碎片漏到界面上。
 * 阈值取 95% 而非 100%：个别帧尾部会带换行/空格。
 */
function looksLikeOpaqueContinuation(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true; // 空帧不必上屏
  if (CJK_RE.test(trimmed)) return false;
  const b64 = longestB64Run(trimmed);
  return b64 >= trimmed.length * 0.95;
}

/** 最长连续 base64url 段的长度。 */
function longestB64Run(text: string): number {
  let best = 0;
  let cur = 0;
  for (const ch of text) {
    if (B64_CHARS.test(ch)) {
      cur += 1;
      if (cur > best) best = cur;
    } else {
      cur = 0;
    }
  }
  return best;
}

/**
 * 一条 reasoning 流上的"粘性"判定器。
 *
 * 加密数据是逐帧来的，单帧可能短到无法判断；一旦判定为加密，
 * 后续纯 base64url 的续段也必须继续丢弃，否则半截乱码仍会漏到界面上。
 * 反过来，粘性只在**同一条加密段**内有效：一旦来了可读文本（中文/带空格的句子），
 * 就清除标记，否则下一段正常思考会被误杀。
 */
export interface OpaqueReasoningGuard {
  /** 传入一帧 reasoning 文本，返回 true 表示应当丢弃。 */
  shouldDrop(text: string): boolean;
  /** 流边界：重置粘性状态。 */
  reset(): void;
}

export function createOpaqueReasoningGuard(): OpaqueReasoningGuard {
  let opaque = false;
  return {
    shouldDrop(text: string): boolean {
      if (opaque) {
        // 续段仍是 base64url 碎片 → 继续丢弃；出现可读文本 → 加密段结束。
        if (looksLikeOpaqueContinuation(text)) return true;
        opaque = false;
      }
      if (isOpaqueReasoning(text)) {
        opaque = true;
        return true;
      }
      return false;
    },
    reset(): void {
      opaque = false;
    },
  };
}
