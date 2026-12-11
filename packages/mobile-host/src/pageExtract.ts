/**
 * 网页正文抽取（readability 的极简版）。
 *
 * 为什么必须做：直接把整页 strip 成文本，拿到的是**导航条**——B 站的「番剧 国创 纪录片」、
 * 搜索框占位、页脚版权，正文被挤到几千字之后。模型读到的全是噪音，回答自然也就没价值。
 *
 * 做法（照 readability 的主干，但只有几十行）：
 *   1. 先删掉不可能含正文的标签（script/style/nav/header/footer/aside/form…）；
 *   2. 在 <article> / <main> / 常见正文容器里挑"文字多、链接少"的那块；
 *   3. 抽成文本后丢掉导航样式的行（全是两三个字的短词、没有标点）；
 *   4. 给出 quality（article/thin/poor），让上层能明确告诉用户"这页抓不到正文"。
 */

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ensp: " ", emsp: " ",
  mdash: "—", ndash: "–", hellip: "…", middot: "·", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’",
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body] ?? whole;
  });
}

/** 不该出现在正文里的标签（整块删掉，不是转空格）。 */
const DROP_BLOCKS =
  /<(script|style|noscript|template|svg|iframe|nav|header|footer|aside|form|button|select|label)\b[\s\S]*?<\/\1>/gi;

const VOID_LIKE = /<(br|hr)\s*\/?>/gi;
/** 块级标签换行，行内标签直接去掉（不然会把词粘在一起）。 */
const BLOCK_TAGS = /<\/?(p|div|section|article|main|li|tr|h[1-6]|blockquote|pre|table|dt|dd)\b[^>]*>/gi;

function textOf(html: string): string {
  return decodeEntities(
    html
      .replace(DROP_BLOCKS, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(VOID_LIKE, "\n")
      .replace(BLOCK_TAGS, "\n")
      .replace(/<[^>]+>/g, " "),
  );
}

/** 导航行判定：>=3 个"短词"、没有句读、整体不长。 */
function looksLikeNav(line: string): boolean {
  const text = line.trim();
  if (text.length === 0) return true;
  // 有句读基本是正文
  if (/[。！？；：，、,.!?;:]/.test(text)) return false;
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length >= 3 && words.every((word) => word.length <= 6)) return true;
  // 单行超短（"下载 App"这类按钮）也算噪音，但不要误杀标题：标题通常允许保留
  return text.length <= 6 && !/[\u4e00-\u9fa5A-Za-z]{4,}/.test(text);
}

function cleanLines(raw: string): string {
  const lines = raw.split("\n").map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim());
  const out: string[] = [];
  for (const line of lines) {
    if (looksLikeNav(line)) continue;
    if (out.length > 0 && out[out.length - 1] === line) continue; // 连续重复行
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** 候选容器：优先语义标签，其次 class/id 里带 content/article/post 的块。 */
const CANDIDATE_PATTERNS = [
  /<article\b[^>]*>([\s\S]*?)<\/article>/gi,
  /<main\b[^>]*>([\s\S]*?)<\/main>/gi,
  /<(?:div|section)\b[^>]*(?:class|id)\s*=\s*["'][^"']*(?:content|article|post|entry|detail|main)[^"']*["'][^>]*>([\s\S]*?)<\/(?:div|section)>/gi,
];

/** 链接文字占比越高，越可能是导航/列表页，不是正文。 */
function linkPenalty(html: string): number {
  let linkText = 0;
  for (const match of html.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
    linkText += textOf(match[1] ?? "").replace(/\s+/g, "").length;
  }
  return linkText;
}

export type ArticleQuality = "article" | "thin" | "poor";

export interface ArticleResult {
  text: string;
  chars: number;
  quality: ArticleQuality;
}

/**
 * 抽正文。返回 text 已清理（去导航行、压缩空行）；chars 是清理后的字符数。
 * quality 供上层决定提示语：article=可用、thin=偏短、poor=基本没抓到。
 */
export function extractArticle(html: string, options: { maxChars?: number } = {}): ArticleResult {
  let best = "";
  let bestScore = -1;
  for (const pattern of CANDIDATE_PATTERNS) {
    for (const match of html.matchAll(pattern)) {
      const block = match[1] ?? "";
      const plain = textOf(block).replace(/\s+/g, "").length;
      if (plain < 200) continue;
      const score = plain - 2 * linkPenalty(block);
      if (score > bestScore) {
        bestScore = score;
        best = block;
      }
    }
  }
  // 没有语义容器：退回 <body>，但同样要过清洗
  if (!best) {
    best = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  }
  const cleaned = cleanLines(textOf(best));
  const maxChars = options.maxChars ?? 20_000;
  const text = cleaned.length > maxChars ? cleaned.slice(0, maxChars) : cleaned;
  // 300 字以上按可用处理：手机上很多"短文"（公告、问答）本来就只有两三百字，
  // 拿 500 当门槛会把它们一律标成"偏短"，反而误导用户。
  const quality: ArticleQuality = text.length >= 300 ? "article" : text.length >= 100 ? "thin" : "poor";
  return { text, chars: text.length, quality };
}
