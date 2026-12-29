/**
 * 本地文件“审阅者视角”预览：分类、编码、安全渲染与最终页面回归。
 *
 * 目标不是把所有文件都塞进 <pre>，而是：
 *   · Markdown / 纯文档有阅读排版；
 *   · 源码、配置、HTML/XML 有带行号的源码审阅；
 *   · CSV/TSV 解析为表格；
 *   · SVG、音频、视频、字体走浏览器原生预览；
 *   · 未知二进制显示元数据与十六进制摘要；
 *   · 压缩包本轮只给明确说明，不尝试解包。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyLocalFilePreview,
  decodeTextBuffer,
  parseDelimitedText,
  prepareLocalFilePreview,
  renderBinaryPreviewPage,
  renderMarkdownDocument,
} from "../../packages/shell/src/main/localFilePreview.ts";
import { detectDelimitedSeparator, renderDelimitedTable } from "../../packages/shell/src/main/localFilePreviewCode.ts";

const dirs: string[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-preview-review-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("审阅分类：常见后缀全覆盖", () => {
  it.each([
    ["README.md", "# hi", "markdown", undefined],
    ["LICENSE", "MIT License", "document", undefined],
    ["notes.xyz", "plain text from an unknown suffix", "document", undefined],
    ["index.ts", "export const x = 1", "code", "typescript"],
    ["script.py", "print('hi')", "code", "python"],
    ["Dockerfile", "FROM node:24", "code", "dockerfile"],
    ["package.json", '{"name":"x"}', "code", "json"],
    ["config.yaml", "name: loopsoar", "code", "yaml"],
    ["settings.toml", "enabled = true", "code", "toml"],
    ["view.html", "<h1>hello</h1>", "code", "html"],
    ["style.scss", "$x: red;", "code", "scss"],
    ["data.csv", "a,b\n1,2", "table", undefined],
    ["data.tsv", "a\tb\n1\t2", "table", undefined],
    ["server.log", "INFO ready", "log", undefined],
    ["movie.srt", "1\n00:00:01,000 --> 00:00:02,000\nhello", "subtitle", undefined],
    ["logo.svg", "<svg></svg>", "svg", undefined],
    ["photo.png", "not actually read for ext classification", "image", undefined],
    ["song.mp3", "", "audio", undefined],
    ["clip.mp4", "", "video", undefined],
    ["font.woff2", "", "font", undefined],
    ["bundle.zip", "PK\u0003\u0004", "archive", undefined],
    ["setup.exe", "MZ\u0000\u0001", "binary", undefined],
  ])("识别 %s", (name, sample, view, language) => {
    const format = classifyLocalFilePreview(`D:/work/${name}`, Buffer.from(sample, "latin1"));
    expect(format.view).toBe(view);
    if (language) expect(format.language).toBe(language);
  });

  it("按内容魔数识别改了后缀的图片、PDF 和压缩包", () => {
    expect(classifyLocalFilePreview("D:/mystery.bin", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])).view).toBe("image");
    expect(classifyLocalFilePreview("D:/mystery.bin", Buffer.from("%PDF-1.7\n")).view).toBe("pdf");
    expect(classifyLocalFilePreview("D:/mystery.bin", Buffer.from("PK\u0003\u0004", "latin1")).view).toBe("archive");
  });
});

describe("文本编码识别", () => {
  it("严格 UTF-8 并剥掉 BOM", () => {
    const decoded = decodeTextBuffer(Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from("你好", "utf8")]));
    expect(decoded).toMatchObject({ ok: true, encoding: "utf-8", text: "你好" });
  });

  it("UTF-8 非法时回退 GB18030", () => {
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4]);
    expect(decodeTextBuffer(gbk)).toMatchObject({ ok: true, encoding: "gb18030", text: "中文测试" });
  });

  it("UTF-16LE BOM 不会被 NUL 误判成二进制", () => {
    const bytes = Buffer.from([0xff, 0xfe, 0x68, 0x00, 0x65, 0x00, 0x6c, 0x00, 0x6c, 0x00, 0x6f, 0x00]);
    expect(decodeTextBuffer(bytes)).toMatchObject({ ok: true, encoding: "utf-16le", text: "hello" });
  });

  it("截断在 UTF-8 多字节字符中间时安全丢掉残尾，不制造替换符", () => {
    const truncated = Buffer.from("你好世界", "utf8").subarray(0, 7);
    const decoded = decodeTextBuffer(truncated, { truncated: true });
    expect(decoded).toMatchObject({ ok: true, encoding: "utf-8", text: "你好" });
    expect(decoded.text).not.toContain("\uFFFD");
  });

  it("含 NUL 或大量控制字节的未知内容判为二进制", () => {
    expect(decodeTextBuffer(Buffer.from([0x4d, 0x5a, 0x00, 0x01, 0x02, 0x03]))).toMatchObject({ ok: false, encoding: "binary" });
  });

  it("GB18030 在截断边界恰好切坏尾字节时安全去掉残尾", () => {
    const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca]);
    expect(decodeTextBuffer(gbk, { truncated: true })).toMatchObject({ ok: true, encoding: "gb18030", text: "中文测" });
  });

  it("非法 UTF-8 且不是 GB18030 时回退 Windows-1252", () => {
    const western = Buffer.concat([Buffer.from("caf", "ascii"), Buffer.from([0xe9])]);
    expect(decodeTextBuffer(western)).toMatchObject({ ok: true, encoding: "windows-1252", text: "café" });
  });
});

describe("Markdown 安全阅读模式", () => {
  it("渲染标题、强调、列表、任务项、引用、代码块、表格与链接", () => {
    const html = renderMarkdownDocument([
      "# 标题",
      "",
      "正文 **粗体**、*斜体*、~~删除~~ 和 `inline`。",
      "",
      "- [x] 已完成",
      "- [ ] 待办",
      "",
      "> 引用",
      "",
      "```ts",
      "const a = 1;",
      "```",
      "",
      "| 名称 | 值 |",
      "| --- | ---: |",
      "| A | 1 |",
      "",
      "[Loopsoar](https://example.com/docs)",
    ].join("\n"));
    expect(html).toContain("<h1>标题</h1>");
    expect(html).toContain("<strong>粗体</strong>");
    expect(html).toContain("<em>斜体</em>");
    expect(html).toContain("<del>删除</del>");
    expect(html).toContain("<code>inline</code>");
    expect(html).toContain('type="checkbox"');
    expect(html).toContain("<blockquote>");
    expect(html).toContain("const");
    expect(html).toContain("<table>");
    expect(html).toContain('href="https://example.com/docs"');
  });

  it("原始 HTML 与危险链接均不可执行", () => {
    const html = renderMarkdownDocument('<script>alert("x")</script>\n\n[点我](javascript:alert(1))');
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain('href="javascript:');
  });
});

describe("CSV / TSV 审阅表格", () => {
  it("解析 RFC 风格引号、转义引号与单元格内换行", () => {
    const parsed = parseDelimitedText('姓名,备注\r\n"张,三","他说""好"""\r\n"李四","第一行\n第二行"\r\n', ",");
    expect(parsed.rows).toEqual([
      ["姓名", "备注"],
      ["张,三", '他说"好"'],
      ["李四", "第一行\n第二行"],
    ]);
  });

  it("CSV 生成真实表格而不是源码块", () => {
    const dir = tempDir();
    const file = path.join(dir, "data.csv");
    fs.writeFileSync(file, '姓名,备注\n"张,三","他说""好"""\n', "utf8");
    const result = prepareLocalFilePreview(path.join(dir, "data.csv"), { previewDir: path.join(dir, "preview") });
    expect(result.ok).toBe(true);
    const page = fs.readFileSync(result.url!, "utf8");
    expect(page).toContain("<table");
    expect(page).toContain("<th");
    expect(page).toContain("张,三");
    expect(page).toContain("他说&quot;好&quot;");
  });

  it("CSV 自动识别分号分隔符", () => {
    expect(detectDelimitedSeparator("名称;数值\nA;1\nB;2\n", ".csv")).toBe(";");
  });

  it("超大表格限制列数与行数，并给出截断提示", () => {
    const rows = Array.from({ length: 2_102 }, (_, rowIndex) =>
      Array.from({ length: 105 }, (_, columnIndex) => `${rowIndex}:${columnIndex}`),
    );
    const rendered = renderDelimitedTable(rows);
    expect(rendered.truncatedRows).toBe(true);
    expect(rendered.truncatedColumns).toBe(true);
    expect(rendered.html).toContain("2001");
    expect(rendered.html).not.toContain("2101:0");
    expect(rendered.html).not.toContain("0:104");
  });
});

describe("源码、结构化文本与未知文本", () => {
  it("JSON 有效时格式化并用源码行号展示", () => {
    const dir = tempDir();
    const file = path.join(dir, "config.json");
    fs.writeFileSync(file, '{"name":"loopsoar","nested":{"enabled":true}}');
    const page = fs.readFileSync(
      prepareLocalFilePreview(file, { previewDir: path.join(dir, "preview") }).url!,
      "utf8",
    );
    expect(page).toContain("JSON");
    expect(page).toContain("&quot;name&quot;");
    expect(page).toContain("&quot;loopsoar&quot;");
    expect(page).toContain('class="line-no"');
  });

  it("HTML 以安全源码模式审阅，不直接执行脚本", () => {
    const dir = tempDir();
    const file = path.join(dir, "page.html");
    fs.writeFileSync(file, '<script>globalThis.pwned=true</script><h1>hi</h1>');
    const page = fs.readFileSync(
      prepareLocalFilePreview(file, { previewDir: path.join(dir, "preview") }).url!,
      "utf8",
    );
    expect(page).toContain("&lt;script&gt;");
    expect(page).not.toContain("<script>globalThis.pwned");
  });

  it("未知后缀的纯文本走文档阅读排版，而不是代码块", () => {
    const dir = tempDir();
    const file = path.join(dir, "mystery.looptext");
    fs.writeFileSync(file, "第一段\n\n第二段", "utf8");
    const page = fs.readFileSync(
      prepareLocalFilePreview(file, { previewDir: path.join(dir, "preview") }).url!,
      "utf8",
    );
    expect(page).toContain('class="document-body"');
    expect(page).not.toContain("<pre>第一段");
  });

  it("扩展名被改掉的 PDF 仍复制到受控预览目录交给内置 PDF 查看器", () => {
    const dir = tempDir();
    const file = path.join(dir, "document.bin");
    fs.writeFileSync(file, "%PDF-1.7\n%%EOF\n");
    const result = prepareLocalFilePreview(file, { previewDir: path.join(dir, "preview") });
    expect(result).toMatchObject({ ok: true, category: "pdf" });
    expect(result.url).not.toBe(path.resolve(file));
    expect(result.url!.startsWith(path.join(dir, "preview", "assets"))).toBe(true);
    expect(result.url!.endsWith(".pdf")).toBe(true);
    expect(fs.existsSync(result.url!)).toBe(true);
  });
});

describe("SVG、媒体、字体与二进制", () => {
  it("SVG 直接引用受保护源文件显示，源码保持转义折叠", () => {
    const dir = tempDir();
    const file = path.join(dir, "logo.svg");
    fs.writeFileSync(file, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const result = prepareLocalFilePreview(file, { previewDir: path.join(dir, "preview") });
    const page = fs.readFileSync(result.url!, "utf8");
    expect(page).toContain("<img");
    expect(page).toContain(`src="${pathToFileURL(file).href}"`);
    expect(result.assets).toEqual([path.resolve(file)]);
    expect(page).toContain("&lt;script&gt;");
    expect(page).toContain("&lt;/script&gt;");
    expect(page).toContain("alert");
    expect(page).not.toContain("<svg xmlns");
  });

  it("音频与视频直接引用源文件并由原生控件流式播放", () => {
    const dir = tempDir();
    const audio = path.join(dir, "voice.mp3");
    const video = path.join(dir, "clip.mp4");
    fs.writeFileSync(audio, "ID3fake");
    fs.writeFileSync(video, "\u0000\u0000\u0000\u0018ftypmp42");
    const previewDir = path.join(dir, "preview");
    const audioResult = prepareLocalFilePreview(audio, { previewDir });
    const videoResult = prepareLocalFilePreview(video, { previewDir });
    const audioPage = fs.readFileSync(audioResult.url!, "utf8");
    const videoPage = fs.readFileSync(videoResult.url!, "utf8");
    expect(audioPage).toContain("<audio controls");
    expect(videoPage).toContain("<video controls");
    expect(audioPage).toContain(pathToFileURL(audio).href);
    expect(videoPage).toContain(pathToFileURL(video).href);
    expect(audioResult.assets).toEqual([path.resolve(audio)]);
    expect(videoResult.assets).toEqual([path.resolve(video)]);
    expect(fs.existsSync(path.join(previewDir, "assets"))).toBe(false);
  });

  it("同一媒体重复准备仍直接引用源文件，不在预览缓存复制副本", () => {
    const dir = tempDir();
    const audio = path.join(dir, "voice.mp3");
    fs.writeFileSync(audio, "ID3fake");
    const previewDir = path.join(dir, "preview");
    const first = prepareLocalFilePreview(audio, { previewDir });
    const second = prepareLocalFilePreview(audio, { previewDir });
    expect(second.url).toBe(first.url);
    expect(second.assets).toEqual([path.resolve(audio)]);
    expect(fs.existsSync(path.join(previewDir, "assets"))).toBe(false);
  });

  it("字体生成 @font-face 样张页并直接加载源字体", () => {
    const dir = tempDir();
    const file = path.join(dir, "demo.woff2");
    fs.writeFileSync(file, "wOF2fake");
    const previewDir = path.join(dir, "preview");
    const result = prepareLocalFilePreview(file, { previewDir });
    const page = fs.readFileSync(result.url!, "utf8");
    expect(page).toContain("@font-face");
    expect(page).toContain("LoopsoarPreviewFont");
    expect(page).toContain(pathToFileURL(file).href);
    expect(result.assets).toEqual([path.resolve(file)]);
    expect(fs.existsSync(path.join(previewDir, "assets"))).toBe(false);
  });

  it("超过原 2MB 上限的 SVG 仍显示完整图像，只截断源码详情", () => {
    const dir = tempDir();
    const file = path.join(dir, "large.svg");
    const padding = "x".repeat(2_200 * 1024);
    fs.writeFileSync(file, `<svg xmlns="http://www.w3.org/2000/svg"><desc>${padding}</desc></svg>`);
    const result = prepareLocalFilePreview(file, { previewDir: path.join(dir, "preview") });
    const page = fs.readFileSync(result.url!, "utf8");
    expect(page).toContain("<img");
    expect(page).toContain(`src="${pathToFileURL(file).href}"`);
    expect(page).toContain("源码仅显示前");
    expect(result.assets).toEqual([path.resolve(file)]);
  });

  it("未知二进制显示文件信息、魔数与十六进制摘要", () => {
    const page = renderBinaryPreviewPage({
      title: "blob.bin",
      file: "D:/work/blob.bin",
      size: 6,
      mtime: new Date("2026-01-02T03:04:05Z"),
      bytes: Buffer.from([0x4d, 0x5a, 0x00, 0x41, 0x42, 0xff]),
    });
    expect(page).toContain("无法在应用内预览");
    expect(page).toContain("00000000");
    expect(page).toContain("4D 5A 00 41 42 FF");
    expect(page).toContain("MZ.AB.");
  });

  it("压缩包给明确暂缓说明，不伪装成可解包预览", () => {
    const dir = tempDir();
    const file = path.join(dir, "bundle.zip");
    fs.writeFileSync(file, "PK\u0003\u0004", "latin1");
    const page = fs.readFileSync(
      prepareLocalFilePreview(file, { previewDir: path.join(dir, "preview") }).url!,
      "utf8",
    );
    expect(page).toContain("压缩包");
    expect(page).toContain("暂");
    expect(page).not.toContain("00000000");
  });
});

describe("截断与缓存", () => {
  it("超长文本安全截断，并在页面中标明真实编码与文件总大小", () => {
    const dir = tempDir();
    const file = path.join(dir, "huge.md");
    fs.writeFileSync(file, `# 标题\n\n${"内容".repeat(200 * 1024)}`, "utf8");
    const previewDir = path.join(dir, "preview");
    const page = fs.readFileSync(prepareLocalFilePreview(file, { previewDir }).url!, "utf8");
    expect(page).toContain("已截断");
    expect(page).toContain("UTF-8");
    expect(page).not.toContain("\uFFFD");
  });
});
