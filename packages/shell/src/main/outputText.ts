/**
 * 终端/工具输出文本处理：宽容解码（UTF-8 ↔ GBK/GB18030 回退）+ ANSI/CR 规整。
 *
 * 为什么需要（对应用户问题汇总里的「编码」高严重度项）：
 *   · 同一个流程里的字节编码并不统一：MSYS/Git Bash、Node、Python 写 UTF-8；
 *     cmd.exe 内建命令、tasklist/systeminfo/ipconfig、certutil、未设编码的 PowerShell 原生命令写 GBK(936)。
 *   · 以前采集侧统一按 UTF-8 解码：GBK 字节是非法 UTF-8，会被替换成 U+FFFD ——
 *     Agent 看到「�报名ͻϢ」这种乱码，`grep 中文` 永远匹配不到。
 *   · 以前也没有剥 ANSI：非 PTY 的 vim/npm 进度条把 ESC 转义原样塞进模型上下文。
 *
 * 设计：
 *   · OutputDecoder 是**流式**的：块边界的半个 UTF-8 序列 / GBK 双字节由 TextDecoder
 *     的 {stream:true} 自己扣住，下一块拼上再解（不产生 U+FFFD）。
 *   · 编码判定在首个含非 ASCII 的块上做一次：UTF-8 严格解码失败 → 认 GBK；
 *     严格成功时用「像不像正常中文」打分与 GBK 结果比较（防止 GBK 双字节恰好是合法 UTF-8）。
 *   · 块尾可能切断多字节字符时**先扣住不判定**（pending）：GBK 双字节首字节（如 "命" 的 C3）
 *     可能同时长得像 UTF-8 前导字节，旧实现会把半截 GBK 误判成 UTF-8 并永久锁死。
 *   · 已判 UTF-8 的流里混入 GBK 段（例如先 echo UTF-8 中文、再调 certutil）：按块检查替换符，
 *     若 GB18030 解码明显更干净则对该块走 GBK 回退，不让整段系统工具输出变成乱码。
 *   · 判定后模式固定，直到该流结束；`gb18030` 是 GBK 的超集，优先用 gb18030。
 */
import { TextDecoder } from "node:util";

/** GB18030 是 GBK 的超集：优先 gb18030，运行时缺这个标签时退回 gbk。 */
const GB_DECODER_LABELS = ["gb18030", "gbk"] as const;

function makeGbDecoder(): TextDecoder | null {
  for (const label of GB_DECODER_LABELS) {
    try {
      return new TextDecoder(label);
    } catch {
      // 继续尝试下一个标签
    }
  }
  return null;
}

const gbAvailable = makeGbDecoder() !== null;

/** 文本「像不像正常中文」：CJK/全角/ASCII 加分；拉丁扩展、西里尔、U+FFFD 等扣分。 */
export function scorePlausible(text: string): number {
  let score = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      score += 0.1;
    } else if (code >= 0x4e00 && code <= 0x9fff) {
      score += 2;
    } else if ((code >= 0x3000 && code <= 0x303f) || (code >= 0xff00 && code <= 0xffef)) {
      score += 1;
    } else if (code === 0xfffd) {
      score -= 3;
    } else if (code >= 0x0080 && code < 0x3000) {
      score -= 1;
    } else {
      score -= 0.5;
    }
  }
  return score;
}

/** 尾部是否停在一个「未完成的 UTF-8 序列」上；返回可安全解码的前缀长度。 */
function utf8SafePrefix(buf: Buffer): { length: number; incomplete: boolean } {
  const n = buf.length;
  if (n === 0) return { length: 0, incomplete: false };
  let i = n - 1;
  let cont = 0;
  while (i >= 0 && cont < 3 && (buf[i]! & 0xc0) === 0x80) {
    i -= 1;
    cont += 1;
  }
  if (i < 0) {
    // 全是延续字节：不可能是合法序列前缀，交给宽松解码
    return { length: n, incomplete: false };
  }
  const lead = buf[i]!;
  let need = 0;
  if (lead >= 0xc2 && lead <= 0xdf) need = 2;
  else if (lead >= 0xe0 && lead <= 0xef) need = 3;
  else if (lead >= 0xf0 && lead <= 0xf4) need = 4;
  if (need > 0 && n - i < need) return { length: i, incomplete: true };
  return { length: n, incomplete: false };
}

function hasNonAscii(buf: Buffer): boolean {
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i]! >= 0x80) return true;
  }
  return false;
}

function countReplacement(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 0xfffd) count += 1;
  }
  return count;
}

