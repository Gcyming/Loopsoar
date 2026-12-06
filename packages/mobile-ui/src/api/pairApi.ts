/**
 * 配对通道：6 位配对码换 token（P2 契约：token 常时比较，失败 fail-closed）。
 */
import type { HostHttp } from "./http.js";
import type { PairResponse } from "./types.js";

export class InvalidPairCodeError extends Error {
  constructor(message = "配对码无效或已过期") {
    super(message);
    this.name = "InvalidPairCodeError";
  }
}

export function createPairApi(http: HostHttp) {
  return {
    /** 成功返回 token；401 由 http 层抛 UnauthorizedError（含 onUnauthorized 回跳）。 */
    async pairWithCode(code: string): Promise<string> {
      const data = await http.postJson<PairResponse>("/api/pair", { code });
      if (!data?.token) throw new InvalidPairCodeError("host 未返回令牌");
      return data.token;
    },
  };
}

export type PairApi = ReturnType<typeof createPairApi>;
