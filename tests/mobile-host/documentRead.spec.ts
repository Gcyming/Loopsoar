/**
 * 零依赖文档读取：docx / xlsx / pdf。
 *
 * 为什么自己写：手机包里每加一个解析库就是几 MB（pdfjs 尤其重），
 * 而 docx/xlsx 都是 ZIP+XML，Node 自带 zlib 就够；pdf 只需抽内容流文本。
 */
import { describe, expect, it } from "vitest";
import zlib from "node:zlib";
import { decodeXml, docxText, readDocx, readPdf, readXlsx, readZip } from "../../packages/mobile-host/src/docRead.ts";
import { extractLinks } from "../../packages/mobile-host/src/browserTools.ts";

/** 造一个最小 ZIP（测试用；只实现 store/deflate 两条路径）。 */
function makeZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content, "utf8");
    const deflated = zlib.deflateRawSync(data);
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, deflated);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + deflated.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

describe("ZIP 读取", () => {
  it("能解开 deflate 条目", () => {
    const zip = readZip(makeZip({ "a.txt": "hello world".repeat(20) }));
    expect(zip.get("a.txt")?.data.toString("utf8")).toContain("hello world");
  });

  it("不是 ZIP 时明确报错（不返回空结果）", () => {
    expect(() => readZip(Buffer.from("not a zip"))).toThrow(/ZIP/);
  });
});

describe("XML / docx", () => {
  it("解实体", () => {
    expect(decodeXml("a &amp; b &lt;c&gt; &#65; &nbsp;d")).toBe("a & b <c> A  d");
  });

  it("按段落抽正文并保留段间换行", () => {
    const xml = "<w:p><w:r><w:t>第一段</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p>";
    expect(docxText(xml)).toBe("第一段\n第二段");
  });

  it("缺 document.xml 时给出可读原因", () => {
    expect(() => readDocx(makeZip({ "word/other.xml": "<x/>" }), 1000)).toThrow(/document\.xml/);
  });
});

describe("xlsx", () => {
  it("共享字符串 + 数字单元格按行列还原", () => {
    const file = makeZip({
      "xl/sharedStrings.xml": "<sst><si><t>姓名</t></si><si><t>年龄</t></si><si><t>张三</t></si></sst>",
      "xl/worksheets/sheet1.xml":
        "<worksheet><sheetPr name=\"数据\"/><sheetData>" +
        "<row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"B1\" t=\"s\"><v>1</v></c></row>" +
        "<row r=\"2\"><c r=\"A2\" t=\"s\"><v>2</v></c><c r=\"B2\"><v>30</v></c></row>" +
        "</sheetData></worksheet>",
    });
    const result = readXlsx(file, 1000);
    expect(result.text).toContain("姓名\t年龄");
    expect(result.text).toContain("张三\t30");
    expect(result.sheets).toEqual(["数据"]);
  });

  it("没有工作表时报错", () => {
    expect(() => readXlsx(makeZip({ "xl/x.xml": "<x/>" }), 100)).toThrow(/工作表/);
  });
});

describe("pdf", () => {
  it("从内容流抽 Tj / TJ 文本", () => {
    const pdf = Buffer.from(
      "%PDF-1.4\n1 0 obj<</Type/Page>>endobj\nstream\nBT /F1 12 Tf (Hello PDF) Tj ET\nendstream\n%%EOF",
      "latin1",
    );
    expect(readPdf(pdf, 1000).text).toContain("Hello PDF");
  });

  it("解压后的内容流也能读（Office/LaTeX 生成的 PDF 几乎都压缩）", () => {
    const content = Buffer.from("BT (Compressed text) Tj ET", "latin1");
    const deflated = zlib.deflateSync(content);
    const pdf = Buffer.concat([
      Buffer.from("%PDF-1.4\n1 0 obj<</Type/Page>>endobj\nstream\n", "latin1"),
      deflated,
      Buffer.from("\nendstream\n%%EOF", "latin1"),
    ]);
    expect(readPdf(pdf, 1000).text).toContain("Compressed text");
  });

  it("加密 PDF 明确拒绝（不返回乱码）", () => {
    const pdf = Buffer.from("%PDF-1.4 1 0 obj<</Encrypt 2 0 R>>endobj", "latin1");
    expect(() => readPdf(pdf, 1000)).toThrow(/加密/);
  });
});

describe("文本浏览器的链接抽取", () => {
  it("编号从 #e1 开始，跳过锚点与 javascript:", () => {
    const html = '<a href="/a">文档</a><a href="#top">顶部</a><a href="javascript:void(0)">x</a><a href="https://b.example/x">外部</a>';
    const links = extractLinks(html, "https://site.example/dir/page");
    expect(links.map((link) => link.ref)).toEqual(["#e1", "#e2"]);
    expect(links[0]?.href).toBe("https://site.example/a");
  });

  it("同一链接只出现一次", () => {
    const html = '<a href="/x">一</a><a href="/x">二</a>';
    expect(extractLinks(html, "https://s.example/")).toHaveLength(1);
  });
});
