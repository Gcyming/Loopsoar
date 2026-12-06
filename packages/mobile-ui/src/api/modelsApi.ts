/**
 * 模型列表：POST /api/models/fetch。
 *
 * 参数是**表单草稿**（Base URL / Key / 协议 / 请求头），不是已保存设置——
 * 供应商还在填写阶段时就要能拉列表，失败了也不该在磁盘上留一份坏配置。
 */
import type { HostHttp } from "./http.js";

export interface ModelListEntry {
  id: string;
  ownedBy?: string;
}

export interface ModelFetchInput {
  baseUrl: string;
  apiKey?: string;
  apiFormat?: "auto" | "openai" | "anthropic";
  headers?: string;
}

export interface ModelsResult {
  supported: boolean;
  models: ModelListEntry[];
  reason?: string;
}

export interface ModelsApi {
  fetch: (input: ModelFetchInput) => Promise<ModelsResult>;
}

export function createModelsApi(http: HostHttp): ModelsApi {
  return {
    async fetch(input) {
      const data = await http.postJson<{
        supported?: boolean;
        models?: ModelListEntry[];
        reason?: string;
      }>("/api/models/fetch", input);
      return {
        supported: data.supported === true,
        models: Array.isArray(data.models) ? data.models : [],
        ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
      };
    },
  };
}
