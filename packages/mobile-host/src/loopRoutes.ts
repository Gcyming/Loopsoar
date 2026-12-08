/**
 * Loop（Agent 执行循环）路由：列表 / 保存 / 删除 / 切换活动。
 *
 * 与 PC 的 loop:list / loop:get / loop:save / loop:delete / loop:setActive 同一套语义，
 * 只是走 HTTP 而不是 IPC。
 */
import type { ServerResponse } from "node:http";
import type { LoopStore } from "./loopStore.js";

export interface LoopRouteDeps {
  pathname: string;
  method: string;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  res: ServerResponse;
  store: LoopStore;
}

export async function handleLoopRoutes(deps: LoopRouteDeps): Promise<boolean> {
  const { pathname, method, readBody, sendJson, res, store } = deps;
  if (!pathname.startsWith("/api/loop")) return false;

  if (pathname === "/api/loop" && method === "GET") {
    sendJson(res, 200, store.snapshot());
    return true;
  }

  if (method !== "POST") {
    sendJson(res, 405, { error: "方法不允许" });
    return true;
  }

  if (pathname === "/api/loop/save") {
    const body = await readBody();
    try {
      sendJson(res, 200, store.save(body));
    } catch (err) {
      // 校验失败是用户输入错误，用 400 + 可读原因（而不是 500）
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  if (pathname === "/api/loop/active") {
    const body = await readBody();
    const id = typeof body.id === "string" ? body.id : "";
    sendJson(res, 200, store.setActive(id));
    return true;
  }

  if (pathname === "/api/loop/remove") {
    const body = await readBody();
    const id = typeof body.id === "string" ? body.id : "";
    try {
      sendJson(res, 200, store.remove(id));
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  sendJson(res, 404, { error: "未找到该接口" });
  return true;
}
