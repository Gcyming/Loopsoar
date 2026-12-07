/**
 * 内容类路由：技能、记忆、规则、扩展。
 *
 * 这四者在 PC 上分属不同子系统，但在"手机上看一眼 / 改一下"这个层面是同一种东西：
 * 宿主读磁盘 → 返回结构化列表 → 前端展示。它们都不参与对话主链路，
 * 所以统一放在这里，而不是塞进 server.ts 的路由总表。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { MemoryListResponse, SkillResponse, SkillsResponse } from "./protocol.js";
import type { HostMemory } from "./memory.js";
import type { SkillHost } from "./skills.js";
import type { RuleSet } from "./rules.js";
import type { MobileExtensionHost } from "./extensionHost.js";

export interface ContentRouteDeps {
  pathname: string;
  method: string;
  url: URL;
  req: IncomingMessage;
  res: ServerResponse;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  memory: HostMemory;
  skills: SkillHost;
  /** 每次调用都重新读盘：规则文件是用户手改的，缓存会让人以为"改了没生效"。 */
  loadRules: () => RuleSet;
  extensions: MobileExtensionHost;
}

/** 返回 true 表示这条路由已被处理。 */
export async function handleContentRoutes(deps: ContentRouteDeps): Promise<boolean> {
  const { pathname, method, url, sendJson, res, memory, skills, extensions } = deps;

  if (pathname === "/api/skills") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const response: SkillsResponse = {
      skills: skills.list().map((entry) => ({
        name: entry.name,
        description: entry.description,
        source: entry.source,
        path: entry.path,
      })),
    };
    sendJson(res, 200, response);
    return true;
  }

  if (pathname === "/api/skill") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const name = url.searchParams.get("name") ?? "";
    const entry = skills.get(name);
    if (!entry) {
      sendJson(res, 404, { error: "没有这个技能：" + name });
      return true;
    }
    const response: SkillResponse = { name: entry.name, content: entry.body };
    sendJson(res, 200, response);
    return true;
  }

  if (pathname === "/api/memory") {
    if (method === "GET") {
      const query = url.searchParams.get("query") ?? undefined;
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const response: MemoryListResponse = {
        items: memory.list(query, Number.isFinite(limit) ? Math.min(200, Math.max(1, limit)) : 50),
      };
      sendJson(res, 200, response);
      return true;
    }
    if (method === "POST") {
      const body = await deps.readBody();
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (text.length === 0) {
        sendJson(res, 400, { error: "缺少 text" });
        return true;
      }
      const tags = Array.isArray(body.tags) ? body.tags.filter((tag): tag is string => typeof tag === "string") : [];
      const added = memory.add(text, { tags, source: "user" });
      memory.flush();
      sendJson(res, 200, { ok: true, added: added.length });
      return true;
    }
    if (method === "DELETE") {
      const id = url.searchParams.get("id") ?? "";
      sendJson(res, 200, { ok: memory.remove(id), id });
      return true;
    }
    sendJson(res, 405, { error: "方法不允许" });
    return true;
  }

  if (pathname === "/api/rules") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const rules = deps.loadRules();
    sendJson(res, 200, {
      sources: rules.sources.map((source) => ({ id: source.id, chars: source.text.length, text: source.text })),
      // 守卫数量是"规则真的生效了"的证据：只有文本没有守卫，说明语法没被识别。
      guards: rules.guards.length,
      commandGuards: rules.commandGuards.length,
    });
    return true;
  }

  if (pathname === "/api/extensions") {
    if (method === "GET") {
      sendJson(res, 200, { extensions: extensions.list() });
      return true;
    }
    sendJson(res, 405, { error: "方法不允许" });
    return true;
  }

  if (pathname === "/api/extension/start" || pathname === "/api/extension/stop") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await deps.readBody();
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) {
      sendJson(res, 400, { error: "缺少 id" });
      return true;
    }
    if (pathname === "/api/extension/stop") {
      extensions.stop(id);
      sendJson(res, 200, { ok: true });
      return true;
    }
    const view = await extensions.start(id).catch(() => null);
    sendJson(res, view ? 200 : 404, view ? { ok: true, extension: view } : { error: "没有这个扩展" });
    return true;
  }

  if (pathname === "/api/extension/toggle") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await deps.readBody();
    const id = typeof body.id === "string" ? body.id : "";
    const enabled = body.enabled === true;
    if (!id) {
      sendJson(res, 400, { error: "缺少 id" });
      return true;
    }
    extensions.setEnabled(id, enabled);
    if (enabled) await extensions.start(id).catch(() => null);
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
