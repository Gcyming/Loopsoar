/**
 * 源码审阅和表格解析：轻量语法着色与 RFC 风格 CSV/TSV 读写展示。
 *
 * 着色器逐字符扫描并在每个片段生成前转义，不使用会跨全文回溯的大正则；
 * 即使文件包含 `<script>` 或畸形引号，输出也只会是文本/结构，不会成为可执行 HTML。
 */
import {
  escapeHtml,
  LOCAL_PREVIEW_TABLE_MAX_COLUMNS,
  LOCAL_PREVIEW_TABLE_MAX_ROWS,
} from "./localFilePreviewModel.js";

const KEYWORDS = new Set([
  "abstract", "alias", "and", "any", "as", "assert", "async", "await", "auto",
  "become", "bool", "boolean", "break", "byte", "case", "catch", "chan", "char",
  "class", "const", "constructor", "continue", "crate", "debugger", "decimal",
  "declare", "default", "defer", "def", "del", "delegate", "delete", "do", "double",
  "dyn", "elif", "else", "elseif", "end", "enum", "event", "except", "explicit",
  "export", "extends", "extern", "false", "final", "finally", "fixed", "float",
  "fn", "for", "foreach", "from", "func", "function", "get", "global", "go", "goto",
  "if", "impl", "implements", "import", "in", "include", "inline", "instanceof",
  "int", "interface", "internal", "is", "lambda", "let", "lock", "long", "loop",
  "macro", "match", "mod", "module", "mut", "namespace", "native", "new", "nil",
  "none", "nonlocal", "not", "null", "object", "of", "operator", "or", "out",
  "override", "package", "params", "pass", "private", "protected", "pub", "public",
  "raise", "range", "readonly", "record", "ref", "register", "repeat", "require",
  "return", "sealed", "select", "self", "set", "short", "sizeof", "static", "struct",
  "super", "switch", "synchronized", "template", "then", "this", "throw", "throws",
  "trait", "transient", "true", "try", "type", "typedef", "typeof", "uint", "ulong",
  "unchecked", "union", "unsafe", "unsigned", "use", "using", "var", "virtual",
  "void", "volatile", "when", "where", "while", "with", "yield",
  // Markup / SQL / shell / config keywords that commonly need visual separation.
  "select", "insert", "update", "delete", "create", "table", "alter", "drop", "join",
  "left", "right", "inner", "outer", "on", "group", "order", "by", "having", "limit",
  "offset", "values", "into", "set", "distinct", "union", "all", "exists", "like",
  "between", "index", "view", "trigger", "primary", "key", "foreign", "references",
  "dockerfile", "from", "run", "copy", "add", "entrypoint", "cmd", "workdir", "env",
  "expose", "volume", "user", "arg", "healthcheck", "shell", "stages",
]);

const LITERALS = new Set([
  "true", "false", "null", "nil", "none", "undefined", "nan", "infinity", "void",
]);

type CommentMode = "slash" | "hash" | "sql" | "lua" | "markup" | "css" | "vb" | "plain";

function commentMode(language: string): CommentMode {
  const lang = language.toLowerCase();
  if (["html", "xml", "vue", "svelte", "astro", "mdx"].includes(lang)) return "markup";
  if (["python", "shell", "powershell", "ruby", "perl", "r", "yaml", "toml", "ini", "dockerfile", "gitignore", "dotenv", "makefile", "cmake", "julia", "elixir", "nim", "crystal"].includes(lang)) return "hash";
  if (["sql"].includes(lang)) return "sql";
  if (lang === "lua" || lang === "haskell") return "lua";
  if (["css", "scss", "sass", "less", "stylus"].includes(lang)) return "css";
  if (lang === "visualbasic") return "vb";
  if (["plaintext", "text"].includes(lang)) return "plain";
  return "slash";
}

function isWordStart(char: string): boolean {
  return /[A-Za-z_$]/.test(char);
}

