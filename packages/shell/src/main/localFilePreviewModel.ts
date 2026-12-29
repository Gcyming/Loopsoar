/**
 * 本地文件预览的分类与文本解码内核。
 *
 * 这里只做不需要 Electron/DOM 的纯判断：扩展名与魔数分类、编码识别、二进制探测。
 * 具体 HTML 生成放在渲染模块，入口负责文件 IO 与缓存，便于单测覆盖全部后缀。
 */
import path from "node:path";
import { TextDecoder } from "node:util";
import { IMAGE_MIME } from "./imageRead.js";

export type LocalPreviewView =
  | "markdown"
  | "document"
  | "code"
  | "table"
  | "log"
  | "subtitle"
  | "image"
  | "svg"
  | "pdf"
  | "audio"
  | "video"
  | "font"
  | "binary"
  | "archive";

export type LocalPreviewEncoding = "utf-8" | "gb18030" | "utf-16le" | "utf-16be" | "windows-1252" | "binary";

export interface LocalPreviewFormat {
  view: LocalPreviewView;
  label: string;
  mime: string;
  isText: boolean;
  language?: string;
}

export interface DecodedPreviewText {
  ok: boolean;
  encoding: LocalPreviewEncoding;
  text: string;
}

export const LOCAL_PREVIEW_TEXT_MAX_BYTES = 512 * 1024;
export const LOCAL_PREVIEW_TABLE_MAX_ROWS = 2_000;
export const LOCAL_PREVIEW_TABLE_MAX_COLUMNS = 100;

const RASTER_MIME: Record<string, string> = {
  ...IMAGE_MIME,
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".apng": "image/apng",
};

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".mdown", ".mkd", ".mkdn"]);

const DOCUMENT_EXTENSIONS = new Set([
  ".txt",
  ".text",
  ".rst",
  ".rest",
  ".adoc",
  ".asciidoc",
  ".org",
  ".nfo",
  ".me",
  ".license",
  ".copying",
  ".notice",
  ".authors",
  ".contributors",
  ".changelog",
  ".install",
  ".news",
  ".readme",
  ".todo",
  ".ics",
  ".vcf",
  ".eml",
  ".mbox",
]);

const TABLE_EXTENSIONS = new Set([".csv", ".tsv", ".tab"]);
const LOG_EXTENSIONS = new Set([".log", ".out", ".err", ".trace"]);
const SUBTITLE_EXTENSIONS = new Set([".srt", ".vtt", ".ass", ".ssa", ".sbv", ".sub"]);

const ARCHIVE_EXTENSIONS = new Set([
  ".zip",
  ".zipx",
  ".rar",
  ".7z",
  ".tar",
  ".gz",
  ".tgz",
  ".bz2",
  ".tbz2",
  ".xz",
  ".txz",
  ".zst",
  ".lz4",
  ".cab",
  ".iso",
  ".dmg",
  ".jar",
  ".war",
  ".ear",
  ".apk",
  ".aab",
  ".apks",
  ".xapk",
  ".ipa",
  ".deb",
  ".rpm",
  ".nupkg",
  ".vsix",
  ".whl",
  ".egg",
  ".xpi",
  ".crx",
  ".pak",
  ".arj",
  ".lzh",
  ".sit",
  ".sitx",
]);

const BINARY_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".msi",
  ".com",
  ".sys",
  ".drv",
  ".ocx",
  ".cpl",
  ".scr",
  ".so",
  ".dylib",
  ".o",
  ".obj",
  ".a",
  ".lib",
  ".class",
  ".pyc",
  ".pyo",
  ".pyd",
  ".wasm",
  ".bin",
  ".dat",
  ".db",
  ".sqlite",
  ".sqlite3",
  ".mdb",
  ".accdb",
  ".dbf",
  ".parquet",
  ".avro",
  ".orc",
  ".pkl",
  ".pickle",
  ".npy",
  ".mat",
  ".h5",
  ".hdf5",
  ".sav",
  ".dta",
  ".rds",
  ".rdata",
  ".pdb",
  ".lnk",
  ".swf",
  ".psd",
  ".xcf",
  ".raw",
  ".dng",
  ".tif",
  ".tiff",
  ".heic",
  ".heif",
  ".jxl",
  ".jp2",
  ".icns",
  ".torrent",
  ".pak",
]);

