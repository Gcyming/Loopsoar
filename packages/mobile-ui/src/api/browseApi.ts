/**
 * AI 浏览器 API：所有外站请求都走宿主的同源代理 /api/browse。
 *
 * 为什么不让 iframe 直接指外站：X-Frame-Options / CSP frame-ancestors 是服务端策略，
 * 前端无法绕过；宿主代理只回内容、不转发原响应头，同时用 core 的 SSRF 守卫把内网地址挡住。
 */
import type { HostHttp } from "./http.js";

export interface BrowsePage {
  /** 最终地址（跟随重定向后的）。 */
  url: string;
  /** 从 HTML 里抽的标题；抽不到就用主机名。 */
  title: string;
  /** 已注入 <base href> 的完整 HTML，喂给 iframe 的 srcDoc。 */
  html: string;
}

export type ArticleQuality = "article" | "thin" | "poor";

export interface BrowseText {
  url: string;
  title: string;
  /** 已按 readability-lite 抽好的正文（去导航行、压缩空行）。 */
  text: string;
  /** 正文字符数（服务端给，避免前端重复算）。 */
  chars?: number;
  /** 抽取质量：poor 表示基本没抓到（纯脚本页/图片页），要在 UI 上明说。 */
  quality?: ArticleQuality;
}

/** 一条搜索结果（宿主解析后的结构化数据，不是 HTML）。 */
export interface BrowseResultItem {
  title: string;
  url: string;
  snippet: string;
}

export interface BrowseResults {
  ok: boolean;
  query: string;
  /** 实际产出结果的引擎。 */
  engine: string;
  /** 首选引擎没取到，已回退。 */
  fellBack: boolean;
  items: BrowseResultItem[];
  /** 每个引擎的失败原因（排查用，也直接显示给用户）。 */
  failures: string[];
}

export interface BrowseApi {
  fetchPage: (url: string) => Promise<BrowsePage>;
  /**
   * 原生搜索结果。
   *
   * 为什么不把搜索引擎结果页塞进 iframe：Bing/百度的 SERP 重度依赖 JS 与同源能力，
   * 在无 same-origin 的 sandbox iframe 里渲染出来是空白加巨大图标（实测）。
   * 宿主解析成 JSON，前端用原生列表渲染，稳定可读且不加载第三方脚本。
   */
  results: (query: string, engine?: string) => Promise<BrowseResults>;
  /** 搜索：返回落地页地址（宿主 302 到对应引擎，前端只需知道最终地址）。 */
  searchUrl: (query: string) => Promise<string>;
  /** 抽正文：iframe 是 sandbox 无 same-origin 的，读不到 contentDocument，只能问宿主。 */
  pageText: (url: string) => Promise<BrowseText>;
}

/** 从 HTML 里抽 <title>：代理透传的是原文档，标题得由前端解析。 */
function titleOf(html: string, fallback: string): string {
  const match = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html);
  if (!match) return fallback;
  const text = match[1]
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > 0 ? text : fallback;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function createBrowseApi(http: HostHttp): BrowseApi {
  return {
    async fetchPage(rawUrl: string) {
      const url = rawUrl.trim();
      const html = await http.getText("/api/browse?url=" + encodeURIComponent(url));
      return { url, title: titleOf(html, hostOf(url)), html };
    },
    async results(query: string, engine?: string) {
      const suffix = engine ? "&engine=" + encodeURIComponent(engine) : "";
      const data = await http.getJson<Record<string, unknown>>("/api/browse/results?q=" + encodeURIComponent(query) + suffix);
      const items = Array.isArray(data.items) ? data.items : [];
      return {
        ok: data.ok === true,
        query: typeof data.query === "string" ? data.query : query,
        engine: typeof data.engine === "string" ? data.engine : "bing",
        fellBack: data.fellBack === true,
        failures: Array.isArray(data.failures) ? data.failures.filter((x): x is string => typeof x === "string") : [],
        items: items
          .map((raw) => {
            const record = raw as Record<string, unknown> | null;
            const url = typeof record?.url === "string" ? record.url : "";
            if (!url) return null;
            return {
              url,
              title: typeof record?.title === "string" && record.title ? record.title : url,
              snippet: typeof record?.snippet === "string" ? record.snippet : "",
            };
          })
          .filter((item): item is { url: string; title: string; snippet: string } => item !== null),
      };
    },
    async searchUrl(query: string) {
      // 搜索落地页地址由宿主计算（json=1）：不同引擎规则不同，前端不该复制一份。
      const response = await http.getJson<{ url: string }>(
        "/api/browse/search?json=1&q=" + encodeURIComponent(query),
      );
      return response.url;
    },
    async pageText(url: string) {
      return http.getJson<BrowseText>("/api/browse/text?url=" + encodeURIComponent(url));
    },
  };
}
