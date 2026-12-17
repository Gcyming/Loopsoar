/**
 * 终端/工具输出宽容解码（OutputDecoder）与文本规整：
 *   · GBK/GB18030 的 certutil / cmd 中文输出不能变成 U+FFFD；
 *   · 任意块边界切分（含切在 GBK 首字节、UTF-8 多字节序列中间）都要还原正确；
 *   · UTF-8 流里混入 GBK 段时按块回退；
 *   · sanitizeForModel 剥 ANSI、规整 CR。
 */
import { describe, expect, it } from "vitest";
import {
  OutputDecoder,
  sanitizeForModel,
  scorePlausible,
  stripAnsi,
} from "../../packages/shell/src/main/outputText.js";

/** 逐块喂给解码器并 flush（chunkSize 模拟 OS 管道 / 进程写入的任意切块）。 */
function decodeChunks(bytes: Buffer, chunkSize: number): string {
  const decoder = new OutputDecoder();
  let out = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    out += decoder.write(bytes.subarray(i, i + chunkSize));
  }
  out += decoder.end();
  return out;
}

/** 在两个给定切点把字节流拆成两块喂给解码器。 */
function decodeSplit(bytes: Buffer, split: number): string {
  const decoder = new OutputDecoder();
  return decoder.write(bytes.subarray(0, split)) + decoder.write(bytes.subarray(split)) + decoder.end();
}

/** "命令成功" 的 GBK 字节（首字节 C3 恰好也是合法的 UTF-8 两字节前导）。 */
const GBK_MINGLING = Buffer.from([0xc3, 0xfc, 0xc1, 0xee, 0xb3, 0xc9, 0xb9, 0xa6]);

/** 模拟 certutil（中文系统）的 GBK 输出：SHA256 的 x.txt 哈希:\r\n命令成功\r\n */
function certutilGbkOutput(): Buffer {
  const ascii = (text: string): Buffer => Buffer.from(text, "ascii");
  return Buffer.concat([
    ascii("SHA256 "),
    Buffer.from([0xb5, 0xc4, 0x20]), // "的 "
    ascii("x.txt "),
    Buffer.from([0xb9, 0xfe, 0xcf, 0xa3, 0x3a, 0x0d, 0x0a]), // "哈希:\r\n"
    GBK_MINGLING,
    ascii("\r\n"),
  ]);
}

describe("OutputDecoder：GBK / GB18030 回退", () => {
  it("certutil 的 GBK 中文输出在任意块大小下都正确解码（无 U+FFFD）", () => {
    const bytes = certutilGbkOutput();
    for (const size of [1, 2, 3, 4, 5, 7, 16, bytes.length]) {
      const text = decodeChunks(bytes, size);
      expect(text, `chunkSize=${size}`).toBe("SHA256 的 x.txt 哈希:\r\n命令成功\r\n");
      expect(text).not.toContain("\uFFFD");
    }
  });

  it("GBK 首字节恰好像 UTF-8 前导且被块边界切开时，不被误判为 UTF-8", () => {
    // 旧实现：首块 "cmd " + C3 会被 utf8SafePrefix 裁掉 C3 后判成 UTF-8 并锁死，
    // 后续 FC/C1/EE 全部解成替换符。
    const first = Buffer.concat([Buffer.from("cmd ", "ascii"), Buffer.from([0xc3])]);
    const second = Buffer.from([0xfc, 0xc1, 0xee, 0xb3, 0xc9, 0xb9, 0xa6]);
    const decoder = new OutputDecoder();
    let out = decoder.write(first);
    out += decoder.write(second);
    out += decoder.end();
    expect(out).toBe("cmd 命令成功");
  });

  it("GBK 流在任意单个切点拆成两块都正确（覆盖所有首字节/尾字节边界）", () => {
    const bytes = certutilGbkOutput();
    for (let split = 1; split < bytes.length; split += 1) {
      const text = decodeSplit(bytes, split);
      expect(text, `split=${split}`).toBe("SHA256 的 x.txt 哈希:\r\n命令成功\r\n");
    }
  });

  it("GB18030 四字节字符也能解码（gb18030 可用时）", () => {
    let supported = true;
    try {
      new TextDecoder("gb18030");
    } catch {
      supported = false;
    }
    if (!supported) return;
    // U+20000 的 GB18030 编码 = 95 32 82 36
    const text = decodeChunks(Buffer.from([0x95, 0x32, 0x82, 0x36]), 1);
    expect(text).toBe("\u{20000}");
  });
});

describe("OutputDecoder：UTF-8 与混合流", () => {
  it("UTF-8 中文（含 3/4 字节字符）在任意块大小下保持原样", () => {
    const sample = Buffer.from("中文😀测试\n", "utf8");
    for (const size of [1, 2, 3, 4, 5, 8, sample.length]) {
      expect(decodeChunks(sample, size), `chunkSize=${size}`).toBe("中文😀测试\n");
    }
  });

  it("UTF-8 多字节字符在任意单个切点被切开时仍正确还原", () => {
    const sample = Buffer.from("a中😀b文", "utf8");
    for (let split = 1; split < sample.length; split += 1) {
      expect(decodeSplit(sample, split), `split=${split}`).toBe("a中😀b文");
    }
  });

  it("先输出 UTF-8 中文、再输出 GBK 段（同一流）：GBK 段按块回退而不是变成替换符", () => {
    const decoder = new OutputDecoder();
    let out = decoder.write(Buffer.from("中文UTF8\n", "utf8"));
    // GBK 段也按小块喂，模拟系统工具分多次写
    for (let i = 0; i < GBK_MINGLING.length; i += 2) {
      out += decoder.write(GBK_MINGLING.subarray(i, i + 2));
    }
    out += decoder.end();
    expect(out).toBe("中文UTF8\n命令成功");
    expect(out).not.toContain("\uFFFD");
  });

  it("字符串块原样透传；空块安全", () => {
    const decoder = new OutputDecoder();
    expect(decoder.write("已经是字符串 abc")).toBe("已经是字符串 abc");
    expect(decoder.write(Buffer.alloc(0))).toBe("");
    expect(decoder.end()).toBe("");
  });
});

describe("sanitizeForModel / stripAnsi / scorePlausible", () => {
  it("剥掉 ANSI 颜色并把 \\r 进度条改写成换行", () => {
    const raw = "\u001b[31m红色\u001b[0m\r\n50%\r100%\r";
    expect(stripAnsi("\u001b[31m红色\u001b[0m")).toBe("红色");
    expect(sanitizeForModel(raw)).toBe("红色\n50%\n100%\n");
    expect(sanitizeForModel("")).toBe("");
  });

  it("scorePlausible 偏好正常中文，惩罚替换符", () => {
    expect(scorePlausible("命令成功完成")).toBeGreaterThan(scorePlausible("����"));
    expect(scorePlausible("哈希")).toBeGreaterThan(0);
  });
});
