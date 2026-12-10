/**
 * 浏览器数据路由：收藏夹 / 历史 / 下载记录 / 默认主页。
 *
 * 单独成文件的原因与其它 routes 模块一致：server.ts 是总表，这些是
 * "围绕一份持久化数据的 CRUD"，摊进总表只会让它更长。
 */
import type { ServerResponse } from "node:http";
import type { BrowserStore } from "./browserStore.js";

export interface BrowserRouteDeps {
  pathname: string;
  method: string;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  res: ServerResponse;
  store: BrowserStore;
}

export async function handleBrowserRoutes(deps: BrowserRouteDeps): Promise<boolean> {
  const { pathname, method, readBody, sendJson, res, store } = deps;
  if (!pathname.startsWith("/api/browser/")) return false;

  if (pathname === "/api/browser/state") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    sendJson(res, 200, store.snapshot());
    return true;
  }

  if (pathname === "/api/browser/home") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const url = typeof body.url === "string" ? body.url : "";
    sendJson(res, 200, { ok: true, home: store.setHome(url) });
    return true;
  }

  if (pathname === "/api/browser/visit") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const url = typeof body.url === "string" ? body.url : "";
    const title = typeof body.title === "string" ? body.title : "";
    if (!url) {
      sendJson(res, 400, { error: "缺少 url" });
      return true;
    }
    store.recordVisit(url, title);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (pathname === "/api/browser/shortcut") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const url = typeof body.url === "string" ? body.url : "";
    const title = typeof body.title === "string" ? body.title : "";
    const created = deps.store.addShortcut(url, title);
    sendJson(res, created ? 200 : 409, { ok: Boolean(created), state: deps.store.snapshot() });
    return true;
  }

  if (pathname === "/api/browser/shortcut/remove") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const id = typeof body.id === "string" ? body.id : "";
    const removed = deps.store.removeShortcut(id);
    sendJson(res, removed ? 200 : 404, { ok: removed, state: deps.store.snapshot() });
    return true;
  }

  if (pathname === "/api/browser/bookmark") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const url = typeof body.url === "string" ? body.url : "";
    const title = typeof body.title === "string" ? body.title : "";
    if (!url) {
      sendJson(res, 400, { error: "缺少 url" });
      return true;
    }
    const bookmark = store.addBookmark(url, title);
    // 已收藏过：返回现有状态而不是报错（收藏按钮是开关语义）
    sendJson(res, 200, { ok: true, added: bookmark !== null, bookmarks: store.snapshot().bookmarks });
    return true;
  }

  if (pathname === "/api/browser/bookmark/remove") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const id = typeof body.id === "string" ? body.id : "";
    sendJson(res, 200, { ok: store.removeBookmark(id), bookmarks: store.snapshot().bookmarks });
    return true;
  }

  if (pathname === "/api/browser/history/clear") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    sendJson(res, 200, { ok: true, cleared: store.clearHistory() });
    return true;
  }

  if (pathname === "/api/browser/history/remove") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const id = typeof body.id === "string" ? body.id : "";
    sendJson(res, 200, { ok: store.removeHistory(id), history: store.snapshot().history });
    return true;
  }

  if (pathname === "/api/browser/downloads/clear") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    sendJson(res, 200, { ok: true, cleared: store.clearDownloads() });
    return true;
  }

  sendJson(res, 404, { error: "未找到该接口" });
  return true;
}
