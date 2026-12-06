/**
 * 已注册工具清单：GET /api/tools → { tools: [{ name, description, category }] }。
 * 设置页「关于」折叠区展示，数量与宿主 health.tools 对齐（缺失时以本表为准）。
 */
import type { HostHttp } from "./http.js";
import { asRecord, asString } from "./frames.js";
import type { ToolInfo } from "./types.js";

export interface ToolsApi {
  list(): Promise<ToolInfo[]>;
}

const CATEGORIES = ["read", "write", "terminal", "network", "memory", "agent"] as const;

function asCategory(value: unknown): ToolInfo["category"] {
  return CATEGORIES.find((item) => item === value) ?? "read";
}

export function createToolsApi(http: HostHttp): ToolsApi {
  return {
    list: async () => {
      const data = await http.getJson<unknown>("/api/tools");
      const record = asRecord(data);
      if (!Array.isArray(record?.tools)) return [];
      const tools: ToolInfo[] = [];
      for (const item of record.tools) {
        const row = asRecord(item);
        if (!row) continue;
        const name = asString(row.name);
        if (!name) continue;
        tools.push({
          name,
          description: asString(row.description) ?? "",
          category: asCategory(row.category),
        });
      }
      return tools;
    },
  };
}
