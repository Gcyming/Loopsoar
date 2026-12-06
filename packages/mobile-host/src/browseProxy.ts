/**
 * AI 浏览器代理：把外站内容取回，以**同源**形式喂给 PWA 里的 iframe。
 *
 * 为什么必须代理，不能直接 iframe src="https://…"：
 *   绝大多数站点带 X-Frame-Options: DENY/SAMEORIGIN 或 CSP frame-ancestors，
 *   浏览器会直接拒绝渲染；这是服务端策略，前端无从绕过。
 *   同源代理只回「内容」、不转发原响应头，拦截面因此消失。
 *   另外 <base href> 指向原始 origin，所以页面里的 CSS/图片/字体仍直接去原站拉，
 *   只有文档本身过代理 —— 这样既绕开拦截面，又不牺牲渲染质量。
 *
 * 安全边界（四条，缺一不可）：
 *   1. 抓取复用 loopsoar-core/websearch 的 SSRF 守卫（assertPublicUrlWithDns，逐跳校验 + DNS 钉扎）。
 *      这里没有直接调 safeFetch：它只产出 text，图片/PDF 会被 UTF-8 解码成乱码，
 *      也拿不到二进制与 content-type。守卫用的是同一个函数，不是「绕开它自己写一个」。
 *      DNS 钉扎是真的钉：连接用 lookup 强制指到校验通过的 IP，重绑定无从下手。
 *   2. 只读 GET，不回写 cookie、不转发任何入站请求头（token 不出宿主）。
 *   3. 响应走 CSP sandbox 且**不给 allow-same-origin**：页面变成不透明 origin，
 *      读不到本应用的 localStorage（里面的 token 是命根子）。
 *      代价是依赖 storage 的站点渲染会退化 —— 这个交换是刻意选的。
 *   4. 单次 8MB 上限：手机上更大的页面既渲染不动也吃流量。
 */
import http from "node:http";
import https from "node:https";
import type { LookupFunction } from "node:net";
import zlib from "node:zlib";
import { MAX_REDIRECTS } from "loopsoar-contracts/security-policy";
import { buildSearchUrl, type SearchEngine } from "loopsoar-contracts/omnibox";
import {
  SSRF_ERROR_PREFIX,
  SsrfBlockedError,
  assertPublicUrlWithDns,
  type IpResolver,
} from "loopsoar-core/websearch";

/** 单次抓取上限：8MB。手机上更大的页面既渲染不动也吃流量。 */
export const BROWSE_MAX_BYTES = 8 * 1024 * 1024;
/** 抓取超时：20s。比 web_search 的 15s 宽一点，门户站点首包常年 5–10s。 */
export const BROWSE_TIMEOUT_MS = 20_000;

/** 允许内嵌的 CSP：允许脚本与表单，但不给 same-origin（见文件头第 3 条）。 */
const SANDBOX_CSP = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox";

/**
 * 搜索引擎：contracts 的三档 + 移动端设置里多出来的 duckduckgo。
 *
 * 为什么不把 duckduckgo 并进 contracts：那是 PC 与移动共用的枚举，
 * 扩枚举会让 PC 的偏好反序列化多一个它渲染不了的取值。本地映射一次即可。
 */
export type BrowseSearchEngine = SearchEngine | "duckduckgo";

export interface BrowseProxyOptions {
  /** 解析域名 → IP（注入 platform.net.resolveIps）。 */
  resolveIps: IpResolver;
  /** 当前设置的搜索引擎（每次请求现取，设置改动即时生效）。 */
  getSearchEngine: () => BrowseSearchEngine;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface BrowseResult {
  ok: boolean;
  /** 上游状态码；ok=false 时固定 502（语义是「代理取不到」）。 */
  status: number;
  finalUrl: string;
  contentType: string;
  /** HTML 走 html（已改写）；其它走 bytes 原样透传。 */
  html?: string;
  bytes?: Uint8Array;
  error?: string;
}

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Uint8Array;
  finalUrl: string;
}

/** HTML 判定：只看 content-type 与前 2KB 头，避免为了一张图片把整个响应读完再判断。 */
function looksHtml(contentType: string, head: string): boolean {
  if (/text\/html|application\/xhtml\+xml/i.test(contentType)) return true;
  if (contentType.length > 0 && !/text\/|application\/xml|application\/json/i.test(contentType)) return false;
  return /^\s*(<!doctype html|<html|<head|<body|<!--)/i.test(head);
}

/**
 * 把连接钉扎到已校验的 IP。
 * 这是防 DNS rebinding 的关键：守卫校验的是「此刻的解析结果」，
 * 若之后再让系统解析一次，攻击者可以在两次解析之间改掉记录。
 * 按主机名连 + 自定义 lookup，证书校验仍对主机名（TLS servername 不变），安全性不下降。
 */
function pinnedLookup(ips: string[]): LookupFunction {
  return ((_hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
    const list = ips.map((ip) => ({ address: ip, family: ip.includes(":") ? 6 : 4 }));
    if (options && options.all) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  }) as unknown as LookupFunction;
}

