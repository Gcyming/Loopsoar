/**
 * 会话与工作区路由。
 *
 * 从 server.ts 抽出来的原因：这六条（列表/删除/改名 + 工作区列表/新建/登记）都是
 * "围绕会话元数据的一次性读写"，逻辑彼此相似、与请求管线顺序无关；
 * 摊在总表里只是让总表变长，读的人还得在 1600 行里跳。
 */
import type { ServerResponse } from "node:http";
import type { MobileSessionSummary, WsKernelServerMessage } from "./protocol.js";
import type { WorkspaceInfo } from "./workspaces.js";

export interface SessionRouteDeps {
  pathname: string;
  method: string;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  res: ServerResponse;
  /** 全部会话 id（含已删除标记之外的）。 */
  allSessionIds: () => string[];
  summarizeSession: (sessionId: string) => MobileSessionSummary;
  validSessionId: (raw: unknown) => string | undefined;
  isActive: (sessionId: string) => boolean;
  deleteSession: (sessionId: string) => void;
  renameSession: (sessionId: string, title: string) => void;
  listWorkspaces: () => WorkspaceInfo[];
  /** 建目录/登记目录：同步实现也允许（宿主侧就是同步的）。 */
  createWorkspace: (name: string) => WorkspaceInfo | Promise<WorkspaceInfo>;
  addWorkspace: (dir: string) => WorkspaceInfo | Promise<WorkspaceInfo>;
  broadcast: (frame: WsKernelServerMessage) => void;
}

/** 返回 true 表示这条路由已被处理。 */
export async function handleSessionRoutes(deps: SessionRouteDeps): Promise<boolean> {
  const { pathname, method, readBody, sendJson, res } = deps;

  if (pathname === "/api/sessions") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const sessions = deps
      .allSessionIds()
      .map((sessionId) => deps.summarizeSession(sessionId))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    sendJson(res, 200, { sessions });
    return true;
  }

  if (pathname === "/api/session/delete") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const sessionId = deps.validSessionId(body.sessionId);
    if (!sessionId) {
      sendJson(res, 400, { error: "sessionId 缺失或不合法" });
      return true;
    }
    if (deps.isActive(sessionId)) {
      sendJson(res, 409, { error: "该会话正在生成回复，请先停止" });
      return true;
    }
    deps.deleteSession(sessionId);
    deps.broadcast({ type: "session/updated", sessionId });
    sendJson(res, 200, { ok: true, sessionId });
    return true;
  }

  if (pathname === "/api/session/rename") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const sessionId = deps.validSessionId(body.sessionId);
    const title = typeof body.title === "string" ? body.title.trim().slice(0, 80) : "";
    if (!sessionId) {
      sendJson(res, 400, { error: "sessionId 缺失或不合法" });
      return true;
    }
    deps.renameSession(sessionId, title);
    deps.broadcast({ type: "session/updated", sessionId });
    sendJson(res, 200, { ok: true, sessionId, title });
    return true;
  }

  if (pathname === "/api/workspaces") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    sendJson(res, 200, { workspaces: deps.listWorkspaces() });
    return true;
  }

  if (pathname === "/api/workspace/create" || pathname === "/api/workspace/add") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    try {
      if (pathname === "/api/workspace/create") {
        const name = typeof body.name === "string" ? body.name.trim() : "";
        if (!name) {
          sendJson(res, 400, { error: "缺少工作区名称" });
          return true;
        }
        const created = await deps.createWorkspace(name);
        sendJson(res, 200, { ok: true, workspace: created });
        return true;
      }
      const dir = typeof body.path === "string" ? body.path : "";
      if (!dir) {
        sendJson(res, 400, { error: "缺少目录路径" });
        return true;
      }
      const added = await deps.addWorkspace(dir);
      sendJson(res, 200, { ok: true, workspace: added });
      return true;
    } catch (err) {
      // 目录不存在/越界/不是目录都在 add 里判过，这里统一回 400 让前端能显示原因。
      sendJson(res, 400, { error: err instanceof Error ? err.message : "登记工作区失败" });
      return true;
    }
  }

  return false;
}
