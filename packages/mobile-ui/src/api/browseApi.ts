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

export interface BrowseText {
  url: string;
  title: string;
  /** 已去标签的正文（服务端截断到 6000 字）。 */
  text: string;
}

export interface BrowseApi {
  fetchPage: (url: string) => Promise<BrowsePage>;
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
