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
import { looksLikeBlockPage, parseSearchResults } from "loopsoar-core/searchResults";
import { extractArticle } from "./pageExtract.js";
import { safeFetch } from "loopsoar-core/websearch";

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

  /**
   * 原生搜索结果（JSON）。**这是移动端浏览器可用性的关键**。
   *
   * 为什么不直接把搜索引擎结果页塞进 iframe：现代 SERP（Bing / 百度）重度依赖 JS 与
   * 同源能力，在无 same-origin 的 sandbox iframe 里只会渲染成一个空白框加几个巨大图标
   * （实测：Bing 首页在代理里只剩一个放大镜）。而 PC 用的是真 WebContentsView，没有这个限制。
   *
   * 所以移动端的搜索走「宿主解析 → 原生列表渲染 → 点条目再用 iframe 打开具体页面」：
   * 结果稳定可读，且点击前不会加载任何第三方脚本。
   */
  if (pathname === "/api/browse/results") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const query = (url.searchParams.get("q") ?? "").trim();
    if (!query) {
      sendJson(res, 400, { error: "缺少搜索词" });
      return true;
    }
    // 与 web_search 工具同一套引擎链与解析器（core/searchResults），失败原因逐条回传。
    // engine= 显式指定时优先用它（起始页的引擎切换器就用这个），缺省仍跟随设置。
    const asked = url.searchParams.get("engine");
    const explicit = asked === "bing" || asked === "baidu" || asked === "duckduckgo" ? asked : null;
    const preferred = explicit ?? getSearchEngine();
    const chain: BrowseSearchEngine[] = [preferred, ...(["bing", "baidu", "duckduckgo"] as const).filter((e) => e !== preferred)];
    const failures: string[] = [];
    for (const engine of chain) {
      const target = searchUrlFor(engine, query);
      try {
        const got = await safeFetch(target, { timeoutMs: 15_000, maxChars: 400_000 }, { net: platform.net as never });
        if (got.status < 200 || got.status >= 300) {
          failures.push(`${engine}: HTTP ${got.status}`);
          continue;
        }
        if (looksLikeBlockPage(got.text)) {
          failures.push(`${engine}: 反爬/验证页`);
          continue;
        }
        // parseSearchResults 只认 bing / baidu / duckduckgo；google 走 DDG 兼容解析（与 PC 一致）
        const kind = engine === "baidu" ? "baidu" : engine === "duckduckgo" || engine === "google" ? "duckduckgo" : "bing";
        const items = parseSearchResults(kind, got.text, got.finalUrl || target).slice(0, 20);
        if (items.length === 0) {
          failures.push(`${engine}: 页面里没有解析出结果块`);
          continue;
        }
        sendJson(res, 200, { ok: true, query, engine, fellBack: engine !== preferred, items, failures });
        return true;
      } catch (err) {
        failures.push(`${engine}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    sendJson(res, 200, { ok: false, query, engine: preferred, fellBack: false, items: [], failures });
    return true;
  }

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
    // 正文抽取走 readability-lite（pageExtract）：直接 strip 整页拿到的是导航条，
    // 模型读到的全是"番剧 国创 纪录片"这类噪音。
    const article = extractArticle(result.html, { maxChars: 30_000 });
    sendJson(res, 200, {
      url: result.finalUrl,
      title: extractHtmlTitle(result.html) || result.finalUrl,
      text: article.text,
      chars: article.chars,
      quality: article.quality,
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
