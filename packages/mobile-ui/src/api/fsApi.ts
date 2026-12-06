/**
 * 工作区文件：GET /api/fs/list、GET /api/fs/read。
 *
 * path 是相对工作区根路径（"" = 根）。读取超 256KB 时宿主标记 truncated；
 * 二进制宿主回 { error }，这里统一抛可读错误交给页面占位。
 */
import { withQuery, type HostHttp } from "./http.js";
import { asBoolean, asNumber, asRecord, asString } from "./frames.js";
import type { FsEntry, FsListResult, FsReadResult } from "./types.js";

export interface FsApi {
  list(path?: string): Promise<FsListResult>;
  read(path: string): Promise<FsReadResult>;
}

function asEntries(value: unknown): FsEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: FsEntry[] = [];
  for (const item of value) {
    const record = asRecord(item);
    if (!record) continue;
    const name = asString(record.name);
    if (!name) continue;
    const kind = record.kind === "dir" ? "dir" : "file";
    entries.push({
      name,
      path: asString(record.path) ?? name,
      kind,
      size: asNumber(record.size) ?? 0,
      modified: asNumber(record.modified) ?? 0,
    });
  }
  return entries;
}

export function createFsApi(http: HostHttp): FsApi {
  return {
    list: async (path) => {
      const data = await http.getJson<unknown>(withQuery("/api/fs/list", { path: path ?? "" }));
      const record = asRecord(data);
      return {
        path: asString(record?.path) ?? path ?? "",
        entries: asEntries(record?.entries),
      };
    },

    read: async (path) => {
      const data = await http.getJson<unknown>(withQuery("/api/fs/read", { path }));
      const record = asRecord(data);
      const error = asString(record?.error);
      const text = asString(record?.text);
      if (text === undefined) throw new Error(error ?? "无法读取该文件");
      return {
        path: asString(record?.path) ?? path,
        text,
        bytes: asNumber(record?.bytes) ?? text.length,
        truncated: asBoolean(record?.truncated) ?? false,
      };
    },
  };
}
