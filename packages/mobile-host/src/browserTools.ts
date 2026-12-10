/**
 * 文本模式浏览器：让模型能"点着链接浏览"，而不是只能一次性抓一页。
 *
 * 为什么不是真的浏览器：手机端页面跑在 WebView 的 iframe 里，宿主进程碰不到它的 DOM
 * （跨进程 + CSP 双隔离）。与其给一个只会截图、点不动的假浏览器，不如做**文本浏览器**：
 * 抓 HTML → 抽正文与链接 → 给链接编号（#e1、#e2）→ 按编号跳转。
 *
 * 这样"浏览"这件事是真的：能顺着链接一层层走下去、能回退、能看当前页讲什么。
 * 代价是看不到画面、点不了 JS 按钮——所以名字和说明里都写清楚，不让模型误以为能点任意元素。
 */
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "loopsoar-core/tools/registry";
import { browseFetch, extractHtmlText, extractHtmlTitle, type BrowseProxyOptions } from "./browseProxy.js";

interface LinkRef {
  ref: string;
  text: string;
  href: string;
}

interface PageState {
  url: string;
  title: string;
  text: string;
  links: LinkRef[];
}

/** 每个会话一份浏览历史：共用一份会让两个对话互相踩页面。 */
type SessionState = {
  current: PageState | null;
  back: PageState[];
  /** 前进栈：back 弹出来的页面；新导航时清空（与浏览器语义一致）。 */
  forward: PageState[];
};

const MAX_LINKS = 60;

