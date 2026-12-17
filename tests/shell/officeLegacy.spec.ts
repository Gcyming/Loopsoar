/**
 * 旧版 Office 二进制解析（OLE / CFB）与元文件文字抽取。
 *
 * 为什么这些测试值得写：这四条链路（CFB 容器 → PPT 记录树 / DOC piece table / XLS BIFF / WMF 文字）
 * 全是「按字节偏移读」的代码，任何一处偏移算错都会静默产出乱码而不报错 ——
 * 单测必须锁住"能读出正确文字"这个结果，而不是只看"没抛异常"。
 */
import { describe, expect, it } from "vitest";
import { CfbError, isCfb, openCfb } from "../../packages/shell/src/main/officeCfb.ts";
import { extractMetafileText, layoutMetafileText } from "../../packages/shell/src/main/officeMetafile.ts";
import { extractPptText } from "../../packages/shell/src/main/officePpt.ts";
import { decodeSymbolSegment, decodeSymbolText, isSymbolFont } from "../../packages/shell/src/main/officeSymbol.ts";

describe("Symbol 字体映射", () => {
  it("识别 Symbol 字体名（含变体）", () => {
    expect(isSymbolFont("Symbol")).toBe(true);
    expect(isSymbolFont("symbol")).toBe(true);
    expect(isSymbolFont("SymbolMT")).toBe(true);
    expect(isSymbolFont("Symbol Bold")).toBe(true);
    expect(isSymbolFont(undefined)).toBe(false);
    expect(isSymbolFont("Arial")).toBe(false);
  });

  it("不把名字像 Symbol 的其它字体当成 Symbol（否则整段正文变乱码）", () => {
    expect(isSymbolFont("SymbolPi")).toBe(false);
    expect(isSymbolFont("SymbolsPS")).toBe(false);
  });

  it("希腊字母与运算符按码位转换", () => {
    expect(decodeSymbolText("wpj")).toBe("ωπϕ");
    expect(decodeSymbolText("W")).toBe("Ω");
    expect(decodeSymbolText("0")).toBe("0");
  });

  it("字体不是 Symbol 时一个字符都不动（关键安全性）", () => {
    // 正文里的 w/j/p 是真字母，无条件映射会把"速度 w"改成"ω"
    expect(decodeSymbolSegment("w=3", "Arial")).toBe("w=3");
    expect(decodeSymbolSegment("w=3", undefined)).toBe("w=3");
    expect(decodeSymbolSegment("w", "Symbol")).toBe("ω");
  });
});

describe("元文件（WMF/EMF）文字抽取", () => {
  /** 构造一条 WMF 记录：size + function + params。 */
  function wmfRecord(fn: number, params: Buffer): Buffer {
    const head = Buffer.alloc(6);
    head.writeUInt32LE(6 + params.length, 0);
    head.writeUInt16LE(fn, 4);
    return Buffer.concat([head, params]);
  }

  it("从 META_EXTTEXTOUT 记录里读出文字", () => {
    const text = Buffer.from("Acos", "latin1");
    const params = Buffer.alloc(8 + text.length);
    params.writeInt16LE(10, 0); // y
    params.writeInt16LE(20, 2); // x
    params.writeInt16LE(text.length, 4); // count
    params.writeInt16LE(0, 6); // options（无矩形）
    text.copy(params, 8);
    const stream = wmfRecord(0x0a32, params);
    const result = extractMetafileText(stream);
    expect(result.texts.map((item) => item.text)).toEqual(["Acos"]);
  });

  it("按版面重排：同一行的多段按 x 升序拼接", () => {
    const make = (label: string, x: number, y: number): { text: string; x: number; y: number } => ({ text: label, x, y });
    // 绘制顺序是 3、1、2，正确阅读顺序应是 1、2、3
    const laid = layoutMetafileText([make("3", 60, 10), make("1", 10, 10), make("2", 40, 10)]);
    expect(laid).toBe("123");
  });

  it("不同行按 y 分行", () => {
    const laid = layoutMetafileText([
      { text: "B", x: 10, y: 50 },
      { text: "A", x: 10, y: 10 },
    ]);
    expect(laid.split("\n")).toEqual(["A", "B"]);
  });

  it("非元文件字节不会崩，返回 unknown 并说明", () => {
    const result = extractMetafileText(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
    expect(result.texts).toEqual([]);
    expect(result.format).toBe("unknown");
  });
});

describe("PPT 记录树文本抽取", () => {
  /** 构造一条记录：type + 数据。 */
  function record(type: number, data: Buffer): Buffer {
    const head = Buffer.alloc(8);
    head.writeUInt16LE(0, 0); // ver/inst
    head.writeUInt16LE(type, 2);
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data]);
  }

  /** TextCharsAtom：UTF-16LE 正文，\r 分段。 */
  function textChars(text: string): Buffer {
    return record(0x0fa0, Buffer.from(text, "utf16le"));
  }

  it("按 Slide 容器归位到「第 N 页」", () => {
    const first = record(0x03e8, textChars("第一页标题\r第一页正文"));
    const second = record(0x03e8, textChars("第二页标题"));
    const parsed = extractPptText(Buffer.concat([first, second]));
    const slides = parsed.slides.filter((slide) => !slide.notes && slide.index > 0);
    expect(slides.map((slide) => slide.index)).toContain(1);
    expect(slides[0]!.lines).toEqual(["第一页标题", "第一页正文"]);
    expect(slides[1]!.lines).toEqual(["第二页标题"]);
  });

  it("TextBytesAtom 的 GBK 文本能正确解码", () => {
    // "中文" 的 GBK 编码
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
    const slide = record(0x03e8, record(0x0fa8, gbk));
    const parsed = extractPptText(slide);
    const lines = parsed.slides.flatMap((item) => item.lines);
    expect(lines.join("")).toContain("中文");
  });

  it("Notes 容器标成备注页", () => {
    const slide = record(0x03e8, textChars("正文"));
    const notes = record(0x03ee, textChars("讲稿"));
    const parsed = extractPptText(Buffer.concat([slide, notes]));
    expect(parsed.slides.some((item) => item.notes)).toBe(true);
    expect(parsed.slides.filter((item) => item.notes)[0]!.lines).toEqual(["讲稿"]);
  });

  it("空流返回空结果而不抛异常", () => {
    expect(extractPptText(Buffer.alloc(0)).slides).toEqual([]);
  });
});

describe("OLE 复合文档容器", () => {
  it("非 CFB 字节明确报 not-cfb", () => {
    expect(isCfb(Buffer.from("hello world!!"))).toBe(false);
    expect(() => openCfb(Buffer.from("hello world!!"))).toThrow(CfbError);
  });

  it("截断的头部不会崩（返回空或抛可读错误）", () => {
    const magic = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(isCfb(magic)).toBe(true);
    // 只有签名、没有扇区数据：允许抛错，但不能是未捕获的 TypeError
    let threw: unknown = null;
    try {
      openCfb(magic);
    } catch (error) {
      threw = error;
    }
    if (threw) expect(threw).toBeInstanceOf(CfbError);
  });
});