function isWordChar(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

interface HighlightState {
  blockCommentEnd: string | null;
  tripleQuote: string | null;
}

function span(className: string, value: string): string {
  return `<span class="${className}">${escapeHtml(value)}</span>`;
}

function quotedEnd(line: string, start: number, quote: string): number {
  for (let index = start + 1; index < line.length; index += 1) {
    if (line[index] === "\\") {
      index += 1;
      continue;
    }
    if (line[index] === quote) return index;
  }
  return line.length;
}

function numberEnd(line: string, start: number): number {
  const match = /^(?:0[xob][0-9a-f_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?)/i.exec(line.slice(start));
  return match ? start + match[0].length : start;
}

function highlightCodeLine(line: string, language: string, state: HighlightState): string {
  const mode = commentMode(language);
  let out = "";
  let index = 0;

  while (index < line.length) {
    if (state.blockCommentEnd) {
      const end = line.indexOf(state.blockCommentEnd, index);
      if (end < 0) {
        out += span("tok-comment", line.slice(index));
        return out;
      }
      const stop = end + state.blockCommentEnd.length;
      out += span("tok-comment", line.slice(index, stop));
      index = stop;
      state.blockCommentEnd = null;
      continue;
    }

    if (state.tripleQuote) {
      const end = line.indexOf(state.tripleQuote, index);
      if (end < 0) {
        out += span("tok-string", line.slice(index));
        return out;
      }
      const stop = end + state.tripleQuote.length;
      out += span("tok-string", line.slice(index, stop));
      index = stop;
      state.tripleQuote = null;
      continue;
    }

    const rest = line.slice(index);
    const char = line[index]!;

    if (char === " " || char === "\t") {
      out += char;
      index += 1;
      continue;
    }

    if (mode === "markup" && rest.startsWith("<!--")) {
      const end = line.indexOf("-->", index + 4);
      if (end < 0) {
        out += span("tok-comment", rest);
        state.blockCommentEnd = "-->";
        return out;
      }
      const stop = end + 3;
      out += span("tok-comment", line.slice(index, stop));
      index = stop;
      continue;
    }

    if (mode === "markup" && char === "<") {
      const end = line.indexOf(">", index + 1);
      if (end >= 0) {
        out += span("tok-tag", line.slice(index, end + 1));
        index = end + 1;
        continue;
      }
    }

    if (
      (mode === "slash" || mode === "css") &&
      rest.startsWith("/*")
    ) {
      const end = line.indexOf("*/", index + 2);
      if (end < 0) {
        out += span("tok-comment", rest);
        state.blockCommentEnd = "*/";
        return out;
      }
      const stop = end + 2;
      out += span("tok-comment", line.slice(index, stop));
      index = stop;
      continue;
    }

    if (
      (mode === "slash" || mode === "css") &&
      rest.startsWith("//") &&
      (mode !== "css" || language.toLowerCase() !== "css")
    ) {
      out += span("tok-comment", rest);
      return out;
    }
    if (
      (mode === "hash" && char === "#") ||
      (mode === "sql" && rest.startsWith("--")) ||
      (mode === "lua" && rest.startsWith("--")) ||
      (mode === "vb" && char === "'")
    ) {
      const markerLength = rest.startsWith("--") ? 2 : 1;
      const before = index === 0 ? " " : line[index - 1]!;
      if (mode !== "hash" || index === 0 || /\s/.test(before)) {
        out += span("tok-comment", line.slice(index));
        if (mode === "lua" && rest.startsWith("--[[") && !rest.includes("]]")) {
          state.blockCommentEnd = "]]";
        }
        return out;
      }
      out += escapeHtml(line.slice(index, index + markerLength));
      index += markerLength;
      continue;
    }

    if ((language === "python" || language === "toml") && (rest.startsWith('"""') || rest.startsWith("'''"))) {
      const marker = rest.slice(0, 3);
      const end = line.indexOf(marker, index + 3);
      if (end < 0) {
        out += span("tok-string", rest);
        state.tripleQuote = marker;
        return out;
      }
      const stop = end + 3;
      out += span("tok-string", line.slice(index, stop));
      index = stop;
      continue;
    }

    if (char === '"' || char === "'" || (char === "`" && ["javascript", "typescript", "jsx", "tsx", "vue", "svelte", "shell"].includes(language))) {
      const end = quotedEnd(line, index, char);
      const closed = end < line.length && line[end] === char;
      const stop = closed ? end + 1 : line.length;
      let klass = "tok-string";
      if (language === "json" || language === "jsonc" || language === "json5") {
        const after = line.slice(stop).match(/^\s*:/);
        if (after) klass = "tok-key";
      }
      out += span(klass, line.slice(index, stop));
      index = stop;
      continue;
    }

    if (/\d/.test(char)) {
      const stop = numberEnd(line, index);
      if (stop > index) {
        out += span("tok-number", line.slice(index, stop));
        index = stop;
        continue;
      }
    }

    if (isWordStart(char)) {
      let stop = index + 1;
      while (stop < line.length && isWordChar(line[stop]!)) stop += 1;
      const word = line.slice(index, stop);
      const lower = word.toLowerCase();
      let klass = "";
      if (LITERALS.has(lower)) klass = "tok-literal";
      else if (KEYWORDS.has(lower) || KEYWORDS.has(word)) klass = "tok-keyword";
      out += klass ? span(klass, word) : escapeHtml(word);
      index = stop;
      continue;
    }

    if (/[{}()[\];,.:?+\-*/%=&|!<>~^@]/.test(char)) {
      let stop = index + 1;
      while (
        stop < line.length &&
        /[{}()[\];,.:?+\-*/%=&|!<>~^@]/.test(line[stop]!) &&
        !(mode === "markup" && (line[stop] === "<" || line[stop] === ">"))
      ) {
        stop += 1;
      }
      out += span("tok-op", line.slice(index, stop));
      index = stop;
      continue;
    }

    out += escapeHtml(char);
    index += 1;
  }

  return out;
}

export function normalizeCodeNewlines(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export function highlightCode(text: string, language = "text"): string {
  const state: HighlightState = { blockCommentEnd: null, tripleQuote: null };
  return normalizeCodeNewlines(text)
    .split("\n")
    .map((line) => highlightCodeLine(line, language, state))
    .join("\n");
}

/** 生成可分行的源码审阅 HTML；行号与代码被各自转义/着色。 */
export function renderCodeLines(
  text: string,
  language = "text",
  options: { lineNumbers?: boolean } = {},
): string {
  const showLineNumbers = options.lineNumbers !== false;
  const state: HighlightState = { blockCommentEnd: null, tripleQuote: null };
  return normalizeCodeNewlines(text)
    .split("\n")
    .map((line, index) => {
      const number = showLineNumbers
        ? `<span class="line-no" aria-hidden="true">${index + 1}</span>`
        : "";
      return `<span class="code-line">${number}<span class="line-text">${highlightCodeLine(line, language, state)}</span></span>`;
    })
    .join("");
}

export interface FormattedReviewCode {
  text: string;
  validJson?: boolean;
  note?: string;
}

/** JSON 在有效时做稳定缩进；无效时保留原文并给明确提示，不尝试“猜”坏数据。 */
export function formatReviewCode(text: string, language?: string): FormattedReviewCode {
  if (language !== "json") return { text };
  try {
    const parsed = JSON.parse(text) as unknown;
    return { text: JSON.stringify(parsed, null, 2), validJson: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { text, validJson: false, note: `JSON 解析失败，以下按原文显示：${message}` };
  }
}

export interface ParsedDelimitedText {
  rows: string[][];
  delimiter: string;
  malformedQuotes: number;
}

/** RFC 风格分隔文本解析：支持双引号包裹、"" 转义、单元格内换行与 CRLF。 */
export function parseDelimitedText(raw: string, delimiter: string): ParsedDelimitedText {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let malformedQuotes = 0;

  const flushRow = (): void => {
    row.push(cell);
    cell = "";
    rows.push(row);
    row = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          cell += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += char;
      }
      continue;
    }
    if (char === '"' && cell.length === 0) {
      inQuotes = true;
      continue;
    }
    if (char === delimiter) {
      row.push(cell);
      cell = "";
      continue;
    }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      flushRow();
      continue;
    }
    cell += char;
  }

  if (inQuotes) malformedQuotes += 1;
  if (cell.length > 0 || row.length > 0) flushRow();
  // 末尾换行已被 flush；空文件给空数组而不是一行空单元格。
  if (rows.length === 1 && rows[0]!.length === 1 && rows[0]![0] === "" && text.length === 0) rows.length = 0;
  return { rows, delimiter, malformedQuotes };
}

function countDelimiterOutsideQuotes(line: string, delimiter: string): number {
  let count = 0;
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]!;
    if (char === '"') {
      if (quoted && line[index + 1] === '"') index += 1;
      else quoted = !quoted;
    } else if (!quoted && char === delimiter) {
      count += 1;
    }
  }
  return count;
}