/** 抽链接：只保留 http(s) 与站内相对链接，去重、去空文本、跳过锚点。 */
export function extractLinks(html: string, baseUrl: string): LinkRef[] {
  const out: LinkRef[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const attrs = match[1] ?? "";
    const rawHref = /href\s*=\s*["\']([^"\']*)["\']/i.exec(attrs)?.[1] ?? "";
    if (!rawHref || rawHref.startsWith("#") || /^(javascript|mailto|tel):/i.test(rawHref)) continue;
    const text = (match[2] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    // 单字链接也算（"更多"的「>」除外——纯符号没有信息量，跳过）
    if (text.length === 0 || (text.length === 1 && /^[>›»·|/]$/.test(text))) continue;
    let href: string;
    try { href = new URL(rawHref, baseUrl).toString(); } catch { continue; }
    if (!/^https?:/i.test(href)) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    out.push({ ref: "#e" + (out.length + 1), text: text.slice(0, 120), href });
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

function renderPage(page: PageState, textLimit: number): string {
  const head = "【当前页】" + (page.title ? page.title + " — " : "") + page.url;
  const body = page.text.length > textLimit ? page.text.slice(0, textLimit) + "\n…（正文更长，已截断）" : page.text;
  const links = page.links.length === 0
    ? "【链接】这一页没有可跟进的链接。"
    : "【链接】点它用 browser_click，或在参数里直接给 href：\n" +
      page.links.map((link) => link.ref + " " + link.text + " → " + link.href).join("\n");
  return head + "\n\n" + body + "\n\n" + links;
}

export interface BrowserToolsOptions {
  browse: BrowseProxyOptions;
}

export function createBrowserTools(opts: BrowserToolsOptions): ToolDefinition[] {
  /**
   * 每会话一份浏览状态。必须封顶：会话会一直建，Map 不封顶就是慢性内存泄漏
   * （缓存一页正文 + 链接表，几十个会话就是几 MB）。
   * 超过上限时丢最早用过的那份——丢了只是"回到起点"，不会出错。
   */
  const MAX_SESSIONS = 16;
  const sessions = new Map<string, SessionState>();
  const stateOf = (sessionId: string): SessionState => {
    const existing = sessions.get(sessionId);
    if (existing) {
      // 重新插入让它在 Map 里"变新"，实现 LRU 淘汰
      sessions.delete(sessionId);
      sessions.set(sessionId, existing);
      return existing;
    }
    const state: SessionState = { current: null, back: [], forward: [] };
    sessions.set(sessionId, state);
    if (sessions.size > MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      if (oldest !== undefined) sessions.delete(oldest);
    }
    return state;
  };

  const load = async (url: string): Promise<{ ok: true; page: PageState } | { ok: false; error: string }> => {
    const result = await browseFetch(url, opts.browse);
    if (!result.ok) return { ok: false, error: result.error ?? "取不到这个地址" };
    if (result.html === undefined) {
      return { ok: false, error: "这不是网页（" + result.contentType + "），浏览器只处理 HTML；要下载文件用 web_fetch 或 curl。" };
    }
    const html = result.html;
    return {
      ok: true,
      page: {
        url: result.finalUrl,
        title: extractHtmlTitle(html),
        text: extractHtmlText(html, 12_000),
        links: extractLinks(html, result.finalUrl),
      },
    };
  };

  const openTool: ToolDefinition = {
    name: "browser_navigate",
    description:
      "在文本浏览器里打开一个网址：返回标题、正文与带编号的链接（#e1、#e2…）。" +
      "适合顺着链接浏览多个页面；不需要交互时用 web_fetch 更省 token。看不到画面，也不能点 JS 按钮。",
    permissions: { network: true },
    schema: z.object({ url: z.string().min(4).max(2000) }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z.object({ url: z.string().min(4).max(2000) }).safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：url 必填", error: "invalid_params" };
      const raw = parsed.data.url.trim();
      const url = /^https?:\/\//i.test(raw) ? raw : "https://" + raw;
      const loaded = await load(url);
      if (!loaded.ok) return { ok: false, content: "[打开失败] " + loaded.error, error: "navigate_failed" };
      const state = stateOf(ctx.sessionId ?? ctx.agentId);
      if (state.current) state.back.push(state.current);
      if (state.back.length > 20) state.back.shift();
      state.forward = [];
      state.current = loaded.page;
      return { ok: true, content: renderPage(loaded.page, 6000) };
    },
  };

  const clickTool: ToolDefinition = {
    name: "browser_click",
    description: "跟进当前页上的一个链接（用 #eN 编号或直接给完整 URL），返回新页面。",
    permissions: { network: true },
    schema: z.object({ ref: z.string().min(1).max(2000) }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z.object({ ref: z.string().min(1).max(2000) }).safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：ref 必填（#e1 或 URL）", error: "invalid_params" };
      const state = stateOf(ctx.sessionId ?? ctx.agentId);
      const raw = parsed.data.ref.trim();
      let target = raw;
      if (!/^https?:\/\//i.test(raw)) {
        const hit = state.current?.links.find((link) => link.ref === raw);
        if (!hit) {
          return {
            ok: false,
            content: "[无法点击] 当前页没有 " + raw + "。先 browser_snapshot 看一下最新链接（页面可能已变）。",
            error: "stale_ref",
          };
        }
        target = hit.href;
      }
      const loaded = await load(target);
      if (!loaded.ok) return { ok: false, content: "[打开失败] " + loaded.error, error: "navigate_failed" };
      if (state.current) state.back.push(state.current);
      if (state.back.length > 20) state.back.shift();
      state.forward = [];
      state.current = loaded.page;
      return { ok: true, content: renderPage(loaded.page, 6000) };
    },
  };

  const snapshotTool: ToolDefinition = {
    name: "browser_snapshot",
    description: "重新列出当前页的标题、正文与链接（页面可能已变，点链接前先看这个）。",
    permissions: { read: true },
    schema: z.object({}).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const state = stateOf(ctx.sessionId ?? ctx.agentId);
      if (!state.current) return { ok: false, content: "还没有打开任何页面，先用 browser_navigate。", error: "no_page" };
      return { ok: true, content: renderPage(state.current, 8000) };
    },
  };

  const backTool: ToolDefinition = {
    name: "browser_back",
    description: "回到上一页（文本浏览器有自己的历史栈）。",
    permissions: { read: true },
    schema: z.object({}).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const state = stateOf(ctx.sessionId ?? ctx.agentId);
      const previous = state.back.pop();
      if (!previous) return { ok: false, content: "没有上一页了。", error: "no_history" };
      if (state.current) state.forward.push(state.current);
      state.current = previous;
      return { ok: true, content: renderPage(previous, 6000) };
    },
  };

  const forwardTool: ToolDefinition = {
    name: "browser_forward",
    description: "前进到下一页（用 browser_back 回退之后可用）。",
    permissions: { read: true },
    schema: z.object({}).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const state = stateOf(ctx.sessionId ?? ctx.agentId);
      const next = state.forward.pop();
      if (!next) return { ok: false, content: "没有可前进的页面（新导航会清空前进栈）。", error: "no_forward" };
      if (state.current) state.back.push(state.current);
      state.current = next;
      return { ok: true, content: renderPage(next, 6000) };
    },
  };

  const reloadTool: ToolDefinition = {
    name: "browser_reload",
    description: "重新抓取当前页（内容可能已更新）。",
    permissions: { network: true },
    schema: z.object({}).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const state = stateOf(ctx.sessionId ?? ctx.agentId);
      if (!state.current) return { ok: false, content: "还没有打开任何页面，先用 browser_navigate。", error: "no_page" };
      const loaded = await load(state.current.url);
      if (!loaded.ok) return { ok: false, content: "[刷新失败] " + loaded.error, error: "navigate_failed" };
      state.current = loaded.page;
      return { ok: true, content: renderPage(loaded.page, 6000) };
    },
  };

  const scrollTool: ToolDefinition = {
    name: "browser_scroll",
    description:
      "在文本浏览器里滚动：按字符偏移读后面的正文（没有像素视口，滚动即翻页）。" +
      "返回新的一段正文与剩余量。",
    permissions: { read: true },
    schema: z
      .object({ pages: z.number().int().min(1).max(20).optional(), chars: z.number().int().min(200).max(8000).optional() })
      .strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z
        .object({ pages: z.number().int().min(1).max(20).optional(), chars: z.number().int().min(200).max(8000).optional() })
        .safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误", error: "invalid_params" };
      const state = stateOf(ctx.sessionId ?? ctx.agentId);
      if (!state.current) return { ok: false, content: "还没有打开任何页面，先用 browser_navigate。", error: "no_page" };
      const step = (parsed.data.chars ?? 2000) * (parsed.data.pages ?? 1);
      const text = state.current.text;
      const offset = Math.min(text.length, step);
      const slice = text.slice(offset, offset + (parsed.data.chars ?? 2000));
      const rest = text.length - offset - slice.length;
      return {
        ok: true,
        content:
          "【" + (state.current.title || state.current.url) + "】" + offset + "–" + (offset + slice.length) + " / " + text.length + "\n" +
          slice +
          (rest > 0 ? "\n…（还有 " + rest + " 字符）" : "\n（已到末尾）"),
      };
    },
  };

  const readTool: ToolDefinition = {
    name: "browser_read",
    description: "只读当前页的正文（不带链接列表），适合长文细读。",
    permissions: { read: true },
    schema: z.object({ offset: z.number().int().min(0).optional(), limit: z.number().int().min(200).max(20000).optional() }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z
        .object({ offset: z.number().int().min(0).optional(), limit: z.number().int().min(200).max(20000).optional() })
        .safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误", error: "invalid_params" };
      const state = stateOf(ctx.sessionId ?? ctx.agentId);
      if (!state.current) return { ok: false, content: "还没有打开任何页面，先用 browser_navigate。", error: "no_page" };
      const offset = parsed.data.offset ?? 0;
      const limit = parsed.data.limit ?? 8000;
      const slice = state.current.text.slice(offset, offset + limit);
      const rest = state.current.text.length - (offset + slice.length);
      return {
        ok: true,
        content: "【" + (state.current.title || state.current.url) + "】\n" + slice + (rest > 0 ? "\n…（还有 " + rest + " 字符，用 offset 继续）" : ""),
      };
    },
  };

  return [openTool, clickTool, snapshotTool, backTool, forwardTool, reloadTool, scrollTool, readTool];
}