/**
 * 严格 UTF-8 成功时是否仍值得怀疑是「GBK 恰好是合法 UTF-8」。
 * 正常 UTF-8 中文 / emoji / 全角标点（CJK、表情、标点区）不算可疑；只有非 ASCII 字符里
 * 至少一半落在 Latin-1 / 拉丁扩展 / 西里尔 / 控制区（U+0080–U+07FF）或私用区时才怀疑。
 * 为什么需要：UTF-8「中文😀测试」被 GBK 解码会得到一串同样落在 CJK 区的错字
 * （涓枃馃榾娴嬭瘯），只看「像不像中文」的旧评分会误选 GBK，把合法 UTF-8 锁死成乱码。
 */
function mostlySuspiciousNonAscii(text: string): boolean {
  let nonAscii = 0;
  let suspicious = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) continue;
    nonAscii += 1;
    if ((code >= 0x0080 && code <= 0x07ff) || (code >= 0xe000 && code <= 0xf8ff)) suspicious += 1;
  }
  return nonAscii > 0 && suspicious * 2 >= nonAscii;
}

/** 严格 UTF-8：整块必须完全合法，否则返回 null。 */
function strictUtf8Text(buf: Buffer): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

/** 一次性的 GB18030/GBK 解码（不保留流状态）。 */
function gbTextOf(buf: Buffer): string | null {
  const decoder = makeGbDecoder();
  if (!decoder) return null;
  try {
    return decoder.decode(buf);
  } catch {
    return null;
  }
}

/**
 * 流式解码器：一次 `write(buffer)` 得到字符串，结束后 `end()` 冲掉残余字节。
 * 每个输出流（stdout / stderr / 持久终端）一个实例。
 */
export class OutputDecoder {
  private mode: "utf8" | "gbk" | "loose" = "loose";
  private decided = false;
  private stream: TextDecoder | null = null;
  /** 编码未定时的暂存字节：块边界可能切断多字节字符，不能凭半截序列做编码判定。 */
  private pending: Buffer | null = null;
  /** 已判 UTF-8 的流里混入 GBK 输出时的按块回退解码器（保持流式，跨块不裂字）。 */
  private gbkFallback: TextDecoder | null = null;

  write(chunk: Buffer | string): string {
    if (typeof chunk === "string") return chunk;
    if (!chunk || chunk.length === 0) return "";
    if (this.decided) return this.decodeDecided(chunk);
    return this.decide(chunk);
  }

  /** 固定编码模式；把整块（含可能跨块的尾巴）交给流式解码器。 */
  private commit(mode: "utf8" | "gbk" | "loose", buf: Buffer): string {
    this.mode = mode;
    this.decided = true;
    this.pending = null;
    this.stream = mode === "gbk" && gbAvailable ? makeGbDecoder() : new TextDecoder("utf-8");
    if (!this.stream) return buf.toString("utf8");
    return this.stream.decode(buf, { stream: true });
  }

  private decide(chunk: Buffer): string {
    const buf = this.pending ? Buffer.concat([this.pending, chunk]) : chunk;
    // 纯 ASCII 块不参与判定：两种编码结果一致，直接输出并保持未判定
    if (!hasNonAscii(buf)) {
      this.pending = null;
      return buf.toString("utf8");
    }

    // ① 整块严格 UTF-8 成功 → 通常直接信 UTF-8；只有文本本身像「GBK 恰好合法 UTF-8」时
    //    （非 ASCII 字符大多落在 Latin-1/西里尔/私用区等异常区）才用中文评分与 GBK 比较
    const strict = strictUtf8Text(buf);
    if (strict !== null) {
      const gbkText = gbTextOf(buf);
      if (
        gbkText !== null &&
        !gbkText.includes("\uFFFD") &&
        mostlySuspiciousNonAscii(strict) &&
        scorePlausible(gbkText) > scorePlausible(strict) + 0.5
      ) {
        return this.commit("gbk", buf);
      }
      return this.commit("utf8", buf);
    }

    // ② 严格 UTF-8 失败，但只栽在块尾的「不完整 UTF-8 序列」上（裁掉尾巴后前缀合法）：
    //    可能是真 UTF-8 被块边界切断，也可能是 GBK 双字节首字节恰好长得像 UTF-8 前导
    //    （例如 GBK "命" = C3 FC，C3 是合法 UTF-8 两字节前导）。先扣住，等下一块拼完整再判。
    const { length, incomplete } = utf8SafePrefix(buf);
    if (incomplete && strictUtf8Text(buf.subarray(0, length)) !== null) {
      this.pending = buf;
      return "";
    }

    // ③ 真正的非法 UTF-8 → 按 GB18030/GBK 回退（不可用时宽松 UTF-8，替换符可见但不崩）
    if (gbAvailable) return this.commit("gbk", buf);
    return this.commit("loose", buf);
  }

