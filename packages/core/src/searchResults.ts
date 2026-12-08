/**
 * 搜索结果解析（与 PC 的 searchTools.ts 同一套规则）。
 *
 * 移动端此前用的是 `/<li\b([^>]*)>([\s\S]*?)<\/li>/` 懒匹配——Bing 的 b_algo 块内部
 * 嵌套了 <li>（相关搜索、面包屑），懒匹配会在**第一个内层 </li>** 处截断，
 * 捕获到的块里没有 <h2>，于是整条结果被 continue 跳过。
 * 用户看到的是"搜到 0 条"，而页面里明明有 10 条。
 *
 * 这里改成与 PC 一致的**按起始位置切片**（找到下一个 b_algo 的起点作为块边界），
 * 并把"反爬页/空响应"与"真的没结果"区分开——否则调用方无法判断该重试还是换引擎。
 */

export type SearchEngineKind = "bing" | "duckduckgo" | "baidu";

export interface SearchResultItem {
  title: string;
  url: string;
  snippet: string;
}

/** 结果页里出现这些词，说明拿到的是反爬/验证页，不是结果页。 */
export function looksLikeBlockPage(html: string): boolean {
  const head = html.slice(0, 20_000).toLowerCase();
  return (
    head.includes("unusual traffic") ||
    head.includes("captcha") ||
    head.includes("are you a robot") ||
    head.includes("人机验证") ||
    head.includes("异常流量") ||
    head.includes("安全校验")
  );
}

/**
 * 命名实体表（只收搜索结果里真实会出现的那些）。
 *
 * 为什么必须收全：Bing 的标题/摘要里 `&ensp;`、`&mdash;`、`&hellip;` 极其常见，
 * 漏一个用户就看到裸的 `&ensp;` 夹在标题中间（截图里就是这样）。
 * 完整的 HTML 实体表有 2000+ 条；这里覆盖排版类 + 标点类即可，其余走数字实体回落。
 */
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'",
  nbsp: " ", ensp: " ", emsp: " ", thinsp: " ", zwnj: "", zwj: "",
  mdash: "—", ndash: "–", minus: "−", hellip: "…", middot: "·", bull: "•",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»",
  copy: "©", reg: "®", trade: "™", deg: "°", plusmn: "±", times: "×", divide: "÷",
  frac12: "½", frac14: "¼", frac34: "¾", sup2: "²", sup3: "³",
  rarr: "→", larr: "←", uarr: "↑", darr: "↓", harr: "↔",
  le: "≤", ge: "≥", ne: "≠", asymp: "≈", infin: "∞", micro: "µ",
  euro: "€", pound: "£", yen: "¥", cent: "¢", sect: "§", para: "¶",
};

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => safeCodePoint(Number(dec)))
    .replace(/&([a-z][a-z0-9]{1,9});/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match);
}

