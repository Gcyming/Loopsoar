/**
 * 记忆检索：GET /api/memory?query=&limit=、POST /api/memory、DELETE /api/memory?id=。
 * 当前界面只在设置页「关于」旁边预留调用入口，先按契约提供能力。
 */
import { withQuery, type HostHttp } from "./http.js";
import { asNumber, asRecord, asString } from "./frames.js";
import type { MemoryItem } from "./types.js";

export interface MemoryApi {
  search(query: string, limit?: number): Promise<MemoryItem[]>;
  add(text: string, tags?: string[]): Promise<MemoryItem | null>;
  remove(id: string): Promise<boolean>;
}

function asTags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function asItem(value: unknown): MemoryItem | null {
  const record = asRecord(value);
  if (!record) return null;
  const id = asString(record.id);
  const text = asString(record.text);
  if (!id || !text) return null;
  const item: MemoryItem = {
    id,
    text,
    tags: asTags(record.tags),
    createdAt: asNumber(record.createdAt) ?? 0,
  };
  const score = asNumber(record.score);
  if (score !== undefined) item.score = score;
  return item;
}

export function createMemoryApi(http: HostHttp): MemoryApi {
  return {
    search: async (query, limit) => {
      const data = await http.getJson<unknown>(withQuery("/api/memory", { query, limit }));
      const record = asRecord(data);
      if (!Array.isArray(record?.items)) return [];
      const items: MemoryItem[] = [];
      for (const entry of record.items) {
        const item = asItem(entry);
        if (item) items.push(item);
      }
      return items;
    },

    add: async (text, tags) => {
      const body: Record<string, unknown> = { text };
      if (tags && tags.length > 0) body.tags = tags;
      const data = await http.postJson<unknown>("/api/memory", body);
      return asItem(asRecord(data)?.item);
    },

    remove: async (id) => {
      const method = http.deleteJson;
      if (!method) throw new Error("宿主通道不支持 DELETE，请升级宿主");
      const data = await method.call(http, withQuery("/api/memory", { id }));
      return asRecord(data)?.ok === true;
    },
  };
}
