/**
 * 询问答复：POST /api/ask/respond（HTTP 主通道）。
 * WS 帧 ask/respond 由调用方在 HTTP 失败时兜底（宿主两种入口等价）。
 */
import type { HostHttp } from "./http.js";
import { asBoolean, asRecord } from "./frames.js";

export interface AskApi {
  respond(requestId: string, answer: string, skipped?: boolean): Promise<boolean>;
}

export function createAskApi(http: HostHttp): AskApi {
  return {
    respond: async (requestId, answer, skipped) => {
      const body: Record<string, unknown> = { requestId, answer };
      if (skipped !== undefined) body.skipped = skipped;
      const data = await http.postJson<unknown>("/api/ask/respond", body);
      const record = asRecord(data);
      return asBoolean(record?.ok) ?? asBoolean(record?.resolved) ?? false;
    },
  };
}
