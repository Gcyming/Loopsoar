/**
 * 移动端工具包：把桌面壳层里「与设备无关」的能力平移到宿主。
 *
 * 原则：能在手机上做的就做，做不到的（浏览器操控、Office 渲染、子代理并发）不注册，
 * 而不是注册一个永远报错的占位工具——模型会对着占位工具反复重试，白烧轮次。
 *
 * 注册清单：
 *   file_read（core 最小集，按平台改写图片提示）、file_write、file_list、grep
 *   web_search、web_fetch
 *   memory_search / memory_add
 *   skill_list / skill_read
 *   todo_write
 *   ask_user
 *   ops_bash / ops_run_code（由 server 注册，需要 ExecEngine）
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolRegistry, ToolResult } from "loopsoar-core/tools/registry";
import { sensitivePathReason } from "loopsoar-core/tools/classifier";
import { safeFetch } from "loopsoar-core/websearch";
import { diffMarkerOrEmpty } from "./artifacts.js";
import {
  formatSearchResults,
  looksLikeBlockPage,
  parseSearchResults,
} from "loopsoar-core/searchResults";
import type { TodoStore } from "./todos.js";
import type { HostMemory } from "./memory.js";
import type { SkillHost } from "./skills.js";
import type { AskBus } from "./askBus.js";

const MAX_READ_BYTES = 512 * 1024;
const MAX_LIST_ENTRIES = 500;
const MAX_GREP_HITS = 200;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".loopsoar", "__pycache__", ".venv"]);
const TEXT_EXT = /.(txt|md|markdown|json|jsonc|ya?ml|toml|ini|conf|cfg|log|csv|tsv|html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|vue|svelte|py|rb|go|rs|java|kt|kts|swift|c|h|cc|cpp|hpp|cs|php|sh|bash|zsh|ps1|bat|cmd|sql|xml|svg|gitignore|env|lock)$/i;

function resolveInside(root: string, relative: string): { ok: true; target: string; rel: string } | { ok: false; reason: string } {
  const rootResolved = path.resolve(root);
  const target = path.resolve(rootResolved, relative || ".");
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    return { ok: false, reason: "路径越界：只能访问工作区内的文件" };
  }
  return { ok: true, target, rel: path.relative(rootResolved, target) || "." };
}

function isProbablyText(file: string, buffer: Buffer): boolean {
  if (TEXT_EXT.test(file)) return true;
  // 前 4KB 出现 NUL 视为二进制
  const probe = buffer.subarray(0, 4096);
  return !probe.includes(0);
}

function diffStat(oldText: string, newText: string): { add: number; del: number } {
  const oldSet = new Map<string, number>();
  for (const line of oldText.split("\n")) oldSet.set(line, (oldSet.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of newText.split("\n")) {
    const count = oldSet.get(line) ?? 0;
    if (count > 0) oldSet.set(line, count - 1);
    else added += 1;
  }
  return { add: added, del: [...oldSet.values()].reduce((sum, n) => sum + n, 0) };
}

export interface ToolPackDeps {
  registry: ToolRegistry;
  workspaceRoot: () => string;
  memory: HostMemory;
  skills: SkillHost;
  todos: TodoStore;
  ask: AskBus;
  searchEngine: () => "bing" | "baidu" | "duckduckgo";
  platform: { net: unknown };
}

export function registerMobileTools(deps: ToolPackDeps): void {
  const { registry, workspaceRoot, memory, skills, todos, ask } = deps;

  // file_read：core 的最小实现把图片提示写死成 browser_screenshot，移动端没有 browser_*，
  // 必须换成「让用户把图片作为附件发送」，否则模型会去调一个不存在的工具。
  registry.register({
    name: "file_read",
    description: "读取工作区内文本文件（支持 offset/limit 分页，单位字符）；图片等二进制文件会提示改用附件",
    permissions: { read: true },
    schema: z.object({
      path: z.string().min(1).max(1000),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(200_000).optional(),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { path?: string; offset?: number; limit?: number };
      const resolved = resolveInside(workspaceRoot(), String(params.path ?? ""));
      if (!resolved.ok) return { ok: false, content: "[错误] " + resolved.reason };
      try {
        const buffer = fs.readFileSync(resolved.target);
        if (!isProbablyText(resolved.target, buffer)) {
          return {
            ok: false,
            content: "[提示] 这是二进制/图片文件，file_read 只能读文本。移动端没有截图工具：请让用户把图片作为附件发送到聊天里（设置 · 高级里可确认图片输入已开启）。",
          };
        }
        const text = buffer.toString("utf8");
        const offset = Math.max(0, params.offset ?? 0);
        const limit = Math.min(MAX_READ_BYTES, params.limit ?? MAX_READ_BYTES);
        const sliced = text.slice(offset, offset + limit);
        const truncated = offset + limit < text.length;
        return {
          ok: true,
          content: truncated
            ? `${sliced}\n\n[已截断] 文件共 ${text.length} 字符，本次读取 ${offset}–${offset + limit}；继续读请传 offset=${offset + limit}`
            : sliced,
        };
      } catch (err) {
        return { ok: false, content: "[错误] 读取失败：" + (err instanceof Error ? err.message : String(err)) };
      }
    },
  });

  registry.register({
    name: "file_write",
    description: "在工作区内新建或覆盖文件（自动建父目录）；返回 +/− 行数摘要",
    permissions: { write: true },
    schema: z.object({ path: z.string().min(1).max(1000), content: z.string().max(2_000_000) }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { path?: string; content?: string };
      const resolved = resolveInside(workspaceRoot(), String(params.path ?? ""));
      if (!resolved.ok) return { ok: false, content: "[错误] " + resolved.reason };
      const guard = sensitivePathReason(resolved.rel);
      if (guard) {
        const label = guard === "sensitive" ? "敏感文件" : "受保护源代码目录";
        return { ok: false, content: `[错误] ${label}不允许直接写入：${resolved.rel}（请让用户手动修改）` };
      }
      try {
        const next = params.content ?? "";
        const old = fs.existsSync(resolved.target) && fs.statSync(resolved.target).isFile()
          ? fs.readFileSync(resolved.target, "utf8").slice(0, 200_000)
          : "";
        fs.mkdirSync(path.dirname(resolved.target), { recursive: true });
        fs.writeFileSync(resolved.target, next, "utf8");
        const stat = diffStat(old, next);
        /**
         * 结果里附上 diff 标记：这是「本轮产物」面板的唯一数据来源。
         * 没有它，UI 只能看到"已写入某文件"这句文本，画不出改动卡（也就没法只挑主要产物）。
         */
        const marker = diffMarkerOrEmpty({ path: resolved.rel, oldText: old, newText: next });
        return {
          ok: true,
          content: `已写入 ${resolved.rel}（+${stat.add} −${stat.del} 行，${next.length} 字符）` + (marker ? "\n" + marker : ""),
        };
      } catch (err) {
        return { ok: false, content: "[错误] 写入失败：" + (err instanceof Error ? err.message : String(err)) };
      }
    },
  });

  registry.register({
    name: "file_list",
    description: "列出工作区内某个目录的文件与子目录（不递归，默认工作区根）",
    permissions: { read: true },
    schema: z.object({ path: z.string().max(1000).optional() }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { path?: string };
      const resolved = resolveInside(workspaceRoot(), String(params.path ?? ""));
      if (!resolved.ok) return { ok: false, content: "[错误] " + resolved.reason };
      try {
        const entries = fs.readdirSync(resolved.target, { withFileTypes: true }).slice(0, MAX_LIST_ENTRIES);
        if (entries.length === 0) return { ok: true, content: `（空目录）${resolved.rel}` };
        const lines = entries.map((entry) => {
          if (entry.isDirectory()) return entry.name + "/";
          try {
            const size = fs.statSync(path.join(resolved.target, entry.name)).size;
            return `${entry.name}  (${size} B)`;
          } catch {
            return entry.name;
          }
        });
        return { ok: true, content: `${resolved.rel} 下共 ${entries.length} 项：\n` + lines.join("\n") };
      } catch (err) {
        return { ok: false, content: "[错误] 列目录失败：" + (err instanceof Error ? err.message : String(err)) };
      }
    },
  });

  registry.register({
    name: "grep",
    description: "在工作区内按正则搜索文本（跳过 node_modules/.git/dist 等目录），返回文件:行号:内容",
    permissions: { read: true },
    schema: z.object({
      pattern: z.string().min(1).max(500),
      path: z.string().max(1000).optional(),
      include: z.string().max(200).optional(),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { pattern?: string; path?: string; include?: string };
      let regex: RegExp;
      try {
        regex = new RegExp(String(params.pattern ?? ""), "g");
      } catch (err) {
        return { ok: false, content: "[错误] 正则不合法：" + (err instanceof Error ? err.message : String(err)) };
      }
      const resolved = resolveInside(workspaceRoot(), String(params.path ?? ""));
      if (!resolved.ok) return { ok: false, content: "[错误] " + resolved.reason };
      const includeRe = params.include ? new RegExp(params.include.replace(/[.+^$${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*"), "i") : null;
      const hits: string[] = [];
      let scanned = 0;
      const walk = (dir: string, depth: number): void => {
        if (hits.length >= MAX_GREP_HITS || depth > 8) return;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (hits.length >= MAX_GREP_HITS) return;
          if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(full, depth + 1);
            continue;
          }
          if (!entry.isFile()) continue;
          if (includeRe && !includeRe.test(entry.name)) continue;
          if (!TEXT_EXT.test(entry.name)) continue;
          let text: string;
          try {
            const stat = fs.statSync(full);
            if (stat.size > 2 * 1024 * 1024) continue;
            text = fs.readFileSync(full, "utf8");
          } catch {
            continue;
          }
          scanned += 1;
          const lines = text.split("\n");
          for (let i = 0; i < lines.length; i += 1) {
            regex.lastIndex = 0;
            if (!regex.test(lines[i] ?? "")) continue;
            hits.push(`${path.relative(workspaceRoot(), full)}:${i + 1}:${(lines[i] ?? "").slice(0, 240)}`);
            if (hits.length >= MAX_GREP_HITS) return;
          }
        }
      };
      walk(resolved.target, 0);
      if (hits.length === 0) return { ok: true, content: `没有匹配（扫描 ${scanned} 个文件）` };
      return {
        ok: true,
        content: hits.join("\n") + (hits.length >= MAX_GREP_HITS ? `\n…已达 ${MAX_GREP_HITS} 条上限` : ""),
      };
    },
  });

  registry.register({
    name: "web_search",
    description: "联网搜索网页，返回标题/链接/摘要（Bing 或 DuckDuckGo）",
    permissions: { network: true },
    schema: z.object({ query: z.string().min(1).max(500), maxResults: z.number().int().min(1).max(10).optional() }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { query?: string; maxResults?: number };
      const query = String(params.query ?? "").trim();
      if (!query) return { ok: false, content: "[错误] 缺少 query" };
      /**
       * 引擎链：用户选的在前，其它作为兜底。
       *
       * 排查报告的核心结论之一是「没有任何可用备份」——Bing 一旦返回降级页就没救。
       * 而三个引擎失败的原因各不相同（Bing 结构波动、百度是 JS 渲染、DDG 可能被 DNS 污染），
       * 所以一个失败时换另一个往往就成。顺序尊重用户选择，只把兜底放后面。
       */
      const preferred: "bing" | "baidu" | "duckduckgo" = deps.searchEngine();
      const chain = [preferred, ...(["bing", "baidu", "duckduckgo"] as const).filter((e) => e !== preferred)];
      const urlOf = (engine: "bing" | "baidu" | "duckduckgo", q: string): string =>
        engine === "duckduckgo"
          ? `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`
          : engine === "baidu"
            ? `https://www.baidu.com/s?wd=${encodeURIComponent(q)}`
            : `https://www.bing.com/search?q=${encodeURIComponent(q)}`;
      const maxResults = params.maxResults ?? 5;
      try {
        // 依次尝试引擎链；每个引擎最多 2 次（Bing 的结构波动是概率性的，重试常能出结果）
        const failures: string[] = [];
        for (const engine of chain) {
          const url = urlOf(engine, query);
          for (let attempt = 0; attempt < 2; attempt += 1) {
            const response = await safeFetch(url, { timeoutMs: 15_000, maxChars: 400_000 }, deps.platform as { net: never });
            if (response.status < 200 || response.status >= 300) {
              failures.push(`${engine}: HTTP ${response.status}`);
              continue;
            }
            if (response.text.trim().length === 0) {
              failures.push(`${engine}: 响应体为空`);
              continue;
            }
            if (looksLikeBlockPage(response.text)) {
              failures.push(`${engine}: 反爬/验证页`);
              break;
            }
            const results = parseSearchResults(engine, response.text, response.finalUrl || url).slice(0, maxResults);
            if (results.length === 0) {
              failures.push(`${engine}: 页面里没有解析出结果块`);
              continue;
            }
            // 回退时明确告知：模型据此知道结果来自哪个引擎，用户也能看出首选引擎当前不可用
            const note = engine === preferred ? "" : `\n（引擎 ${preferred} 未取到结果，已回退到 ${engine}）`;
            return { ok: true, content: formatSearchResults(results) + note };
          }
        }
        return {
          ok: false,
          content:
            `[搜索未取到结果] 已尝试 ${chain.join(" / ")}：` +
            failures.slice(-4).join("；") +
            "。建议：换更短的关键词，或直接用 web_fetch 打开已知网址。",
        };
      } catch (err) {
        return { ok: false, content: "[错误] " + (err instanceof Error ? err.message : String(err)) };
      }
    },
  });

  registry.register({
    name: "web_fetch",
    description: "抓取一个网页并返回正文文本（去标签，最长 60k 字符）",
    permissions: { network: true },
    schema: z.object({ url: z.string().min(4).max(2000) }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { url?: string };
      const url = String(params.url ?? "").trim();
      if (!/^https?:\/\//i.test(url)) return { ok: false, content: "[错误] 只支持 http/https 地址" };
      try {
        const response = await safeFetch(url, { timeoutMs: 20_000, maxChars: 400_000 }, deps.platform as { net: never });
        const text = htmlToText(response.text).slice(0, 60_000);
        return {
          ok: response.status >= 200 && response.status < 400,
          content: `HTTP ${response.status}  ${response.finalUrl}\n\n${text || "（无正文）"}`,
        };
      } catch (err) {
        return { ok: false, content: "[错误] " + (err instanceof Error ? err.message : String(err)) };
      }
    },
  });

  registry.register({
    name: "memory_search",
    description: "在本机记忆库里检索与关键词相关的既往事实",
    permissions: { read: true },
    schema: z.object({ query: z.string().min(1).max(300), limit: z.number().int().min(1).max(20).optional() }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { query?: string; limit?: number };
      const items = memory.list({ query: String(params.query ?? ""), limit: params.limit ?? 8 });
      if (items.length === 0) return { ok: true, content: "没有命中记忆。" };
      return {
        ok: true,
        content: items.map((item, index) => `${index + 1}. [${item.id}] ${item.text}${item.tags.length ? `（${item.tags.join("/")}）` : ""}`).join("\n"),
      };
    },
  });

  registry.register({
    name: "memory_add",
    description: "把一条值得长期记住的事实写进本机记忆库",
    // 写记忆不是"读"：权限必须如实声明 write，否则权限面板里会把它算成只读工具，
    // 用户勾掉"写入"之后仍然能改记忆——那是一条看得见的假边界。
    permissions: { write: true },
    schema: z.object({
      text: z.string().min(1).max(2000),
      tags: z.array(z.string().max(40)).max(8).optional(),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { text?: string; tags?: string[] };
      const text = String(params.text ?? "").trim();
      if (!text) return { ok: false, content: "[错误] 缺少 text" };
      const added = memory.add(text, { tags: params.tags ?? [], source: "agent" });
      if (added.length === 0) return { ok: true, content: "已存在的相近记忆被更新（未新增条目）。" };
      return { ok: true, content: `已记住（${added[0]?.id ?? "?"}）：${text.slice(0, 200)}` };
    },
  });

  registry.register({
    name: "memory_update",
    description: "修改已有记忆（按 id）：可改内容/分类/标签/重要度，至少给一个字段",
    permissions: { write: true },
    schema: z.object({
      id: z.string().min(1).max(80),
      text: z.string().min(1).max(2000).optional(),
      category: z.string().min(1).max(40).optional(),
      tags: z.array(z.string().max(40)).max(8).optional(),
      importance: z.number().int().min(1).max(10).optional(),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as {
        id?: string;
        text?: string;
        category?: string;
        tags?: string[];
        importance?: number;
      };
      const id = String(params.id ?? "").trim();
      if (!id) return { ok: false, content: "[错误] 缺少 id" };
      const item = memory.update(id, {
        ...(params.text !== undefined ? { text: params.text.trim() } : {}),
        ...(params.category !== undefined ? { category: params.category.trim() } : {}),
        ...(params.tags !== undefined ? { tags: params.tags } : {}),
        ...(params.importance !== undefined ? { importance: params.importance } : {}),
      });
      if (!item) return { ok: false, content: "没有这条记忆：" + id };
      memory.flush();
      return { ok: true, content: "已更新：" + item.text.slice(0, 200) };
    },
  });

  registry.register({
    name: "memory_delete",
    description: "删除一条记忆（按 id，物理删除）。只在用户明确要求遗忘时使用；先 memory_search 确认 id。",
    permissions: { write: true },
    schema: z.object({ id: z.string().min(1).max(80) }),
    execute: async (ctx): Promise<ToolResult> => {
      const id = String((ctx.params as { id?: string })?.id ?? "").trim();
      if (!id) return { ok: false, content: "[错误] 缺少 id" };
      const ok = memory.remove(id);
      memory.flush();
      return ok ? { ok: true, content: "已删除 " + id } : { ok: false, content: "没有这条记忆：" + id };
    },
  });

  registry.register({
    name: "skill_list",
    description: "列出本机已安装的技能（SKILL.md 名称与用途）",
    permissions: { read: true },
    schema: z.object({}),
    execute: async (): Promise<ToolResult> => {
      const list = skills.list();
      if (list.length === 0) return { ok: true, content: "本机还没有安装技能（把 SKILL.md 放进 数据目录/skills/<名字>/）。" };
      return { ok: true, content: list.map((item) => `- ${item.name}：${item.description || "（无描述）"}`).join("\n") };
    },
  });

  registry.register({
    name: "skill_read",
    description: "读取某个技能的完整 SKILL.md 正文",
    permissions: { read: true },
    schema: z.object({ name: z.string().min(1).max(120) }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { name?: string };
      const entry = skills.get(String(params.name ?? ""));
      if (!entry) return { ok: false, content: `[错误] 没有这个技能：${params.name}` };
      return { ok: true, content: entry.body };
    },
  });

  registry.register({
    name: "todo_write",
    description: "写入/替换当前会话的待办清单（每项 content + status: pending|in_progress|completed），用户界面会实时显示",
    permissions: { read: true },
    schema: z.object({
      todos: z
        .array(
          z.object({
            content: z.string().min(1).max(200),
            status: z.enum(["pending", "in_progress", "completed"]),
          }),
        )
        .max(40),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { todos?: unknown };
      const sessionId = ctx.sessionId ?? "default";
      const next = todos.replace(sessionId, params.todos);
      if (next.length === 0) return { ok: true, content: "待办已清空。" };
      const done = next.filter((item) => item.status === "completed").length;
      return {
        ok: true,
        content: `待办已更新（${done}/${next.length} 完成）：\n` + next.map((item) => `- [${item.status}] ${item.content}`).join("\n"),
      };
    },
  });

  registry.register({
    name: "ask_user",
    description: "向用户提问并等待回答（手机上弹卡片）；options 给定时是可选项，用户也可以自由输入",
    permissions: { read: true },
    schema: z.object({
      question: z.string().min(1).max(1000),
      header: z.string().max(60).optional(),
      options: z.array(z.string().max(120)).max(6).optional(),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { question?: string; header?: string; options?: string[] };
      const question = String(params.question ?? "").trim();
      if (!question) return { ok: false, content: "[错误] 缺少 question" };
      const result = await ask.ask({
        question,
        ...(params.header ? { header: params.header } : {}),
        ...(params.options && params.options.length > 0 ? { options: params.options } : {}),
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : {}),
      });
      if (!result.answered) return { ok: true, content: "[用户未回答] 没有得到答复（超时或跳过）。请基于合理默认继续，并在回复里说明你假定了什么。" };
      return { ok: true, content: "[用户回答] " + result.answer };
    },
  });
}

/* ────────────────────────── HTML → 文本 / 结果页解析 ────────────────────────── */

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…",
  mdash: "—", ndash: "–", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", middot: "·",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (raw, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : raw;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : raw;
    }
    return ENTITIES[body.toLowerCase()] ?? raw;
  });
}

function stripTags(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function htmlToText(html: string): string {
  return stripTags(html);
}

function attrOf(attrs: string, name: string): string {
  const match = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(attrs);
  return match ? (match[2] ?? match[3] ?? "") : "";
}

function resolveHref(href: string, baseUrl: string): string | null {
  const raw = decodeEntities(href.trim());
  if (!raw || /^(?:javascript|mailto|data|tel|file):/i.test(raw)) return null;
  try {
    const url = new URL(raw.startsWith("//") ? "https:" + raw : raw, baseUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

function parseBing(html: string): string[] {
  const out: string[] = [];
  const blockRe = /<li\b([^>]*)>([\s\S]*?)<\/li>/gi;
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(html)) !== null) {
    if (!/\bb_algo\b/.test(attrOf(match[1] ?? "", "class"))) continue;
    const block = match[2] ?? "";
    const titleMatch = /<h2\b[^>]*>[\s\S]*?<a\b([^>]*)>([\s\S]*?)<\/a>/i.exec(block);
    if (!titleMatch) continue;
    const url = resolveHref(attrOf(titleMatch[1] ?? "", "href"), "https://www.bing.com/");
    if (!url) continue;
    const title = stripTags(titleMatch[2] ?? "") || url;
    const p = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    const snippet = p ? stripTags(p[1] ?? "").slice(0, 300) : "";
    out.push(`${out.length + 1}. ${title}\n   ${url}${snippet ? "\n   " + snippet : ""}`);
    if (out.length >= 10) break;
  }
  return out;
}

function parseDdg(html: string): string[] {
  const out: string[] = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRe.exec(html)) !== null) {
    if (!/\bresult__a\b/.test(attrOf(match[1] ?? "", "class"))) continue;
    const href = attrOf(match[1] ?? "", "href");
    let url = resolveHref(href, "https://html.duckduckgo.com/");
    if (!url) continue;
    try {
      const parsed = new URL(url);
      if (parsed.hostname.endsWith("duckduckgo.com") && parsed.pathname === "/l/") {
        const target = parsed.searchParams.get("uddg");
        if (target) url = decodeURIComponent(target);
      }
    } catch {
      // 保留原链接
    }
    const title = stripTags(match[2] ?? "") || url;
    const tail = html.slice(anchorRe.lastIndex, anchorRe.lastIndex + 2000);
    const snippetMatch = /class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/i.exec(tail);
    const snippet = snippetMatch ? stripTags(snippetMatch[1] ?? "").slice(0, 300) : "";
    out.push(`${out.length + 1}. ${title}\n   ${url}${snippet ? "\n   " + snippet : ""}`);
    if (out.length >= 10) break;
  }
  return out;
}

export { htmlToText };