  private decodeDecided(chunk: Buffer): string {
    if (this.mode === "utf8" && gbAvailable && hasNonAscii(chunk)) {
      const utf8Text = this.stream ? this.stream.decode(chunk, { stream: true }) : chunk.toString("utf8");
      if (utf8Text.includes("\uFFFD")) {
        // 已判 UTF-8 的流里混入 GBK 段（如先 echo UTF-8 中文、再调 certutil/系统工具）：
        // 整块判 UTF-8 出现替换符，而 GB18030 明显更干净时，对这一块走 GBK 回退。
        const gbkText = this.decodeGbkChunk(chunk, utf8Text);
        if (gbkText !== null) return gbkText;
      }
      this.gbkFallback = null;
      return utf8Text;
    }
    if (!this.stream) return chunk.toString("utf8");
    return this.stream.decode(chunk, { stream: true });
  }

  /** 尝试用 GB18030/GBK 解这一块；不够干净时返回 null（调用方保留 UTF-8 结果）。 */
  private decodeGbkChunk(chunk: Buffer, utf8Text: string): string | null {
    try {
      if (!this.gbkFallback) this.gbkFallback = makeGbDecoder();
      if (!this.gbkFallback) return null;
      const gbkText = this.gbkFallback.decode(chunk, { stream: true });
      if (
        countReplacement(gbkText) < countReplacement(utf8Text) &&
        scorePlausible(gbkText) > scorePlausible(utf8Text) + 0.5
      ) {
        // UTF-8 流已把这块非 UTF-8 字节消费掉（可能留下半个序列状态），重置回干净状态
        this.stream = new TextDecoder("utf-8");
        return gbkText;
      }
      this.gbkFallback = null;
      return null;
    } catch {
      this.gbkFallback = null;
      return null;
    }
  }

  end(): string {
    let head = "";
    if (!this.decided && this.pending && this.pending.length > 0) {
      const buf = this.pending;
      this.pending = null;
      const { length, incomplete } = utf8SafePrefix(buf);
      if (incomplete && strictUtf8Text(buf.subarray(0, length)) !== null) {
        // 合法 UTF-8 前缀 + 流末尾被截断的多字节字符：按 UTF-8 宽松解码（只把残缺尾巴变成替换符）
        head = new TextDecoder("utf-8").decode(buf);
      } else {
        // 到流末尾仍是半截字节：替换符更少且中文更合理者胜出；替换符一样多时保留 UTF-8
        const utf8Text = new TextDecoder("utf-8").decode(buf);
        const gbkText = gbTextOf(buf);
        const pickGbk =
          gbkText !== null &&
          countReplacement(gbkText) < countReplacement(utf8Text) &&
          scorePlausible(gbkText) > scorePlausible(utf8Text);
        head = pickGbk ? gbkText! : utf8Text;
      }
      this.decided = true;
    }
    let tail = "";
    if (this.stream) {
      try {
        tail = this.stream.decode();
      } catch {
        tail = "";
      }
    }
    if (this.gbkFallback) {
      try {
        tail += this.gbkFallback.decode();
      } catch {
        // 残余字节无法解码：丢弃
      }
      this.gbkFallback = null;
    }
    return head + tail;
  }
}

/**
 * ANSI 转义序列（CSI/OSC/单字符 ESC）匹配：把 `\x1b[31m` 这类控制串从模型可见文本里去掉。
 */
const ANSI_RE = new RegExp(
  [
    "[\\u001B\\u009B][[\\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]+)*|[a-zA-Z\\d]+(?:;[-a-zA-Z\\d\\/#&.:=?%@~_]*)*)?\\u0007)",
    "(?:(?:\\d{1,4}(?:;\\d{0,4})*)?[\\dA-PR-TZcf-nq-uy=><~]))",
  ].join("|"),
  "g",
);

/** 去掉 ANSI 转义。是否保留颜色由调用方决定（Agent 侧默认剥掉，终端面板不经过这里）。 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

/**
 * 给模型看的输出规整：剥 ANSI、把进度条的 `\r` 改写成换行（保留每一步而不是覆盖掉）。
 */
export function sanitizeForModel(text: string): string {
  if (!text) return "";
  let out = stripAnsi(text);
  out = out.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return out;
}