const AUDIO_EXTENSIONS: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".wave": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".opus": "audio/opus",
  ".weba": "audio/webm",
  ".aiff": "audio/aiff",
  ".aif": "audio/aiff",
};

const VIDEO_EXTENSIONS: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".ogv": "video/ogg",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".avi": "video/x-msvideo",
};

const FONT_EXTENSIONS: Record<string, string> = {
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".eot": "application/vnd.ms-fontobject",
  ".ttc": "font/collection",
};

const CODE_FORMATS: Record<string, { language: string; label?: string; mime?: string }> = {};

function registerCode(
  extensions: string[],
  language: string,
  label: string,
  mime = "text/plain",
): void {
  for (const extension of extensions) {
    CODE_FORMATS[`.${extension}`] = { language, label, mime };
  }
}

registerCode(["ts", "mts", "cts"], "typescript", "TypeScript 源码", "text/typescript");
registerCode(["tsx"], "tsx", "TSX 源码", "text/typescript");
registerCode(["js", "mjs", "cjs"], "javascript", "JavaScript 源码", "text/javascript");
registerCode(["jsx"], "jsx", "JSX 源码", "text/javascript");
registerCode(["py", "pyw", "pyi"], "python", "Python 源码", "text/x-python");
registerCode(["c", "h"], "c", "C 源码");
registerCode(["cc", "cpp", "cxx", "hh", "hpp", "hxx"], "cpp", "C++ 源码");
registerCode(["cs", "csx"], "csharp", "C# 源码");
registerCode(["java"], "java", "Java 源码");
registerCode(["kt", "kts"], "kotlin", "Kotlin 源码");
registerCode(["scala", "sc"], "scala", "Scala 源码");
registerCode(["groovy", "gradle"], "groovy", "Groovy / Gradle 源码");
registerCode(["go"], "go", "Go 源码");
registerCode(["rs"], "rust", "Rust 源码");
registerCode(["rb", "rake", "gemspec"], "ruby", "Ruby 源码");
registerCode(["php", "phtml"], "php", "PHP 源码");
registerCode(["swift"], "swift", "Swift 源码");
registerCode(["dart"], "dart", "Dart 源码");
registerCode(["lua"], "lua", "Lua 源码");
registerCode(["pl", "pm"], "perl", "Perl 源码");
registerCode(["r"], "r", "R 源码");
registerCode(["jl"], "julia", "Julia 源码");
registerCode(["hs", "lhs"], "haskell", "Haskell 源码");
registerCode(["ex", "exs"], "elixir", "Elixir 源码");
registerCode(["erl", "hrl"], "erlang", "Erlang 源码");
registerCode(["clj", "cljs", "cljc", "edn"], "clojure", "Clojure 源码");
registerCode(["fs", "fsi", "fsx"], "fsharp", "F# 源码");
registerCode(["vb", "vbs", "bas"], "visualbasic", "Visual Basic 源码");
registerCode(["m", "mm"], "objectivec", "Objective-C 源码");
registerCode(["zig"], "zig", "Zig 源码");
registerCode(["nim"], "nim", "Nim 源码");
registerCode(["cr"], "crystal", "Crystal 源码");
registerCode(["f", "f90", "f95", "f03", "f08"], "fortran", "Fortran 源码");
registerCode(["asm", "s"], "assembly", "汇编源码");
registerCode(["sh", "bash", "zsh", "fish", "ksh"], "shell", "Shell 脚本");
registerCode(["ps1", "psm1", "psd1"], "powershell", "PowerShell 脚本");
registerCode(["bat", "cmd"], "batch", "批处理脚本");
registerCode(["sql"], "sql", "SQL 脚本");
registerCode(["graphql", "gql"], "graphql", "GraphQL 文档");
registerCode(["proto"], "protobuf", "Protocol Buffers");
registerCode(["thrift"], "thrift", "Thrift IDL");
registerCode(["tf", "tfvars", "hcl"], "hcl", "Terraform / HCL");
registerCode(["nix"], "nix", "Nix 表达式");
registerCode(["sol"], "solidity", "Solidity 源码");
registerCode(["cmake"], "cmake", "CMake 配置");
registerCode(["mk", "mak"], "makefile", "Makefile");
registerCode(["diff", "patch"], "diff", "补丁文件");
registerCode(["tex", "latex", "bib"], "latex", "LaTeX 源码");
registerCode(["http"], "http", "HTTP 请求文件");
registerCode(["nginx"], "nginx", "Nginx 配置");
registerCode(["mdx"], "mdx", "MDX 文档");
registerCode(["vue"], "vue", "Vue 单文件组件");
registerCode(["svelte"], "svelte", "Svelte 组件");
registerCode(["astro"], "astro", "Astro 组件");
registerCode(["ejs", "hbs", "handlebars", "mustache", "pug", "jade"], "html", "模板文件");
registerCode(["css"], "css", "CSS 样式", "text/css");
registerCode(["scss"], "scss", "SCSS 样式", "text/x-scss");
registerCode(["sass"], "sass", "Sass 样式", "text/x-sass");
registerCode(["less"], "less", "Less 样式", "text/x-less");
registerCode(["styl", "stylus"], "stylus", "Stylus 样式");
registerCode(["html", "htm", "xhtml"], "html", "HTML 源码", "text/html");
registerCode(["xml", "xsd", "xsl", "xslt", "plist", "xaml", "csproj", "vbproj", "fsproj", "vcxproj", "props", "targets", "nuspec", "resx", "config"], "xml", "XML 文档", "application/xml");
registerCode(["json", "jsonc", "json5", "geojson", "webmanifest", "har", "map", "tsbuildinfo"], "json", "JSON 数据", "application/json");
registerCode(["jsonl", "ndjson"], "jsonl", "JSON Lines 数据", "application/x-ndjson");
registerCode(["yaml", "yml"], "yaml", "YAML 配置", "application/yaml");
registerCode(["toml"], "toml", "TOML 配置", "application/toml");
registerCode(["ini", "cfg", "conf", "properties", "prefs"], "ini", "配置文件");
registerCode(["env"], "dotenv", ".env 配置");
registerCode(["dockerignore"], "gitignore", "Docker 忽略规则");
registerCode(["gitignore", "gitattributes", "gitmodules"], "gitignore", "Git 配置");
registerCode(["npmrc", "yarnrc", "editorconfig"], "ini", "开发工具配置");
registerCode(["lock"], "yaml", "锁文件");
registerCode(["yarn"], "yaml", "Yarn 锁文件");