/** 按扩展名优先、内容统计兜底，识别 CSV 实际使用的分隔符（逗号/分号/制表符）。 */
export function detectDelimitedSeparator(text: string, extension: string): string {
  const ext = extension.toLowerCase();
  if (ext === ".tsv" || ext === ".tab") return "\t";
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim()).slice(0, 20);
  if (lines.length === 0) return ",";
  let best = ",";
  let bestScore = -1;
  for (const delimiter of [",", ";", "\t"]) {
    const counts = lines.map((line) => countDelimiterOutsideQuotes(line, delimiter));
    const positive = counts.filter((count) => count > 0);
    if (positive.length === 0) continue;
    const frequencies = new Map<number, number>();
    for (const count of positive) frequencies.set(count, (frequencies.get(count) ?? 0) + 1);
    const consistency = Math.max(...frequencies.values()) / lines.length;
    const average = positive.reduce((sum, count) => sum + count, 0) / positive.length;
    const score = consistency * 100 + average;
    if (score > bestScore) {
      best = delimiter;
      bestScore = score;
    }
  }
  return best;
}

export interface RenderedDelimitedTable {
  html: string;
  rowCount: number;
  columnCount: number;
  truncatedRows: boolean;
  truncatedColumns: boolean;
}

/** 把解析后的二维数组渲染为审阅表格：首行当表头，固定行号，超限时明确截断。 */
export function renderDelimitedTable(rows: string[][]): RenderedDelimitedTable {
  const rowCount = rows.length;
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const truncatedRows = rowCount > LOCAL_PREVIEW_TABLE_MAX_ROWS + 1;
  const truncatedColumns = columnCount > LOCAL_PREVIEW_TABLE_MAX_COLUMNS;
  const visibleRows = rows.slice(0, LOCAL_PREVIEW_TABLE_MAX_ROWS + 1).map((row) =>
    row.slice(0, LOCAL_PREVIEW_TABLE_MAX_COLUMNS),
  );
  if (visibleRows.length === 0) {
    return {
      html: '<div class="empty-state">文件中没有可显示的数据行。</div>',
      rowCount: 0,
      columnCount: 0,
      truncatedRows,
      truncatedColumns,
    };
  }

  const header = visibleRows[0]!;
  const width = Math.max(...visibleRows.map((row) => row.length));
  const padded = (row: string[]): string[] =>
    Array.from({ length: width }, (_, index) => row[index] ?? "");
  const headerCells = padded(header)
    .map((cell) => `<th scope="col">${cell ? escapeHtml(cell) : '<span class="empty-cell">—</span>'}</th>`)
    .join("");
  const bodyRows = visibleRows
    .slice(1)
    .map((row, index) => {
      const cells = padded(row)
        .map((cell) => `<td>${cell ? escapeHtml(cell) : '<span class="empty-cell">—</span>'}</td>`)
        .join("");
      return `<tr><th class="row-no" scope="row">${index + 2}</th>${cells}</tr>`;
    })
    .join("");

  const html = `<div class="table-scroll"><table class="review-table"><thead><tr><th class="row-no" scope="col">#</th>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>`;
  return { html, rowCount, columnCount, truncatedRows, truncatedColumns };
}