/** 单次请求：node http/https + lookup 钉扎 + zlib 解压 + 字节上限。 */
function requestOnce(
  url: URL,
  ips: string[],
  timeoutMs: number,
  maxBytes: number,
): Promise<RawResponse> {
  return new Promise<RawResponse>((resolve, reject) => {
    const isHttps = url.protocol === "https:";
    const mod = isHttps ? https : http;
    const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
    let settled = false;
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const req = mod.request(
      {
        protocol: url.protocol,
        hostname,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: url.pathname + url.search,
        method: "GET",
        // 钉扎：命中哪个 IP 由守卫决定，系统 DNS 不再参与
        lookup: pinnedLookup(ips),
        // SNI 与证书校验都用原主机名，钉扎不改变信任链
        servername: isHttps ? hostname : undefined,
        headers: {
          // 不转发任何入站头（尤其 Authorization）；只声明我们接受什么
          "user-agent":
            "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Mobile Safari/537.36 LoopsoarBot/1.0",
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8",
          "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
          // 允许压缩：移动网络下这是最大的省流量手段（也省我们的 8MB 预算）
          "accept-encoding": "gzip, deflate, br",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const headers = res.headers;
        // 3xx 不读正文：交给上层逐跳重新校验
        if (status >= 300 && status < 400 && headers.location) {
          res.resume();
          done(() => resolve({ status, headers, body: new Uint8Array(0), finalUrl: url.toString() }));
          return;
        }

        const encoding = String(headers["content-encoding"] ?? "").toLowerCase();
        const stream = encoding.includes("gzip")
          ? res.pipe(zlib.createGunzip())
          : encoding.includes("br")
            ? res.pipe(zlib.createBrotliDecompress())
            : encoding.includes("deflate")
              ? res.pipe(zlib.createInflate())
              : res;

        const chunks: Buffer[] = [];
        let total = 0;
        const finish = () => {
          done(() => resolve({ status, headers, body: Buffer.concat(chunks), finalUrl: url.toString() }));
        };

        stream.on("data", (chunk: Buffer) => {
          if (total >= maxBytes) return; // 到顶后继续 drain，别让连接卡死
          const room = maxBytes - total;
          const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
          chunks.push(slice);
          total += slice.length;
        });
        stream.on("end", finish);
        stream.on("error", (err: Error) => done(() => reject(err)));
      },
    );

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("抓取超时（" + timeoutMs + "ms）"));
    });
    req.on("error", (err: Error) => done(() => reject(err)));
    req.end();
  });
}

/**
 * 逐跳校验的抓取：重定向每一跳都重新过 SSRF 守卫、重新解析、重新钉扎。
 * 「重定向到内网」是最常见的 SSRF 绕过方式，只在第一跳校验等于没校验。
 */
async function fetchGuarded(rawUrl: string, opts: BrowseProxyOptions): Promise<RawResponse> {
  const timeoutMs = opts.timeoutMs ?? BROWSE_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? BROWSE_MAX_BYTES;
  let current = rawUrl;
  let hops = 0;

  for (;;) {
    const { url, ips } = await assertPublicUrlWithDns(current, opts.resolveIps, { allowLoopback: true });
    if (ips.length === 0) throw new Error("目标主机没有可用 IP");
    const response = await requestOnce(url, ips, timeoutMs, maxBytes);
    if (response.status >= 300 && response.status < 400 && response.headers.location) {
      hops += 1;
      if (hops > MAX_REDIRECTS) throw new SsrfBlockedError("重定向超过最大次数 " + MAX_REDIRECTS);
      current = new URL(String(response.headers.location), url).toString();
      continue;
    }
    return response;
  }
}

