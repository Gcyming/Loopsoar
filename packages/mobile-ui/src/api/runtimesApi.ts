/**
 * 语言运行时探测：GET /api/runtimes → {runtimes: LanguageAvailability[]}。
 *
 * A7 要求终端页展示 ops_run_code 的 node/python3 状态：available 打勾，
 * unavailable 显示 reason + suggestion（只读探测，宿主 60s 缓存）。
 */
import type { HostHttp } from "./http.js";
import { asRecord, asShellProfiles } from "./frames.js";
import type { ShellAvailability } from "./types.js";

export interface RuntimesApi {
  list(): Promise<ShellAvailability[]>;
}

export function createRuntimesApi(http: HostHttp): RuntimesApi {
  return {
    list: async () => {
      const data = await http.getJson<unknown>("/api/runtimes");
      const record = asRecord(data);
      return asShellProfiles(record?.runtimes) ?? [];
    },
  };
}