const SPECIAL_CODE_FILES: Record<string, { language: string; label: string }> = {
  dockerfile: { language: "dockerfile", label: "Dockerfile" },
  containerfile: { language: "dockerfile", label: "Containerfile" },
  makefile: { language: "makefile", label: "Makefile" },
  gnumakefile: { language: "makefile", label: "Makefile" },
  cmakelists: { language: "cmake", label: "CMakeLists.txt" },
  "cmakelists.txt": { language: "cmake", label: "CMakeLists.txt" },
  ".gitignore": { language: "gitignore", label: "Git 忽略规则" },
  ".gitattributes": { language: "gitignore", label: "Git 属性配置" },
  ".gitmodules": { language: "ini", label: "Git 子模块配置" },
  ".dockerignore": { language: "gitignore", label: "Docker 忽略规则" },
  ".npmrc": { language: "ini", label: "npm 配置" },
  ".yarnrc": { language: "yaml", label: "Yarn 配置" },
  ".editorconfig": { language: "ini", label: "EditorConfig" },
  ".eslintrc": { language: "json", label: "ESLint 配置" },
  ".prettierrc": { language: "json", label: "Prettier 配置" },
  ".babelrc": { language: "json", label: "Babel 配置" },
  ".stylelintrc": { language: "json", label: "Stylelint 配置" },
};

const DOCUMENT_BASENAMES = [
  "license",
  "licence",
  "copying",
  "notice",
  "readme",
  "changelog",
  "changes",
  "authors",
  "contributors",
  "install",
  "news",
  "todo",
  "version",
];

function binarySignature(buffer: Buffer, bytes: number[]): boolean {
  if (buffer.length < bytes.length) return false;
  for (let index = 0; index < bytes.length; index += 1) {
    if (buffer[index] !== bytes[index]) return false;
  }
  return true;
}

