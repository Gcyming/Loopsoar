/**
 * 本地 Markdown 的审阅渲染器：只支持安全的文档子集，不注入原始 HTML。
 *
 * 与聊天 Markdown 分开的原因：本地文件可能来自任意来源，且会以独立 file:// 预览页运行，
 * 必须默认 fail-closed；链接只允许 http/https，外部打开时加 noreferrer。
 */
import { highlightCode } from "./localFilePreviewCode.js";
import { escapeHtml } from "./localFilePreviewModel.js";

const SAFE_PROTOCOLS = new Set(["http:", "https:"]);

function safeExternalHref(raw: string): string | null {
  const value = raw.trim();
  if (!value || /[\u0000-\u001f]/.test(value)) return null;
  try {
    const parsed = new URL(value);
    return SAFE_PROTOCOLS.has(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function findClosing(raw: string, marker: string, from: number): number {
  let index = from;
  while (index < raw.length) {
    const found = raw.indexOf(marker, index);
    if (found < 0) return -1;
    let slashes = 0;
    for (let cursor = found - 1; cursor >= 0 && raw[cursor] === "\\"; cursor -= 1) slashes += 1;
    if (slashes % 2 === 0) return found;
    index = found + marker.length;
  }
  return -1;
}

function findLinkEnd(raw: string, open: number): { labelEnd: number; urlEnd: number } | null {
  const labelEnd = raw.indexOf("]", open + 1);
  if (labelEnd < 0 || raw[labelEnd + 1] !== "(") return null;
  const urlEnd = raw.indexOf(")", labelEnd + 2);
  if (urlEnd < 0) return null;
  return { labelEnd, urlEnd };
}

function renderInline(raw: string, depth = 0): string {
  if (!raw) return "";
  if (depth > 8) return escapeHtml(raw);
  let out = "";
  let index = 0;

  while (index < raw.length) {
    const char = raw[index]!;

    if (char === "\\" && index + 1 < raw.length && /[\\`*_[\]()#+\-.!~>]/.test(raw[index + 1]!)) {
      out += escapeHtml(raw[index + 1]!);
      index += 2;
      continue;
    }

    if (char === "`") {
      let run = 1;
      while (raw[index + run] === "`") run += 1;
      const marker = "`".repeat(run);
      const end = raw.indexOf(marker, index + run);
      if (end >= 0) {
        const code = raw.slice(index + run, end).replace(/^ | $/g, "");
        out += `<code>${escapeHtml(code)}</code>`;
        index = end + run;
        continue;
      }
    }

    if (char === "!" && raw[index + 1] === "[") {
      const link = findLinkEnd(raw, index + 1);
      if (link) {
        const alt = raw.slice(index + 2, link.labelEnd);
        out += `<span class="md-image">图片：${escapeHtml(alt || "未命名")}</span>`;
        index = link.urlEnd + 1;
        continue;
      }
    }

    if (char === "[") {
      const link = findLinkEnd(raw, index);
      if (link) {
        const label = raw.slice(index + 1, link.labelEnd);
        const href = safeExternalHref(raw.slice(link.labelEnd + 2, link.urlEnd));
        if (href) {
          out += `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${renderInline(label, depth + 1)}</a>`;
        } else {
          out += escapeHtml(`[${label}](${raw.slice(link.labelEnd + 2, link.urlEnd)})`);
        }
        index = link.urlEnd + 1;
        continue;
      }
    }

    if (char === "<") {
      const end = raw.indexOf(">", index + 1);
      if (end > index) {
        const candidate = raw.slice(index + 1, end);
        const href = safeExternalHref(candidate);
        if (href) {
          out += `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer">${escapeHtml(candidate)}</a>`;
          index = end + 1;
          continue;
        }
      }
    }

    if (raw.startsWith("**", index) || raw.startsWith("__", index)) {
      const marker = raw.slice(index, index + 2);
      const end = findClosing(raw, marker, index + 2);
      if (end > index + 2) {
        out += `<strong>${renderInline(raw.slice(index + 2, end), depth + 1)}</strong>`;
        index = end + 2;
        continue;
      }
    }

    if (raw.startsWith("~~", index)) {
      const end = findClosing(raw, "~~", index + 2);
      if (end > index + 2) {
        out += `<del>${renderInline(raw.slice(index + 2, end), depth + 1)}</del>`;
        index = end + 2;
        continue;
      }
    }

    if (char === "*" || char === "_") {
      const previous = index > 0 ? raw[index - 1]! : "";
      const next = raw[index + 1] ?? "";
      const wordBoundaryOk = char !== "_" || !(/[A-Za-z0-9]/.test(previous) && /[A-Za-z0-9]/.test(next));
      if (wordBoundaryOk && next && !/\s/.test(next)) {
        const end = findClosing(raw, char, index + 1);
        if (end > index + 1 && !/\s/.test(raw[end - 1]!)) {
          out += `<em>${renderInline(raw.slice(index + 1, end), depth + 1)}</em>`;
          index = end + 1;
          continue;
        }
      }
    }

    if (char === "\n") {
      out += "<br>";
      index += 1;
      continue;
    }

    out += escapeHtml(char);
    index += 1;
  }
  return out;
}

function isHorizontalRule(line: string): boolean {
  return /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
}

function isFenceStart(line: string): { marker: string; info: string } | null {
  const match = /^ {0,3}(`{3,}|~{3,})\s*([^`]*)$/.exec(line);
  if (!match) return null;
  return { marker: match[1]!, info: match[2]!.trim() };
}

function splitTableRow(line: string): string[] {
  let value = line.trim();
  if (value.startsWith("|")) value = value.slice(1);
  if (value.endsWith("|") && !value.endsWith("\\|")) value = value.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if (char === "\\" && value[index + 1] === "|") {
      current += "|";
      index += 1;
    } else if (char === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  if (!line.includes("-")) return false;
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
}

function isTableStart(lines: string[], index: number): boolean {
  return index + 1 < lines.length && lines[index]!.includes("|") && isTableSeparator(lines[index + 1]!);
}

interface ListMatch {
  ordered: boolean;
  marker: string;
  text: string;
  start: number;
}

function matchListItem(line: string): ListMatch | null {
  const unordered = /^ {0,3}([-+*])\s+(.*)$/.exec(line);
  if (unordered) return { ordered: false, marker: unordered[1]!, text: unordered[2]!, start: 1 };
  const ordered = /^ {0,3}(\d+)[.)]\s+(.*)$/.exec(line);
  if (ordered) {
    return { ordered: true, marker: ordered[1]!, text: ordered[2]!, start: Number(ordered[1]) };
  }
  return null;
}

function renderListItemText(text: string): string {
  const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
  if (!task) return renderInline(text);
  const checked = task[1]!.toLowerCase() === "x";
  return `<label class="task-item"><input type="checkbox" disabled${checked ? " checked" : ""}><span>${renderInline(task[2]!)}</span></label>`;
}

function startsBlock(lines: string[], index: number): boolean {
  const line = lines[index] ?? "";
  return (
    isFenceStart(line) !== null ||
    /^ {0,3}#{1,6}\s+/.test(line) ||
    isHorizontalRule(line) ||
    /^ {0,3}>\s?/.test(line) ||
    matchListItem(line) !== null ||
    isTableStart(lines, index)
  );
}

function renderMarkdownBlocks(lines: string[], depth = 0): string {
  const out: string[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const fence = isFenceStart(line);
    if (fence) {
      const fenceChar = fence.marker[0]!;
      const fenceLength = fence.marker.length;
      const language = (fence.info.split(/\s+/)[0] ?? "").replace(/[^\w.+#-]/g, "") || "text";
      const codeLines: string[] = [];
      index += 1;
      while (index < lines.length) {
        const candidate = lines[index]!.trim();
        if (candidate.length >= fenceLength && candidate.split("").every((char) => char === fenceChar)) {
          index += 1;
          break;
        }
        codeLines.push(lines[index]!);
        index += 1;
      }
      out.push(
        `<div class="md-code-block"><div class="md-code-head">${escapeHtml(language)}</div><pre><code>${highlightCode(codeLines.join("\n"), language)}</code></pre></div>`,
      );
      continue;
    }

    const heading = /^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      out.push(`<h${level}>${renderInline(heading[2]!)}</h${level}>`);
      index += 1;
      continue;
    }

    if (index + 1 < lines.length && /^ {0,3}=+\s*$/.test(lines[index + 1]!)) {
      out.push(`<h1>${renderInline(line.trim())}</h1>`);
      index += 2;
      continue;
    }
    if (index + 1 < lines.length && /^ {0,3}-+\s*$/.test(lines[index + 1]!) && line.trim()) {
      out.push(`<h2>${renderInline(line.trim())}</h2>`);
      index += 2;
      continue;
    }

    if (isHorizontalRule(line)) {
      out.push("<hr>");
      index += 1;
      continue;
    }

    if (/^ {0,3}>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^ {0,3}>\s?/.test(lines[index]!)) {
        quoteLines.push(lines[index]!.replace(/^ {0,3}>\s?/, ""));
        index += 1;
      }
      out.push(`<blockquote>${renderMarkdownBlocks(quoteLines, depth + 1)}</blockquote>`);
      continue;
    }

    if (isTableStart(lines, index)) {
      const header = splitTableRow(line);
      const aligns = splitTableRow(lines[index + 1]!).map((cell) => {
        const trimmed = cell.trim();
        if (trimmed.startsWith(":") && trimmed.endsWith(":")) return "center";
        if (trimmed.endsWith(":")) return "right";
        return "";
      });
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index]!.includes("|") && lines[index]!.trim()) {
        rows.push(splitTableRow(lines[index]!));
        index += 1;
      }
      const headerHtml = header
        .map((cell, cellIndex) => `<th${aligns[cellIndex] ? ` style="text-align:${aligns[cellIndex]}"` : ""}>${renderInline(cell)}</th>`)
        .join("");
      const bodyHtml = rows
        .map(
          (row) =>
            `<tr>${header
              .map((_, cellIndex) => `<td${aligns[cellIndex] ? ` style="text-align:${aligns[cellIndex]}"` : ""}>${renderInline(row[cellIndex] ?? "")}</td>`)
              .join("")}</tr>`,
        )
        .join("");
      out.push(`<div class="md-table-wrap"><table><thead><tr>${headerHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`);
      continue;
    }

    const firstItem = matchListItem(line);
    if (firstItem) {
      const ordered = firstItem.ordered;
      const items: string[] = [];
      while (index < lines.length) {
        const item = matchListItem(lines[index]!);
        if (!item || item.ordered !== ordered) break;
        let itemText = item.text;
        index += 1;
        while (index < lines.length) {
          const continuation = lines[index]!;
          if (!continuation.trim() || startsBlock(lines, index)) break;
          if (/^ {2,}/.test(continuation)) {
            itemText += `\n${continuation.trim()}`;
            index += 1;
          } else {
            break;
          }
        }
        items.push(`<li>${renderListItemText(itemText)}</li>`);
        while (index < lines.length && !lines[index]!.trim()) {
          // 空行后如果仍是同类列表，继续保持同一个列表。
          const next = lines[index + 1];
          const nextItem = next ? matchListItem(next) : null;
          if (!nextItem || nextItem.ordered !== ordered) break;
          index += 1;
        }
      }
      const start = ordered && firstItem.start !== 1 ? ` start="${firstItem.start}"` : "";
      out.push(ordered ? `<ol${start}>${items.join("")}</ol>` : `<ul>${items.join("")}</ul>`);
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length && lines[index]!.trim()) {
      if (paragraph.length > 0 && startsBlock(lines, index)) break;
      paragraph.push(lines[index]!);
      index += 1;
    }
    const rendered = paragraph
      .map((part, partIndex) => {
        const hardBreak = / {2,}$/.test(part);
        const clean = part.replace(/ {2,}$/, "");
        return `${renderInline(clean)}${hardBreak && partIndex < paragraph.length - 1 ? "<br>" : ""}`;
      })
      .join(" ");
    out.push(`<p>${rendered}</p>`);
  }

  return out.join("");
}

/** 本地 Markdown → 安全文档正文（可直接放入预览页 `<article>`）。 */
export function renderMarkdownDocument(text: string): string {
  const normalized = text.replace(/\r\n?/g, "\n");
  return renderMarkdownBlocks(normalized.split("\n"));
}
