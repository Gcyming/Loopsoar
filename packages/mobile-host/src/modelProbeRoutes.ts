/**
 * 模型相关的两条"探测"路由（与 /api/chat 无关，纯查询）。
 *
 * 为什么单独成文件：server.ts 是路由总表，已经贴着体量上限（只降不升）；
 * 而这两个接口共享同一套"用表单草稿去打一次上游"的语义——
 * 它们是一件事的两个切面（能拉哪些模型 / 会发哪些头），放一起读更顺。
 */
import type { ServerResponse } from "node:http";
import { fetchModelsFrom, previewHeaders } from "./settings.js";
import { enrichModelSpec } from "loopsoar-core/modelCapabilities";

export interface ProbeRouteDeps {
  pathname: string;
  method: string;
  readBody: () => Promise<Record<string, unknown>>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  res: ServerResponse;
}

/** 返回 true 表示这条路由已被处理。 */
export async function handleModelProbeRoutes(deps: ProbeRouteDeps): Promise<boolean> {
  const { pathname, method, readBody, sendJson, res } = deps;

  // 用**表单草稿**里的连接信息拉一次模型列表（不落盘）。
  // 供应商还在填写阶段，Key 与 Base URL 只在内存里；若要求"先保存再拉取"，
  // 一旦 Key 错了就会在磁盘上留一份坏配置。
  if (pathname === "/api/models/fetch") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl : "";
    if (!baseUrl.trim()) {
      sendJson(res, 400, { error: "缺少 Base URL" });
      return true;
    }
    const listed = await fetchModelsFrom({
      baseUrl,
      ...(typeof body.apiKey === "string" && body.apiKey ? { apiKey: body.apiKey } : {}),
      ...(typeof body.apiFormat === "string"
        ? { apiFormat: body.apiFormat as "auto" | "openai" | "anthropic" }
        : {}),
      ...(typeof body.headers === "string" ? { headers: body.headers } : {}),
    });
    // 能力推断走 core 的 enrichModelSpec（与 PC 同一份逻辑）：
    // 上游元数据优先，缺的字段用内置家族表补。这样上下文/输出/图片/思考档位
    // 都是自动填好的，用户只需在不对时改一笔。
    const models = listed.models.map((row) => {
      const spec = enrichModelSpec({ id: row.id, ...(row.raw ?? {}) }, { baseUrl: baseUrl.trim() });
      return {
        id: spec.id || row.id,
        ...(row.ownedBy ? { ownedBy: row.ownedBy } : {}),
        ...(spec.contextWindow !== undefined ? { contextWindow: spec.contextWindow } : {}),
        ...(spec.maxOutput !== undefined ? { maxOutputTokens: spec.maxOutput } : {}),
        ...(spec.vision !== undefined ? { vision: spec.vision } : {}),
        ...(spec.thinking !== undefined ? { thinking: spec.thinking } : {}),
        ...(spec.thinkingEfforts && spec.thinkingEfforts.length > 0 ? { thinkingEfforts: spec.thinkingEfforts } : {}),
      };
    });
    sendJson(res, 200, {
      ok: true,
      supported: listed.supported,
      ...(listed.reason ? { reason: listed.reason } : {}),
      models,
    });
    return true;
  }

  // 把"这次真会发哪些请求头"摊开：默认头是隐式的，只靠 400 反推太慢。
  if (pathname === "/api/models/headers") {
    if (method !== "POST") {
      sendJson(res, 405, { error: "方法不允许" });
      return true;
    }
    const body = await readBody();
    sendJson(res, 200, {
      ok: true,
      headers: previewHeaders({
        baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : "",
        ...(typeof body.providerName === "string" ? { providerName: body.providerName } : {}),
        ...(typeof body.headers === "string" ? { headers: body.headers } : {}),
      }),
    });
    return true;
  }

  return false;
}
