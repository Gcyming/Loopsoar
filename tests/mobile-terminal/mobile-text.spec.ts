/**
 * 终端文本工具（纯函数）：ANSI 清理 / 行尾归一 / 行数限制 / 流式解码。
 * 对应总纲 §P3「全环境覆盖矩阵」：UTF-8 多字节跨 chunk、GBK 双字节跨 chunk 都在本机真跑。
 */
import { describe, expect, it } from "vitest";

import {
  createOutputDecoder,
  limitLines,
  normalizeTerminalText,
  stripAnsi,
  TERMINAL_MAX_LINES,
} from "loopsoar-mobile-terminal";

describe("stripAnsi", () => {
  it("清 CSI 颜色序列", () => {
    expect(stripAnsi("\u001b[31mred\u001b[0m")).toBe("red");
  });

  it("清 OSC 标题序列", () => {
    expect(stripAnsi("\u001b]0;title\u0007text")).toBe("text");
  });

  it("普通文本原样返回", () => {
    expect(stripAnsi("plain 中文")).toBe("plain 中文");
  });
});

describe("normalizeTerminalText", () => {
  it("CRLF / 孤立 CR 统一为 LF", () => {
    expect(normalizeTerminalText("a\r\nb\rc")).toBe("a\nb\nc");
  });

  it("去掉 NUL 与控制字符，保留 \\n 与 \\t", () => {
    expect(normalizeTerminalText("a\u0000\u0001\tb\u0007c")).toBe("a\tb c".replace(" ", ""));
  });

  it("ANSI 一并清除", () => {
    expect(normalizeTerminalText("\u001b[32mok\u001b[0m\r\n")).toBe("ok\n");
  });
});

describe("limitLines", () => {
  it("只保留最后 N 行", () => {
    expect(limitLines("1\n2\n3\n4", 2)).toBe("3\n4");
  });

  it("未超限原样返回", () => {
    expect(limitLines("a\nb", 5)).toBe("a\nb");
  });

  it("maxLines<=0 返回空串，默认上限 5000 行", () => {
    expect(limitLines("a\nb", 0)).toBe("");
    expect(TERMINAL_MAX_LINES).toBe(5_000);
  });
});

describe("createOutputDecoder", () => {
  it("UTF-8 多字节字符跨 chunk 不劈坏", () => {
    const decoder = createOutputDecoder("utf-8");
    const bytes = Buffer.from("中文", "utf8");
    expect(decoder.decode(bytes.subarray(0, 2))).toBe("");
    expect(decoder.decode(bytes.subarray(2))).toBe("中文");
    expect(decoder.flush()).toBe("");
  });

  it("GBK 双字节字符跨 chunk 不劈坏（Node full ICU）", () => {
    const decoder = createOutputDecoder("gbk");
    const bytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]); // 「中文」GBK
    expect(decoder.decode(bytes.subarray(0, 1))).toBe("");
    expect(decoder.decode(bytes.subarray(1))).toBe("中文");
    expect(decoder.flush()).toBe("");
  });

  it("字符串 chunk 直接透传（不重复解码）", () => {
    const decoder = createOutputDecoder("utf8");
    expect(decoder.decode("already-text")).toBe("already-text");
  });
});