/** 非法码点（0 / 越界 / 代理区）会让 String.fromCodePoint 抛异常，退化成原文。 */
function safeCodePoint(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "";
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

function cleanText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function attrOf(attrs: string, name: string): string {
  const match = new RegExp(name + "\\s*=\\s*\"([^\"]*)\"", "i").exec(attrs);
  return match ? match[1] ?? "" : "";
}

/** 结果链接还原：Bing 用 /ck/a?u=a1<base64>，DDG 用 /l/?uddg=<encoded>。 */
function resolveResultUrl(href: string, baseUrl: string): string | null {
  if (!href) return null;
  let raw = href;
  // Bing 跳转：u=a1 + base64url
  const bing = /[?&]u=a1([A-Za-z0-9_-]+)/.exec(raw);
  if (bing) {
    try {
      const padded = bing[1].replace(/-/g, "+").replace(/_/g, "/");
      const decoded = Buffer.from(padded, "base64").toString("utf8");
      if (/^https?:\/\//i.test(decoded)) raw = decoded;
    } catch {
      // 解不出来就用原链接
    }
  }
  // DDG 跳转：uddg=<encoded>
  const ddg = /[?&]uddg=([^&]+)/.exec(raw);
  if (ddg) {
    try {
      const decoded = decodeURIComponent(ddg[1]);
      if (/^https?:\/\//i.test(decoded)) raw = decoded;
    } catch {
      // 忽略
    }
  }
  try {
    const resolved = new URL(raw, baseUrl);
    return resolved.protocol === "http:" || resolved.protocol === "https:" ? resolved.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Bing：按 b_algo 起始位置切片，而不是懒匹配到第一个 </li>。
 *
 * 这是本次修复的核心：块边界取"下一个 b_algo 的起点"，天然容忍嵌套 li。
 */
function parseBing(html: string, baseUrl: string): SearchResultItem[] {
  const results: SearchResultItem[] = [];
  const starts: number[] = [];
  const startRe = /<li\b[^>]*\bclass\s*=\s*"[^"]*\bb_algo\b[^"]*"[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = startRe.exec(html)) !== null) starts.push(match.index);
  for (let i = 0; i < starts.length; i += 1) {
    const from = starts[i]!;
    const to = i + 1 < starts.length ? starts[i + 1]! : Math.min(html.length, from + 8000);
    const block = html.slice(from, to);
    const titleMatch = /<h2\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(block);
    if (!titleMatch) continue;
    const url = resolveResultUrl(attrOf(titleMatch[1] ?? "", "href"), baseUrl);
    if (!url) continue;
    const title = cleanText(titleMatch[2] ?? "");
    let snippet = "";
    const captionMatch = /<div\b[^>]*\bclass\s*=\s*"[^"]*\b(?:b_caption|b_lineclamp[0-9]*)\b[^"]*"[^>]*>[\s\S]*?<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(
      block,
    );
    if (captionMatch) snippet = cleanText(captionMatch[1] ?? "");
    else {
      const pMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
      if (pMatch) snippet = cleanText(pMatch[1] ?? "");
    }
    results.push({ title: title || url, url, snippet });
  }
  return results;
}

/**
 * 百度：`div.result` / `div.c-container` 里的 h3>a。
 *
 * 百度没有 b_algo 这种稳定类名，但 `c-container` 从 2016 年沿用至今；
 * 同时兼容 `result`（老版）与 `result-op`（聚合卡片，通常是百科/知道，也要收）。
 */
function parseBaidu(html: string, baseUrl: string): SearchResultItem[] {
  const results: SearchResultItem[] = [];
  const starts: number[] = [];
  const startRe = /<div\b[^>]*\bclass\s*=\s*"[^"]*\b(?:result|c-container)\b[^"]*"[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = startRe.exec(html)) !== null) starts.push(match.index);
  for (let i = 0; i < starts.length; i += 1) {
    const from = starts[i]!;
    const to = i + 1 < starts.length ? starts[i + 1]! : Math.min(html.length, from + 8000);
    const block = html.slice(from, to);
    const titleMatch = /<h3\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(block);
    if (!titleMatch) continue;
    const url = resolveResultUrl(attrOf(titleMatch[1] ?? "", "href"), baseUrl);
    if (!url || url.includes("baidu.com/link?url=")) {
      // 百度的跳转链接（/link?url=）需要额外一次请求才能还原；
      // 直接丢弃比给模型一个打不开的链接更好（模型会反复点它）。
      continue;
    }
    const title = cleanText(titleMatch[2] ?? "");
    const snippetMatch = /<span\b[^>]*\bclass\s*=\s*"[^"]*\bcontent-right_[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(block) ??
      /<div\b[^>]*\bclass\s*=\s*"[^"]*\bc-abstract\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(block);
    results.push({
      title: title || url,
      url,
      snippet: snippetMatch ? cleanText(snippetMatch[1] ?? "") : "",
    });
  }
  return results;
}

/** DuckDuckGo HTML 版：a.result__a 标题 + 紧随其后的 result__snippet。 */
function parseDuckDuckGo(html: string, baseUrl: string): SearchResultItem[] {
  const results: SearchResultItem[] = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html)) !== null) {
    if (!/\bresult__a\b/.test(attrOf(match[1] ?? "", "class"))) continue;
    const url = resolveResultUrl(attrOf(match[1] ?? "", "href"), baseUrl);
    if (!url) continue;
    const title = cleanText(match[2] ?? "");
    const tail = html.slice(anchorRe.lastIndex, anchorRe.lastIndex + 3000);
    const snippetMatch = /<(?:a|div|td|span)\b[^>]*\bclass\s*=\s*"[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/i.exec(
      tail,
    );
    results.push({ title: title || url, url, snippet: snippetMatch ? cleanText(snippetMatch[1] ?? "") : "" });
  }
  return results;
}

/** 解析结果页；按 URL 去重（Bing 常把同一条给两次）。 */
export function parseSearchResults(engine: SearchEngineKind, html: string, baseUrl: string): SearchResultItem[] {
  const items =
    engine === "duckduckgo" ? parseDuckDuckGo(html, baseUrl) : engine === "baidu" ? parseBaidu(html, baseUrl) : parseBing(html, baseUrl);
  const seen = new Set<string>();
  const out: SearchResultItem[] = [];
  for (const item of items) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    out.push(item);
  }
  return out;
}

/** 结果列表 → 模型可读文本。 */
export function formatSearchResults(results: readonly SearchResultItem[]): string {
  return results
    .map((item, index) => {
      const lines = [`${index + 1}. ${item.title || item.url}`, `   ${item.url}`];
      if (item.snippet) lines.push(`   ${item.snippet}`);
      return lines.join("\n");
    })
    .join("\n");
}
