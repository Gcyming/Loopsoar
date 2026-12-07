/**
 * 记忆：GET/POST/DELETE /api/memory。
 *
 * 三种动作对应宿主的三条分支：无 query = 按时间列；有 query = 语义召回；
 * POST = 手动写入（走同一套五闸/取代/合并，不是直接塞一条）。
 */
import type { HostHttp } from "./http.js";
import { asNumber, asRecord, asString } from "./frames.js";
import type { MemoryItem } from "./types.js";

export interface MemoryApi {
  list: (query?: string) => Promise<MemoryItem[]>;
  add: (text: string, tags?: string[]) => Promise<void>;
  remove: (id: string) => Promise<boolean>;
}

function asItem(value: unknown): MemoryItem | null {
  const record = asRecord(value);
  const id = asString(record?.id);
  const text = asString(record?.text);
  if (!id || text === undefined) return null;
  return {
    id,
    text,
    tags: Array.isArray(record?.tags) ? (record.tags as unknown[]).filter((x): x is string => typeof x === "string") : [],
    createdAt: asNumber(record?.createdAt) ?? 0,
  };
}

export function createMemoryApi(http: HostHttp): MemoryApi {
  return {
    async list(query) {
      const path = query ? "/api/memory?query=" + encodeURIComponent(query) : "/api/memory";
      const data = await http.getJson<{ items?: unknown }>(path);
      const rows = Array.isArray(data.items) ? data.items : [];
      return rows.map(asItem).filter((x): x is MemoryItem => x !== null);
    },
    async add(text, tags) {
      await http.postJson("/api/memory", { text, ...(tags && tags.length > 0 ? { tags } : {}) });
    },
    async remove(id) {
      // 宿主的删除是 DELETE /api/memory?id=…（与 GET 同一路径，方法区分动作）
      // deleteJson 在接口里是可选的（老宿主可能没实现）：没有就退回 POST。
      if (http.deleteJson) {
        const data = await http.deleteJson<{ ok?: boolean }>("/api/memory?id=" + encodeURIComponent(id));
        return data.ok === true;
      }
      const data = await http.postJson<{ ok?: boolean }>("/api/memory", { remove: id });
      return data.ok === true;
    },
  };
}