function asciiAt(buffer: Buffer, offset: number, text: string): boolean {
  if (buffer.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (buffer[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

function isZipMagic(buffer: Buffer): boolean {
  return (
    binarySignature(buffer, [0x50, 0x4b, 0x03, 0x04]) ||
    binarySignature(buffer, [0x50, 0x4b, 0x05, 0x06]) ||
    binarySignature(buffer, [0x50, 0x4b, 0x07, 0x08])
  );
}

function isRarMagic(buffer: Buffer): boolean {
  return binarySignature(buffer, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]);
}

function is7zMagic(buffer: Buffer): boolean {
  return binarySignature(buffer, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);
}

function isArchiveMagic(buffer: Buffer): boolean {
  if (isZipMagic(buffer) || isRarMagic(buffer) || is7zMagic(buffer)) return true;
  if (binarySignature(buffer, [0x1f, 0x8b])) return true;
  if (asciiAt(buffer, 0, "BZh") || binarySignature(buffer, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return true;
  if (binarySignature(buffer, [0x28, 0xb5, 0x2f, 0xfd])) return true;
  if (asciiAt(buffer, 0, "MSCF")) return true;
  if (buffer.length >= 512 && buffer.subarray(257, 262).toString("latin1") === "ustar") return true;
  return false;
}

function rasterFormatForMagic(buffer: Buffer): LocalPreviewFormat | null {
  if (binarySignature(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { view: "image", label: "PNG 图片", mime: "image/png", isText: false };
  }
  if (binarySignature(buffer, [0xff, 0xd8, 0xff])) {
    return { view: "image", label: "JPEG 图片", mime: "image/jpeg", isText: false };
  }
  if (asciiAt(buffer, 0, "GIF87a") || asciiAt(buffer, 0, "GIF89a")) {
    return { view: "image", label: "GIF 图片", mime: "image/gif", isText: false };
  }
  if (asciiAt(buffer, 0, "RIFF") && asciiAt(buffer, 8, "WEBP")) {
    return { view: "image", label: "WebP 图片", mime: "image/webp", isText: false };
  }
  if (asciiAt(buffer, 0, "BM")) {
    return { view: "image", label: "BMP 图片", mime: "image/bmp", isText: false };
  }
  if (binarySignature(buffer, [0x00, 0x00, 0x01, 0x00])) {
    return { view: "image", label: "ICO 图标", mime: "image/x-icon", isText: false };
  }
  if (buffer.length >= 12 && asciiAt(buffer, 4, "ftyp") && (asciiAt(buffer, 8, "avif") || asciiAt(buffer, 8, "avis"))) {
    return { view: "image", label: "AVIF 图片", mime: "image/avif", isText: false };
  }
  return null;
}

function mediaFormatForMagic(buffer: Buffer): LocalPreviewFormat | null {
  if (asciiAt(buffer, 0, "RIFF") && asciiAt(buffer, 8, "WAVE")) {
    return { view: "audio", label: "WAV 音频", mime: "audio/wav", isText: false };
  }
  if (asciiAt(buffer, 0, "RIFF") && asciiAt(buffer, 8, "AVI")) {
    return { view: "video", label: "AVI 视频", mime: "video/x-msvideo", isText: false };
  }
  if (asciiAt(buffer, 0, "fLaC")) {
    return { view: "audio", label: "FLAC 音频", mime: "audio/flac", isText: false };
  }
  if (asciiAt(buffer, 0, "OggS")) {
    return { view: "audio", label: "Ogg 媒体", mime: "audio/ogg", isText: false };
  }
  if (asciiAt(buffer, 0, "ID3") || (buffer.length >= 2 && buffer[0] === 0xff && (buffer[1]! & 0xe0) === 0xe0)) {
    return { view: "audio", label: "MP3 音频", mime: "audio/mpeg", isText: false };
  }
  if (binarySignature(buffer, [0x1a, 0x45, 0xdf, 0xa3])) {
    return { view: "video", label: "Matroska / WebM 视频", mime: "video/webm", isText: false };
  }
  if (buffer.length >= 12 && asciiAt(buffer, 4, "ftyp")) {
    const brand = buffer.subarray(8, 12).toString("latin1").toLowerCase();
    if (brand.startsWith("m4a")) return { view: "audio", label: "M4A 音频", mime: "audio/mp4", isText: false };
    if (brand.startsWith("qt")) return { view: "video", label: "QuickTime 视频", mime: "video/quicktime", isText: false };
    return { view: "video", label: "MP4 视频", mime: "video/mp4", isText: false };
  }
  if (asciiAt(buffer, 0, "wOFF")) return { view: "font", label: "WOFF 字体", mime: "font/woff", isText: false };
  if (asciiAt(buffer, 0, "wOF2")) return { view: "font", label: "WOFF2 字体", mime: "font/woff2", isText: false };
  if (asciiAt(buffer, 0, "OTTO")) return { view: "font", label: "OpenType 字体", mime: "font/otf", isText: false };
  if (binarySignature(buffer, [0x00, 0x01, 0x00, 0x00]) || asciiAt(buffer, 0, "true") || asciiAt(buffer, 0, "ttcf")) {
    return { view: "font", label: "TrueType 字体", mime: "font/ttf", isText: false };
  }
  return null;
}

function sniffFormat(buffer: Buffer): LocalPreviewFormat | null {
  if (isArchiveMagic(buffer)) {
    return { view: "archive", label: "压缩包 / 容器归档", mime: "application/octet-stream", isText: false };
  }
  if (asciiAt(buffer, 0, "%PDF-")) {
    return { view: "pdf", label: "PDF 文档", mime: "application/pdf", isText: false };
  }
  return rasterFormatForMagic(buffer) ?? mediaFormatForMagic(buffer);
}

function isDocumentBaseName(base: string): boolean {
  const normalized = base.toLowerCase();
  return DOCUMENT_BASENAMES.some((name) => normalized === name || normalized.startsWith(`${name}-`) || normalized.startsWith(`${name}_`));
}

function codeFormat(fileExtension: string, language: string, label: string, mime?: string): LocalPreviewFormat {
  return {
    view: "code",
    label,
    mime: mime ?? "text/plain",
    isText: true,
    language,
  };
}

/** 根据文件名+文件头样本选择审阅方式；未知后缀只要有可解码文本就回退成文档。 */
export function classifyLocalFilePreview(file: string, sample: Buffer): LocalPreviewFormat {
  const base = path.basename(String(file ?? "")).toLowerCase();
  const extension = path.extname(base);

  const special = SPECIAL_CODE_FILES[base];
  if (special) return codeFormat(extension, special.language, special.label);

  if (base === ".env" || base.startsWith(".env.")) {
    return codeFormat(extension, "dotenv", ".env 配置");
  }

  const rasterMime = RASTER_MIME[extension];
  if (rasterMime) {
    return { view: "image", label: `${rasterMime.includes("svg") ? "SVG" : "图片"}`, mime: rasterMime, isText: false };
  }
  if (extension === ".svg") {
    return { view: "svg", label: "SVG 矢量图", mime: "image/svg+xml", isText: true };
  }
  if (extension === ".pdf") {
    return { view: "pdf", label: "PDF 文档", mime: "application/pdf", isText: false };
  }
  if (ARCHIVE_EXTENSIONS.has(extension)) {
    return { view: "archive", label: "压缩包 / 容器归档", mime: "application/octet-stream", isText: false };
  }

  const audioMime = AUDIO_EXTENSIONS[extension];
  if (audioMime) return { view: "audio", label: "音频", mime: audioMime, isText: false };
  const videoMime = VIDEO_EXTENSIONS[extension];
  if (videoMime) return { view: "video", label: "视频", mime: videoMime, isText: false };
  const fontMime = FONT_EXTENSIONS[extension];
  if (fontMime) return { view: "font", label: "字体文件", mime: fontMime, isText: false };

  // 改后缀的常见二进制文件按内容魔数识别（例如 .bin 实际是图片/PDF/ZIP）。
  const sniffed = sniffFormat(sample);
  if (sniffed) return sniffed;

  if (BINARY_EXTENSIONS.has(extension)) {
    return { view: "binary", label: "二进制文件", mime: "application/octet-stream", isText: false };
  }

  // 已知文本后缀也可能被随意改名成二进制；在进入专用文本渲染前再兜底一次。
  if (!decodeTextBuffer(sample).ok) {
    return { view: "binary", label: "二进制文件", mime: "application/octet-stream", isText: false };
  }

  if (MARKDOWN_EXTENSIONS.has(extension)) {
    return { view: "markdown", label: "Markdown 文档", mime: "text/markdown", isText: true };
  }
  if (TABLE_EXTENSIONS.has(extension)) {
    return { view: "table", label: "分隔符数据表", mime: extension === ".csv" ? "text/csv" : "text/tab-separated-values", isText: true };
  }
  if (LOG_EXTENSIONS.has(extension)) {
    return { view: "log", label: "日志文件", mime: "text/plain", isText: true };
  }
  if (SUBTITLE_EXTENSIONS.has(extension)) {
    return { view: "subtitle", label: "字幕文件", mime: "text/vtt", isText: true };
  }
  if (DOCUMENT_EXTENSIONS.has(extension) || (!extension && isDocumentBaseName(base))) {
    return { view: "document", label: "文本文档", mime: "text/plain", isText: true };
  }

  const code = CODE_FORMATS[extension];
  if (code) return codeFormat(extension, code.language, code.label ?? "源码", code.mime);

  const decoded = decodeTextBuffer(sample);
  if (decoded.ok) return { view: "document", label: "文本文档", mime: "text/plain", isText: true };
  return { view: "binary", label: "二进制文件", mime: "application/octet-stream", isText: false };
}

function strictDecode(buffer: Buffer, encoding: string, fatal = true): string | null {
  try {
    return new TextDecoder(encoding, { fatal }).decode(buffer);
  } catch {
    return null;
  }
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function controlByteCount(buffer: Buffer): number {
  let count = 0;
  for (const byte of buffer) {
    if (byte === 0) return Number.MAX_SAFE_INTEGER;
    if ((byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d && byte !== 0x1b) || byte === 0x7f) {
      count += 1;
    }
  }
  return count;
}

function looksBinaryBytes(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  const controls = controlByteCount(buffer);
  return controls > Math.max(1, Math.floor(buffer.length * 0.02));
}

function looksUtf16WithoutBom(buffer: Buffer): "utf-16le" | "utf-16be" | null {
  if (buffer.length < 8 || buffer.length % 2 !== 0) return null;
  const pairs = Math.floor(buffer.length / 2);
  let zeroOdd = 0;
  let zeroEven = 0;
  let printableEven = 0;
  let printableOdd = 0;
  for (let index = 0; index < pairs; index += 1) {
    const left = buffer[index * 2]!;
    const right = buffer[index * 2 + 1]!;
    if (right === 0) zeroOdd += 1;
    if (left === 0) zeroEven += 1;
    if (left >= 0x20 && left <= 0x7e) printableEven += 1;
    if (right >= 0x20 && right <= 0x7e) printableOdd += 1;
  }
  if (zeroOdd / pairs >= 0.4 && printableEven / pairs >= 0.4) return "utf-16le";
  if (zeroEven / pairs >= 0.4 && printableOdd / pairs >= 0.4) return "utf-16be";
  return null;
}

function decodedTextLooksBinary(text: string): boolean {
  if (!text) return false;
  let bad = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (
      code === 0xfffd ||
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0c && code !== 0x0d && code !== 0x1b) ||
      (code >= 0x7f && code <= 0x9f)
    ) {
      bad += 1;
    }
  }
  return bad > Math.max(1, Math.floor(text.length * 0.01));
}

function trimUtf8Tail(buffer: Buffer): Buffer | null {
  for (let trim = 1; trim <= 3 && trim < buffer.length; trim += 1) {
    const candidate = buffer.subarray(0, buffer.length - trim);
    if (strictDecode(candidate, "utf-8", true) !== null) return candidate;
  }
  return null;
}

function decodeUtf16(buffer: Buffer, encoding: "utf-16le" | "utf-16be", offset: number): DecodedPreviewText | null {
  const evenLength = buffer.length - offset - ((buffer.length - offset) % 2);
  if (evenLength < 0) return null;
  const text = strictDecode(buffer.subarray(offset, offset + evenLength), encoding, true);
  if (text === null) return null;
  const clean = stripBom(text);
  if (decodedTextLooksBinary(clean)) return null;
  return { ok: true, encoding, text: clean };
}

/**
 * 宽容但可验证的文本解码：
 * BOM/UTF-16 → 严格 UTF-8 → 截断 UTF-8 安全去尾 → GB18030 → Windows-1252。
 * 任何候选若仍带明显控制符，就按二进制处理，不让乱码冒充文本。
 */
export function decodeTextBuffer(buffer: Buffer, options: { truncated?: boolean } = {}): DecodedPreviewText {
  if (binarySignature(buffer, [0xef, 0xbb, 0xbf])) {
    const text = strictDecode(buffer.subarray(3), "utf-8", true);
    if (text !== null) {
      const clean = stripBom(text);
      if (!decodedTextLooksBinary(clean)) return { ok: true, encoding: "utf-8", text: clean };
    }
  }
  if (binarySignature(buffer, [0xff, 0xfe])) {
    const decoded = decodeUtf16(buffer, "utf-16le", 2);
    if (decoded) return decoded;
    return { ok: false, encoding: "binary", text: "" };
  }
  if (binarySignature(buffer, [0xfe, 0xff])) {
    const decoded = decodeUtf16(buffer, "utf-16be", 2);
    if (decoded) return decoded;
    return { ok: false, encoding: "binary", text: "" };
  }

  const utf16Guess = looksUtf16WithoutBom(buffer);
  if (utf16Guess) {
    const decoded = decodeUtf16(buffer, utf16Guess, 0);
    if (decoded) return decoded;
  }

  if (looksBinaryBytes(buffer)) return { ok: false, encoding: "binary", text: "" };

  const utf8 = strictDecode(buffer, "utf-8", true);
  if (utf8 !== null) {
    const clean = stripBom(utf8);
    if (!decodedTextLooksBinary(clean)) return { ok: true, encoding: "utf-8", text: clean };
  }

  if (options.truncated) {
    const safe = trimUtf8Tail(buffer);
    if (safe) {
      const text = strictDecode(safe, "utf-8", true);
      if (text !== null && !decodedTextLooksBinary(text)) return { ok: true, encoding: "utf-8", text: stripBom(text) };
    }
  }

  let gb = strictDecode(buffer, "gb18030", true);
  if (gb === null && options.truncated) {
    for (let trim = 1; trim <= 3 && trim < buffer.length; trim += 1) {
      const candidate = strictDecode(buffer.subarray(0, buffer.length - trim), "gb18030", true);
      if (candidate !== null) {
        gb = candidate;
        break;
      }
    }
  }
  if (gb !== null && !decodedTextLooksBinary(gb)) {
    return { ok: true, encoding: "gb18030", text: gb };
  }

  const windows = strictDecode(buffer, "windows-1252", false);
  if (windows !== null && !decodedTextLooksBinary(windows)) {
    return { ok: true, encoding: "windows-1252", text: windows };
  }

  return { ok: false, encoding: "binary", text: "" };
}

/** 二进制信息页上的魔数说明（只用于展示，不参与安全决策）。 */
export function detectKnownMagicLabel(sample: Buffer): string {
  if (isZipMagic(sample)) return "ZIP 容器";
  if (isRarMagic(sample)) return "RAR 压缩包";
  if (is7zMagic(sample)) return "7-Zip 压缩包";
  if (binarySignature(sample, [0x1f, 0x8b])) return "GZip 压缩流";
  if (asciiAt(sample, 0, "BZh")) return "BZip2 压缩流";
  if (binarySignature(sample, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return "XZ 压缩流";
  if (binarySignature(sample, [0x28, 0xb5, 0x2f, 0xfd])) return "Zstandard 压缩流";
  if (asciiAt(sample, 0, "%PDF-")) return "PDF 文档";
  const raster = rasterFormatForMagic(sample);
  if (raster) return raster.label;
  const media = mediaFormatForMagic(sample);
  if (media) return media.label;
  if (binarySignature(sample, [0x7f, 0x45, 0x4c, 0x46])) return "ELF 可执行文件 / 共享库";
  if (binarySignature(sample, [0x4d, 0x5a])) return "Windows PE 可执行文件 / DLL";
  if (binarySignature(sample, [0xca, 0xfe, 0xba, 0xbe])) return "Java Class / Mach-O 二进制";
  if (binarySignature(sample, [0xcf, 0xfa, 0xed, 0xfe])) return "Mach-O 二进制";
  if (asciiAt(sample, 0, "SQLite format 3")) return "SQLite 数据库";
  if (binarySignature(sample, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return "OLE 复合文档";
  return "";
}

/** 1024 进制的人类可读大小（预览页公共格式）。 */
export function formatBytes(bytes: number): string {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${value} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let size = value / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size.toFixed(size >= 10 ? 0 : 1)} ${units[unit]}`;
}

/** 预览内容进入 HTML 前的统一转义；任何文件内容都不得原样拼入页面。 */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);
}
