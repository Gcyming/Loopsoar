/**
 * 轻量 Markdown 渲染（无第三方依赖）。
 *
 * 为什么移动端要自带一份而不是直接 import PC 的 Markdown.tsx：
 * PC 那份依赖 theme / i18n / Icon / BRAND，拉进来等于把整个 UI 包的样式体系
 * 也拖进移动端；而移动端只需要"把 markdown 变成能看的节点"这一件事。
 * 规则与 PC 保持一致（代码块 / 表格 / 列表 / 标题 / 引用 / 分隔线 / 行内格式），
 * 这样两端看到的排版语义相同。
 *
 * 安全性：不插 innerHTML，全部走 React 元素；链接只允许 http(s)，
 * 点击交给外部（移动端用系统浏览器打开），不在应用内跳转。
 */
import { Fragment, type ReactNode } from "react";

const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*]+\*)|(_[^_]+_)|(\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g;

export interface MarkdownOptions {
  onOpenLink?: (url: string) => void;
}

/** 行内格式：code / 粗体 / 斜体 / 链接。 */
export function renderInline(text: string, options: MarkdownOptions = {}): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index ?? 0;
    if (at > last) out.push(text.slice(last, at));
    const raw = match[0];
    if (match[1]) out.push(<code key={key++} className="md-code">{raw.slice(1, -1)}</code>);
    else if (match[2] || match[3]) out.push(<strong key={key++}>{raw.slice(2, -2)}</strong>);
    else if (match[4] || match[5]) out.push(<em key={key++}>{raw.slice(1, -1)}</em>);
    else if (match[6]) {
      const label = match[6].slice(1).split("](")[0] ?? "";
      const url = match[7] ?? "";
      out.push(
        <a
          key={key++}
          className="md-link"
          href={url}
          rel="noreferrer"
          onClick={(event) => {
            event.preventDefault();
            options.onOpenLink?.(url);
          }}
        >
          {label}
        </a>,
      );
    }
    last = at + raw.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** 代码块：保留原始空白，横滑而不是折行（代码折行后更难读）。 */
function codeBlock(code: string, lang: string, key: number): ReactNode {
  return (
    <div className="md-codeblock" key={key}>
      {lang ? <div className="md-codeblock-lang">{lang}</div> : null}
      <pre className="md-codeblock-body">{code}</pre>
    </div>
  );
}

function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

/** 块级渲染：代码块切出去后，剩下的按行状态机走一遍。 */
function renderBlocks(block: string, bi: number, options: MarkdownOptions): ReactNode[] {
  const lines = block.split("\n");
  const nodes: ReactNode[] = [];
  let list: string[] = [];
  let ordered = false;
  let paragraph: string[] = [];
  let key = 0;

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    const text = paragraph.join(" ").replace(/\s+/g, " ").trim();
    paragraph = [];
    if (!text) return;
    nodes.push(<p key={`p-${bi}-${key++}`} className="md-p">{renderInline(text, options)}</p>);
  };
  const flushList = (): void => {
    if (list.length === 0) return;
    const items = list.map((item, index) => <li key={index}>{renderInline(item, options)}</li>);
    nodes.push(
      ordered ? <ol key={`ol-${bi}-${key++}`} className="md-list">{items}</ol>
        : <ul key={`ul-${bi}-${key++}`} className="md-list">{items}</ul>,
    );
    list = [];
    ordered = false;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = (lines[i] ?? "").replace(/\s+$/, "");

    // 表格：| a | b | + 分隔行
    if (/^\s*\|.*\|\s*$/.test(line) && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1] ?? "")) {
      flushParagraph();
      flushList();
      const header = splitRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i] ?? "")) {
        rows.push(splitRow(lines[i] ?? ""));
        i += 1;
      }
      i -= 1;
      nodes.push(
        <div className="md-table-wrap" key={`tbl-${bi}-${key++}`}>
          <table className="md-table">
            <thead>
              <tr>{header.map((cell, ci) => <th key={ci}>{renderInline(cell, options)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>{row.map((cell, ci) => <td key={ci}>{renderInline(cell, options)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // 分隔线（必须在列表之前判断，否则 --- 会被当成列表项）
    if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      flushParagraph();
      flushList();
      nodes.push(<hr key={`hr-${bi}-${key++}`} className="md-hr" />);
      continue;
    }

    const bullet = /^\s*[-*+•]\s+(.*)$/.exec(line);
    if (bullet) {
      flushParagraph();
      if (list.length > 0 && ordered) flushList();
      ordered = false;
      list.push(bullet[1] ?? "");
      continue;
    }

    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (numbered) {
      flushParagraph();
      if (list.length > 0 && !ordered) flushList();
      ordered = true;
      list.push(numbered[1] ?? "");
      continue;
    }

    flushList();
    if (!line.trim()) {
      flushParagraph();
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      const level = (heading[1] ?? "#").length;
      nodes.push(
        <div key={`h-${bi}-${key++}`} className={"md-h md-h" + level}>
          {renderInline(heading[2] ?? "", options)}
        </div>,
      );
      continue;
    }

    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      flushParagraph();
      nodes.push(
        <blockquote key={`q-${bi}-${key++}`} className="md-quote">
          {renderInline(quote[1] ?? "", options)}
        </blockquote>,
      );
      continue;
    }

    paragraph.push(line);
  }

  flushParagraph();
  flushList();
  return nodes;
}

/** 入口：按代码块切开，代码块单独渲染，其余走块级状态机。 */
export function renderMarkdown(text: string, options: MarkdownOptions = {}): ReactNode {
  if (!text) return null;
  const blocks = text.split(/(```[\s\S]*?```)/g);
  return blocks.map((block, index) => {
    if (block.startsWith("```")) {
      const lang = /^```([^\n]*)/.exec(block)?.[1]?.trim() ?? "";
      const body = block.replace(/^```[^\n]*\n?/, "").replace(/```$/, "");
      return codeBlock(body, lang, index);
    }
    return <Fragment key={`b-${index}`}>{renderBlocks(block, index, options)}</Fragment>;
  });
}
