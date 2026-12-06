/**
 * host HTTP 通道：token 携带 + 401 统一回配对页。
 *
 * fetch 可注入（测试与浏览器各给一份实现）；所有方法返回解析后的 JSON，
 * 非 2xx 抛 ApiError（优先取宿主 {error,code} 的可读文案）；401 先回调
 * onUnauthorized（页面切回配对态）再抛 UnauthorizedError。
 */

export class UnauthorizedError extends Error {
  constructor(message = "配对已失效，请重新配对") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/** 宿主返回的结构化错误：status/code 供页面区分"接口未实现"与业务失败。 */
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

export interface HostHttp {
  getJson<T>(path: string): Promise<T>;
  /**
   * 取纯文本（HTML 源码）。
   * 为什么单独一个方法：AI 浏览器的 /api/browse 返回的是网页本身而不是 JSON，
   * 用 getJson 解析会在 JSON.parse 处炸掉，错误信息还会伪装成"网络失败"。
   */
  getText(path: string): Promise<string>;
  postJson<T>(path: string, body: unknown): Promise<T>;
  /** PUT（v2 设置写入）；旧实现可缺省，调用方负责给出可读提示。 */
  putJson?<T>(path: string, body: unknown): Promise<T>;
  /** DELETE（v2 记忆删除）；旧实现可缺省。 */
  deleteJson?<T>(path: string): Promise<T>;
}

export interface HostHttpOptions {
  baseUrl: string;
  getToken: () => string | null;
  onUnauthorized?: () => void;
  fetchImpl?: typeof fetch;
}

interface FetchLike {
  (input: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{
    ok: boolean;
    status: number;
    json: () => Promise<unknown>;
  }>;
}

/** 拼 query：跳过 undefined/null，值统一 String() 后交给 URLSearchParams。 */
export function withQuery(path: string, params: Record<string, string | number | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

/** 读宿主错误体里的可读文案；非 JSON/无字段时返回 null（调用方回落通用文案）。 */
async function readErrorBody(response: { json: () => Promise<unknown> }): Promise<{ message?: string; code?: string }> {
  try {
    const data = (await response.json()) as unknown;
    if (typeof data !== "object" || data === null) return {};
    const record = data as Record<string, unknown>;
    const message = typeof record.error === "string" ? record.error : undefined;
    const code = typeof record.code === "string" ? record.code : undefined;
    return {
      ...(message !== undefined && message.length > 0 ? { message } : {}),
      ...(code !== undefined ? { code } : {}),
    };
  } catch {
    return {};
  }
}

export function createHostHttp(options: HostHttpOptions): Required<HostHttp> {
  const baseUrl = options.baseUrl.replace(/\/$/, "");
  const fetchImpl: FetchLike = (options.fetchImpl ?? fetch) as unknown as FetchLike;
  const headers = (): Record<string, string> => {
    const token = options.getToken();
    const base: Record<string, string> = { "Content-Type": "application/json" };
    if (token) base.Authorization = `Bearer ${token}`;
    return base;
  };

  /**
   * 401 是否等于"配对失效"。
   *
   * 只有在**确实带了 token** 的情况下才成立。首屏那一瞬 token 还没从 localStorage/hash
   * 恢复完，先发的请求会拿到 401；如果一概当成失效，就会把用户踢回配对页——
   * 这是一个真实踩到的坑（首屏闪一下配对页，且再也回不去，因为 hash 已被 replaceState 抹掉）。
   */
  const hadToken = (tokenAtSend: string | null): boolean =>
    typeof tokenAtSend === "string" && tokenAtSend.length > 0;

  const request = async <T,>(path: string, init: { method: string; body?: string }): Promise<T> => {
    let response: Awaited<ReturnType<FetchLike>>;
    // 发请求那一刻的令牌状态才是判据：首屏的请求可能在令牌恢复之前就发出去，
    // 401 回来时令牌早已写进 localStorage。按"回来时有没有令牌"判断，
    // 会把刚登录成功的用户立刻踢回配对页——这是实测踩到的坑。
    const tokenAtSend = options.getToken();
    try {
      response = await fetchImpl(`${baseUrl}${path}`, { method: init.method, headers: headers(), ...(init.body ? { body: init.body } : {}) });
    } catch (err) {
      throw new Error(`网络请求失败：${err instanceof Error ? err.message : String(err)}`);
    }
    if (response.status === 401) {
      if (hadToken(tokenAtSend)) options.onUnauthorized?.();
      throw new UnauthorizedError();
    }
    if (!response.ok) {
      const detail = await readErrorBody(response);
      const message = detail.message ?? `请求失败（HTTP ${response.status}）：${path}`;
      throw new ApiError(message, response.status, detail.code);
    }
    const data = (await response.json()) as T;
    return data;
  };

  const requestText = async (path: string): Promise<string> => {
    let response: { ok: boolean; status: number; json: () => Promise<unknown>; text?: () => Promise<string> };
    const tokenAtSend = options.getToken();
    try {
      response = (await fetchImpl(`${baseUrl}${path}`, {
        method: "GET",
        headers: { ...headers(), Accept: "text/html,*/*" },
      })) as unknown as typeof response;
    } catch (err) {
      throw new Error(`网络请求失败：${err instanceof Error ? err.message : String(err)}`);
    }
    if (response.status === 401) {
      if (hadToken(tokenAtSend)) options.onUnauthorized?.();
      throw new UnauthorizedError();
    }
    if (!response.ok) {
      const detail = await readErrorBody(response);
      const message = detail.message ?? `请求失败（HTTP ${response.status}）：${path}`;
      throw new ApiError(message, response.status, detail.code);
    }
    if (typeof response.text !== "function") return "";
    return response.text();
  };

  return {
    getJson: <T,>(path: string) => request<T>(path, { method: "GET" }),
    getText: (path: string) => requestText(path),
    postJson: <T,>(path: string, body: unknown) => request<T>(path, { method: "POST", body: JSON.stringify(body) }),
    putJson: <T,>(path: string, body: unknown) => request<T>(path, { method: "PUT", body: JSON.stringify(body) }),
    deleteJson: <T,>(path: string) => request<T>(path, { method: "DELETE" }),
  };
}
