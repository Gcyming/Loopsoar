/**
 * 运行中插话（steer）路由。
 *
 * 语义与 PC 的 chat.steer 完全一致：把一句短指令推进当前会话的 SteerBus，
 * 模型在**下一个轮次边界**取走并注入对话 —— 既不打断当前输出，也不丢指令。
 *
 * 为什么单独成文件：server.ts 已到体量天花板，而这段是"一条路由 + 三个返回值"，
 * 摊进总表只会让组合根继续膨胀。
 */
import type { ServerResponse } from "node:http";

/** 与 ChatService 的 SteerDeliveryResult 对齐（失败原因是给用户看的，不是给日志看的）。 */
export type SteerReason = "no-running" | "full" | "empty" | "duplicate";

export interface SteerDelivery {
  accepted: boolean;
  steerId: string;
  reason?: SteerReason;
}

export interface SteerRouteDeps {
  pathname: string;
  method: string;
  readBody: () => Promise<unknown>;
  sendJson: (res: ServerResponse, status: number, body: unknown) => void;
  res: ServerResponse;
  /**
   * ChatService 的转向接口（直接传进来，而不是包装成两个闭包）：
   * 少一层包装 = 组合根少四行，而这段语义本来就属于 ChatService。
   */
  chat: {
    steer(sessionId: string | undefined, text: string, steerId?: string): SteerDelivery;
    steerCancel(sessionId: string | undefined, steerId: string): boolean;
  };
  /** 会话 id 校验（与 /api/chat/send 同一套，避免把非法 id 传进内核）。 */
  validSessionId: (raw: unknown) => string | undefined;
}

export async function handleSteerRoutes(deps: SteerRouteDeps): Promise<boolean> {
  const { pathname, method, readBody, sendJson, res, chat, validSessionId } = deps;
  if (pathname !== "/api/chat/steer" && pathname !== "/api/chat/steer/cancel") return false;

  if (method !== "POST") {
    sendJson(res, 405, { error: "方法不允许" });
    return true;
  }
  const body = (await readBody()) as Record<string, unknown>;

  if (pathname === "/api/chat/steer") {
    const text = typeof body.text === "string" ? body.text : "";
    const steerId = typeof body.steerId === "string" ? body.steerId : undefined;
    const sessionId = validSessionId(body.sessionId);
    if (!text.trim()) {
      sendJson(res, 400, { error: "插话内容不能为空" });
      return true;
    }
    // 200 而不是 4xx：accepted=false 是**业务结果**（没有运行中的轮次 / 队列满），
    // 不是请求错误——前端据此把文本放回输入框并解释原因，而不是弹一个红色失败。
    sendJson(res, 200, chat.steer(sessionId, text, steerId));
    return true;
  }

  const steerId = typeof body.steerId === "string" ? body.steerId : "";
  const sessionId = validSessionId(body.sessionId);
  sendJson(res, 200, { cancelled: chat.steerCancel(sessionId, steerId) });
  return true;
}
