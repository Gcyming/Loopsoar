/**
 * 记忆：GET/POST/DELETE /api/memory。
 *
 * 三种动作对应宿主的三条分支：无 query = 按时间列；有 query = 语义召回；
 * POST = 手动写入（走同一套五闸/取代/合并，不是直接塞一条）。
 */
import type { HostHttp } from "./http.js";
import { asNumber, asRecord, asString } from "./frames.js";
import type { MemoryItem } from "./types.js";

export interface MemoryStatsView {
  total: number;
  active: number;
  archived: number;
  links: number;
  totalAccess: number;
  byCategory: Record<string, number>;
  invalidated?: number;
  categories: string[];
}

export interface MemoryGraphView {
  nodes: { id: string; label: string; kind: string; importance: number; x: number; y: number; activation: number }[];
  edges: { from: string; to: string; kind: string }[];
  stats: { sessions: number; facts: number; orphanFacts: number; semanticLinks: number };
}

export interface MemoryApi {
  list: (query?: string) => Promise<MemoryItem[]>;
  add: (text: string, tags?: string[]) => Promise<void>;
  remove: (id: string) => Promise<boolean>;
  /** 编辑（内容/分类/标签/重要度）。 */
  update: (id: string, patch: { text?: string; category?: string; tags?: string[]; importance?: number }) => Promise<boolean>;
  /** 合并多条（保留第一条）。 */
  merge: (ids: string[]) => Promise<boolean>;
  stats: () => Promise<MemoryStatsView | null>;
  graph: () => Promise<MemoryGraphView | null>;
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
    async update(id, patch) {
      const data = await http.postJson<{ ok?: boolean }>("/api/memory/update", { id, ...patch });
      return data.ok === true;
    },
    async merge(ids) {
      const data = await http.postJson<{ ok?: boolean }>("/api/memory/merge", { ids });
      return data.ok === true;
    },
    async stats() {
      try {
        const data = await http.getJson<Record<string, unknown>>("/api/memory/stats");
        const byCategory = (data.byCategory ?? {}) as Record<string, number>;
        return {
          total: Number(data.total ?? 0),
          active: Number(data.active ?? 0),
          archived: Number(data.archived ?? 0),
          links: Number(data.links ?? 0),
          totalAccess: Number(data.totalAccess ?? 0),
          byCategory,
          invalidated: typeof data.invalidated === "number" ? data.invalidated : undefined,
          categories: Array.isArray(data.categories) ? (data.categories as string[]) : Object.keys(byCategory),
        };
      } catch {
        return null;
      }
    },
    async graph() {
      try {
        const data = await http.getJson<Record<string, unknown>>("/api/memory/graph");
        const nodes = Array.isArray(data.nodes) ? (data.nodes as MemoryGraphView["nodes"]) : [];
        const edges = Array.isArray(data.edges) ? (data.edges as MemoryGraphView["edges"]) : [];
        const stats = (data.stats ?? {}) as MemoryGraphView["stats"];
        return { nodes, edges, stats };
      } catch {
        return null;
      }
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
