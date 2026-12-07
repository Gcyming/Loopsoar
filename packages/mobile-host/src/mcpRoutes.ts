/**
 * MCP 的路由与装配。
 *
 * 单独成文件的原因与 modelProbeRoutes 一样：server.ts 是路由总表，已贴着体量上限；
 * 而 MCP 有"增删改查 + 连接/断开"一组动作，自带一个小状态机，
 * 摊在总表里会把两边都搅浑。
 */
import type { ServerResponse } from "node:http";
import type { McpHost } from "./mcpHost.js";

export interface McpRouteDeps {
  pathname: string;
  method: string;
  url: URL;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  res: ServerResponse;
  mcp: McpHost;
}

/** 返回 true 表示这条路由已被处理。 */
export async function handleMcpRoutes(deps: McpRouteDeps): Promise<boolean> {
  const { pathname, method, url, readBody, sendJson, res, mcp } = deps;
  if (!pathname.startsWith("/api/mcp")) return false;

  if (pathname === "/api/mcp") {
    if (method === "GET") {
      sendJson(res, 200, { ok: true, servers: mcp.list() });
      return true;
    }
    if (method === "POST") {
      const body = await readBody();
      try {
        const info = mcp.add(body as never);
        // 新增后立刻尝试连接：用户点了"添加"就该看到它能不能跑起来，
        // 而不是再点一次"连接"才发现命令写错。
        void mcp.connect(info.id).catch(() => {});
        sendJson(res, 200, { ok: true, server: info });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : "配置不合法" });
      }
      return true;
    }
    sendJson(res, 405, { error: "方法不允许" });
    return true;
  }

  if (pathname === "/api/mcp/remove") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const id = typeof body.id === "string" ? body.id : "";
    if (!id) {
      sendJson(res, 400, { error: "缺少 id" });
      return true;
    }
    sendJson(res, 200, { ok: mcp.remove(id) });
    return true;
  }

  if (pathname === "/api/mcp/connect" || pathname === "/api/mcp/disconnect") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const id = typeof body.id === "string" ? body.id : url.searchParams.get("id") ?? "";
    if (!id) {
      sendJson(res, 400, { error: "缺少 id" });
      return true;
    }
    if (pathname === "/api/mcp/disconnect") {
      mcp.disconnect(id);
      sendJson(res, 200, { ok: true });
      return true;
    }
    const info = await mcp.connect(id).catch(() => null);
    sendJson(res, info ? 200 : 404, info ? { ok: true, server: info } : { error: "没有这个服务器" });
    return true;
  }

  sendJson(res, 404, { error: "未找到该接口" });
  return true;
}
