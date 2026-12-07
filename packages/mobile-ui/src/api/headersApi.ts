/**
 * 请求头预览：POST /api/models/headers。
 *
 * 默认头是隐式的（User-Agent / Accept / X-Title，OpenCode 还自动带 x-opencode-session），
 * 用户看不到自己少了什么、填的东西覆盖了哪一条。这个接口把"最终会发出去的"
 * 摊开——按来源分组：内置默认 / 该供应商必需 / 你自己填的。
 */
import type { HostHttp } from "./http.js";

export interface HeaderPreviewRow {
  name: string;
  value: string;
  source: "default" | "provider" | "custom";
}

export interface HeadersApi {
  preview: (input: { baseUrl: string; providerName?: string; headers?: string }) => Promise<HeaderPreviewRow[]>;
}

const SOURCES = new Set(["default", "provider", "custom"]);

export function createHeadersApi(http: HostHttp): HeadersApi {
  return {
    async preview(input) {
      const data = await http.postJson<{ headers?: unknown }>("/api/models/headers", input);
      const rows = Array.isArray(data.headers) ? data.headers : [];
      const out: HeaderPreviewRow[] = [];
      for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const record = row as Record<string, unknown>;
        if (typeof record.name !== "string") continue;
        const source = typeof record.source === "string" && SOURCES.has(record.source)
          ? (record.source as HeaderPreviewRow["source"])
          : "custom";
        out.push({
          name: record.name,
          value: typeof record.value === "string" ? record.value : "",
          source,
        });
      }
      return out;
    },
  };
}