/** 按 content-type 里的 charset 解码；GBK/GB18030 站点很常见，认不出就退 UTF-8。 */
function decodeText(bytes: Uint8Array, contentType: string): string {
  const match = /charset\s*=\s*"?([\w-]+)/i.exec(contentType);
  const label = match ? match[1].toLowerCase() : "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/**
 * 就地改写 HTML。三件事都「服务端可判定、不用跑页面脚本」，放这里比注入运行时脚本更快：
 * 脚本本身可能被页面 CSP 挡住，而且那时页面已经白屏了，用户先看到错误。
 */
export function rewriteHtml(html: string, finalUrl: string): string {
  let origin = finalUrl;
  try {
    origin = new URL(finalUrl).origin + "/";
  } catch {
    // finalUrl 畸形：保留原值，base 退化成指向代理自己，至少不比现状更坏
  }
  let out = html;
  // 1) 先删掉站点自带的 <base>：留着会把我们的顶掉，相对路径全部 404
  out = out.replace(/<base\b[^>]*>/gi, "");
  // 2) 删 integrity：我们改写了文档（删 base/target、注入脚本），一旦站点用 SRI
  //    严格校验就会全线拒绝执行，而 UI 上只表现为「白屏且无报错」，最难排查。
  //    注意不能连 crossorigin 一起删 —— 那会让 CORS 资源直接失败。
  out = out.replace(/\s+integrity\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // 3) target=_blank 会拉起系统浏览器窗口，用户回不到应用内；改成同窗导航
  out = out.replace(/\s+target\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
  // 4) 注入 base + 一段「把当前地址/标题回传给宿主」的脚本（胶囊形态靠它显示域名）。
  //    postMessage 用 "*"：ifram 的 origin 是不透明值，宿主无法用 origin 白名单过滤，
  //    接收侧因此必须校验消息形状（__loopsoarBrowse === 1）。
  const injection =
    '<base href="' + origin.replace(/"/g, "%22") + '">' +
    "<script>(function(){try{function p(){try{parent.postMessage({__loopsoarBrowse:1,href:location.href,title:document.title},\"*\")}catch(e){}}" +
    "window.addEventListener(\"load\",p);document.addEventListener(\"click\",function(){setTimeout(p,80)},true);" +
    "}catch(e){}})();<\/script>";
  if (/<head\b[^>]*>/i.test(out)) {
    out = out.replace(/(<head\b[^>]*>)/i, "$1" + injection);
  } else if (/<html\b[^>]*>/i.test(out)) {
    out = out.replace(/(<html\b[^>]*>)/i, "$1" + injection);
  } else {
    out = injection + out;
  }
  return out;
}

/** 抓一个网页；成功返回可内嵌的内容，失败返回可读错误。 */
export async function browseFetch(rawUrl: string, opts: BrowseProxyOptions): Promise<BrowseResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      ok: false,
      status: 502,
      finalUrl: rawUrl,
      contentType: "",
      error: "地址不合法：" + rawUrl.slice(0, 200),
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, status: 502, finalUrl: rawUrl, contentType: "", error: "只支持 http / https" };
  }

  try {
    const got = await fetchGuarded(parsed.toString(), opts);
    const contentType = String(got.headers["content-type"] ?? "");
    const head = decodeText(got.body.subarray(0, 2048), contentType);
    if (looksHtml(contentType, head)) {
      return {
        ok: true,
        status: got.status,
        finalUrl: got.finalUrl,
        contentType: "text/html; charset=utf-8",
        html: rewriteHtml(decodeText(got.body, contentType), got.finalUrl),
      };
    }
    return {
      ok: true,
      status: got.status,
      finalUrl: got.finalUrl,
      contentType: contentType || "application/octet-stream",
      bytes: got.body,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isSsrf = err instanceof SsrfBlockedError || message.startsWith(SSRF_ERROR_PREFIX);
    return {
      ok: false,
      status: 502,
      finalUrl: rawUrl,
      contentType: "",
      error: (isSsrf ? "" : "抓取失败：") + message,
    };
  }
}

/** 地址栏输入不是 URL 时改走搜索：直接 302 到真实搜索引擎（结果页不在宿主里渲染）。 */
/** 抽 <title>：给「就此页问 AI」和浏览器标签用。 */
export function extractHtmlTitle(html: string): string {
  const match = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html);
  if (!match) return "";
  return decodeEntities(match[1]).replace(/\s+/g, " ").trim();
}

const INLINE_SKIP = /<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi;

/**
 * 抽正文：去掉脚本/样式/标签，压空白，截断到 6000 字。
 *
 * 为什么不用 Readability 那一套：移动端只为"让模型看一眼这页讲什么"，
 * 6000 字足够，而完整正文提取要额外几十 KB 的解析器代码。
 * 需要精确正文时走工具侧的 web_fetch（它本来就有更细的处理）。
 */
export function extractHtmlText(html: string, limit = 6000): string {
  const body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  const stripped = body
    .replace(INLINE_SKIP, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(stripped)
    .split("\n")
    .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n")
    .slice(0, limit);
}

/** 最小实体解码：网页标题里 &amp; / &#39; 很常见，不解会显示成源码。 */
function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&amp;/g, "&");
}

/** 地址栏输入不是 URL 时改走搜索：直接 302 到真实搜索引擎（结果页不在宿主里渲染）。 */
export function searchUrlFor(engine: BrowseSearchEngine, query: string): string {
  if (engine === "duckduckgo") {
    return `https://duckduckgo.com/?q=${encodeURIComponent(query.trim())}`;
  }
  return buildSearchUrl(query, engine);
}

/** 代理响应头：不转发任何上游头，只给最小集合 + sandbox CSP。 */
export function browseHeaders(contentType: string, length: number): Record<string, string> {
  return {
    "content-type": contentType,
    "content-length": String(length),
    // 明确不设 X-Frame-Options（对面设了也不转发，我们只回内容）
    "content-security-policy": SANDBOX_CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    // 每次都要新鲜：缓存一个被改写过的 HTML 只会让「刷新」看起来没生效
    "cache-control": "no-store",
  };
}

export { SANDBOX_CSP };
