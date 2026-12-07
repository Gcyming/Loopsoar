/**
 * 模型列表：POST /api/models/fetch。
 *
 * 参数是**表单草稿**（Base URL / Key / 协议 / 请求头），不是已保存设置——
 * 供应商还在填写阶段时就要能拉列表，失败了也不该在磁盘上留一份坏配置。
 *
 * 返回值里的能力字段（上下文 / 输出 / 图片 / 思考档位）由宿主用 core 的
 * enrichModelSpec 推断好：上游元数据优先，缺的用内置家族表补。
 * 前端只负责把它们填进表单，不再自己猜。
 */
import type { HostHttp } from "./http.js";

export interface ModelListEntry {
  id: string;
  ownedBy?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  vision?: boolean;
  thinking?: boolean;
  thinkingEfforts?: string[];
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

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function createModelsApi(http: HostHttp): ModelsApi {
  return {
    async fetch(input) {
      const data = await http.postJson<{ supported?: boolean; models?: unknown; reason?: string }>(
        "/api/models/fetch",
        input,
      );
      const rows = Array.isArray(data.models) ? data.models : [];
      const models: ModelListEntry[] = [];
      for (const row of rows) {
        if (typeof row === "string") {
          models.push({ id: row });
          continue;
        }
        if (!row || typeof row !== "object") continue;
        const record = row as Record<string, unknown>;
        if (typeof record.id !== "string" || !record.id) continue;
        const efforts = Array.isArray(record.thinkingEfforts)
          ? record.thinkingEfforts.filter((x): x is string => typeof x === "string")
          : undefined;
        models.push({
          id: record.id,
          ...(typeof record.ownedBy === "string" ? { ownedBy: record.ownedBy } : {}),
          ...(num(record.contextWindow) !== undefined ? { contextWindow: num(record.contextWindow)! } : {}),
          ...(num(record.maxOutputTokens) !== undefined
            ? { maxOutputTokens: num(record.maxOutputTokens)! }
            : {}),
          ...(typeof record.vision === "boolean" ? { vision: record.vision } : {}),
          ...(typeof record.thinking === "boolean" ? { thinking: record.thinking } : {}),
          ...(efforts && efforts.length > 0 ? { thinkingEfforts: efforts } : {}),
        });
      }
      return {
        supported: data.supported === true,
        models,
        ...(typeof data.reason === "string" ? { reason: data.reason } : {}),
      };
    },
  };
}
