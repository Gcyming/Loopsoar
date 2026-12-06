/**
 * AI 浏览器的三条 HTTP 路由。
 *
 * 为什么从 server.ts 拆出来：server.ts 是路由总表，它该读起来像一份"目录"，
 * 而不是每个接口的实现。抓取逻辑本身在 browseProxy（含 SSRF 守卫与 DNS 钉扎），
 * 这里只做参数校验、调用、以及把结果写成 HTTP——三段同构的样板，独立成文件后
 * 每段都能一眼看完。
 *
 * 三件事都在这里：
 *   GET /api/browse         抓外站并以**同源**形式回给 iframe（跨站会被 X-Frame-Options 挡）
 *   GET /api/browse/search  地址栏的搜索入口，默认 302，json=1 时回 JSON
 *   GET /api/browse/text    抽网页正文（iframe 不带 allow-same-origin，前端读不到 DOM）
 */
import type { ServerResponse } from "node:http";
import type {
  BrowseProxyOptions,
  BrowseResult,
  BrowseSearchEngine,
} from "./browseProxy.js";

export interface BrowseRouteDeps {
  pathname: string;
  method: string;
  url: URL;
  platform: { net: { resolveIps: (host: string) => Promise<string[]> } };
  getSearchEngine: () => BrowseSearchEngine;
  browseFetch: (target: string, options: BrowseProxyOptions) => Promise<BrowseResult>;
  searchUrlFor: (engine: BrowseSearchEngine, query: string) => string;
  browseHeaders: (contentType: string, length: number) => Record<string, string | number>;
  extractHtmlTitle: (html: string) => string;
  extractHtmlText: (html: string) => string;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
}

/** 返回 true 表示这条路由已被处理（调用方直接 return）。 */
export async function handleBrowseRoutes(deps: BrowseRouteDeps, res: ServerResponse): Promise<boolean> {
  const {
    pathname, method, url, platform, getSearchEngine,
    browseFetch, searchUrlFor, browseHeaders, extractHtmlTitle, extractHtmlText, sendJson,
  } = deps;

  if (pathname === "/api/browse/search") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const query = (url.searchParams.get("q") ?? "").trim();
    if (!query) {
      sendJson(res, 400, { error: "缺少搜索词" });
      return true;
    }
    const target = searchUrlFor(getSearchEngine(), query);
    // json=1 时回 JSON 而不是 302：前端 fetch 会自动跟随重定向、拿不到 Location，
    // 而"落地页地址"因引擎而异，这份规则不该在前端再复制一遍。
    if (url.searchParams.get("json") === "1") {
      sendJson(res, 200, { url: target });
      return true;
    }
    res.writeHead(302, { location: target, "cache-control": "no-store" });
    res.end();
    return true;
  }

  if (pathname !== "/api/browse" && pathname !== "/api/browse/text") return false;
  if (method !== "GET") {
    sendJson(res, 405, { error: "方法不允许" });
    return true;
  }

  const target = (url.searchParams.get("url") ?? "").trim();
  if (!target) {
    sendJson(res, 400, { error: "缺少 url 参数" });
    return true;
  }

  const result = await browseFetch(target, {
    resolveIps: (host) => platform.net.resolveIps(host),
    getSearchEngine,
  });

  if (pathname === "/api/browse/text") {
    if (!result.ok || result.html === undefined) {
      sendJson(res, result.status, { error: result.error ?? "抓取失败", url: result.finalUrl });
      return true;
    }
    sendJson(res, 200, {
      url: result.finalUrl,
      title: extractHtmlTitle(result.html) || result.finalUrl,
      text: extractHtmlText(result.html),
    });
    return true;
  }

  if (!result.ok) {
    // 失败一律 JSON：前端据此显示错误条，而不是留一个白屏 iframe
    sendJson(res, result.status, { error: result.error ?? "抓取失败", url: result.finalUrl });
    return true;
  }
  const body = result.bytes ? Buffer.from(result.bytes) : Buffer.from(result.html ?? "", "utf8");
  res.writeHead(200, browseHeaders(result.contentType, body.length));
  res.end(body);
  return true;
}
