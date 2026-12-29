/**
 * 产物文件类型 → 专用图标与识别色。
 * 图标资产从用户提供的 Loopsoar icon 目录复制进 public/icons，不依赖系统关联。
 */
export interface FileIconSpec {
  icon: string;
  color: string;
  kind: string;
}

const TEXT: FileIconSpec = { icon: "file-text", color: "#aeb7c4", kind: "text" };
const CODE: FileIconSpec = { icon: "file-code", color: "#d6b35f", kind: "data" };
const TS: FileIconSpec = { icon: "file-ts", color: "#5aa8e6", kind: "typescript" };
const NODE: FileIconSpec = { icon: "file-node", color: "#77c779", kind: "node" };
const REACT: FileIconSpec = { icon: "file-react", color: "#61dafb", kind: "react" };
const PYTHON: FileIconSpec = { icon: "file-python", color: "#63a9e8", kind: "python" };
const CSS: FileIconSpec = { icon: "file-css", color: "#72a7ff", kind: "css" };
const MARKUP: FileIconSpec = { icon: "file-code", color: "#e58a54", kind: "markup" };
const SHELL: FileIconSpec = { icon: "terminal", color: "#c49cff", kind: "shell" };
const EXCEL: FileIconSpec = { icon: "file-excel", color: "#3fc17f", kind: "excel" };
const WORD: FileIconSpec = { icon: "file-word", color: "#65a4ef", kind: "word" };
const PPT: FileIconSpec = { icon: "file-ppt", color: "#ed7257", kind: "ppt" };
const PDF: FileIconSpec = { icon: "file-pdf", color: "#e1646d", kind: "pdf" };
const IMAGE: FileIconSpec = { icon: "file-image", color: "#9ac5f4", kind: "image" };
const GIT: FileIconSpec = { icon: "file-git", color: "#f08c5b", kind: "git" };

/** 根据完整路径与文件名选择图标；未知类型退回文本文件图标。 */
export function fileIconForPath(filePath: string): FileIconSpec {
  const clean = String(filePath ?? "").replace(/\\/g, "/");
  const base = (clean.split("/").pop() ?? clean).toLowerCase();
  if (!base) return TEXT;
  if (
    base === "package.json" ||
    base === "package-lock.json" ||
    base === "pnpm-lock.yaml" ||
    base === "yarn.lock" ||
    base === "bun.lockb"
  ) return NODE;
  if (base === ".gitignore" || base === ".gitattributes" || base === ".gitmodules") return GIT;
  if (base.startsWith("tsconfig") && base.endsWith(".json")) return TS;
  if (base === "dockerfile" || base === "makefile") return CODE;
  const dot = base.lastIndexOf(".");
  const ext = dot >= 0 ? base.slice(dot + 1) : "";
  if (ext === "tsx" || ext === "jsx") return REACT;
  if (ext === "ts" || ext === "mts" || ext === "cts") return TS;
  if (ext === "js" || ext === "mjs" || ext === "cjs") return NODE;
  if (ext === "py" || ext === "pyw") return PYTHON;
  if (ext === "css" || ext === "scss" || ext === "sass" || ext === "less") return CSS;
  if (ext === "html" || ext === "htm" || ext === "xml" || ext === "vue" || ext === "svelte") return MARKUP;
  if (
    ext === "json" ||
    ext === "jsonc" ||
    ext === "yaml" ||
    ext === "yml" ||
    ext === "toml" ||
    ext === "ini"
  ) return CODE;
  if (ext === "ps1" || ext === "bat" || ext === "cmd" || ext === "sh" || ext === "bash" || ext === "zsh") return SHELL;
  if (ext === "xlsx" || ext === "xls" || ext === "csv") return EXCEL;
  if (ext === "docx" || ext === "doc") return WORD;
  if (ext === "pptx" || ext === "ppt") return PPT;
  if (ext === "pdf") return PDF;
  if (ext === "png" || ext === "jpg" || ext === "jpeg" || ext === "gif" || ext === "webp" || ext === "svg") return IMAGE;
  if (ext === "md" || ext === "mdx" || ext === "txt" || ext === "log") return TEXT;
  if (["c", "cc", "cpp", "cxx", "h", "hpp", "java", "go", "rs", "rb", "php", "sql", "graphql"].includes(ext)) return CODE;
  return TEXT;
}
