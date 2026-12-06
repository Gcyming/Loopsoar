/**
 * 终端文本工具：ANSI 清理、行尾归一、行数限制、流式解码。
 * 纯函数，零 Electron / 零平台分支；被 ExecEngine 与 TerminalManager 共用。
 */

const ANSI_RE =
  /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001B\\)|[@-_])/g;

/** 去掉 CSI / OSC / 双字符 ANSI 转义序列（v1 管道模式不做着色渲染）。 */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

/**
 * 归一化终端文本：CRLF→LF、孤立 CR→LF、去 NUL/控制字符（保留 \n 与 \t）、去 ANSI。
 * 用于「用户可读输出」；工具语义的原文保留在 clip 之前，不在此丢失内容。
 */
export function normalizeTerminalText(text: string): string {
  // 先剥离 ANSI：否则控制字符过滤会先把 ESC 吃掉，留下 "[32m" 残片。
  return stripAnsi(text)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
}

/** 终端回放/展示默认最大行数（只保留最后 N 行，避免 UI 卡死）。 */
export const TERMINAL_MAX_LINES = 5_000;

/** 只保留最后 maxLines 行；未超限原样返回。 */
export function limitLines(text: string, maxLines: number = TERMINAL_MAX_LINES): string {
  if (maxLines <= 0) return "";
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  return lines.slice(lines.length - maxLines).join("\n");
}

export type OutputEncoding = "utf-8" | "utf8" | "gbk";

export interface OutputDecoder {
  decode(chunk: Uint8Array | ArrayBuffer | string): string;
  /** 冲刷解码器内部残留的不完整多字节序列（进程退出时调用）。 */
  flush(): string;
}

/**
 * 流式解码器：跨 chunk 的多字节字符不会被劈坏。
 * utf-8 走 TextDecoder("utf-8")；gbk 走 TextDecoder("gbk")（Node 需 full ICU，
 * 手机 proot 的 node v24 已内置；不支持时抛明确错误，调用方转 spawn/配置错误）。
 */
export function createOutputDecoder(encoding: OutputEncoding): OutputDecoder {
  const label = encoding === "gbk" ? "gbk" : "utf-8";
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(label, { fatal: false });
  } catch {
    throw new Error(
      `当前 Node 不支持 "${label}" 解码（需要 full ICU）；请改用 utf-8 或升级 Node`,
    );
  }
  return {
    decode(chunk) {
      if (typeof chunk === "string") return chunk;
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      return decoder.decode(bytes, { stream: true });
    },
    flush() {
      return decoder.decode();
    },
  };
}