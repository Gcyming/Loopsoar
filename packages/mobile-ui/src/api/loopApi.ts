/**
 * Agent-Loop API（宿主 <dataDir>/loops.json）。
 *
 * 与 PC 的 loop:list / loop:save / loop:delete / loop:setActive 同一套语义，走 HTTP。
 */
import type { HostHttp } from "./http.js";
import { asNumber, asRecord, asString } from "./frames.js";

export interface LoopStage {
  id: string;
  enabled: boolean;
  name?: string;
  tools?: string[];
  prompt?: string;
}

export interface LoopEntry {
  id: string;
  name: string;
  description?: string;
  systemPromptAppend?: string;
  maxRounds?: number;
  maxToolCalls?: number;
  allowedTools?: string[];
  stages?: LoopStage[];
  builtin: boolean;
  active: boolean;
  valid: boolean;
  error?: string;
}

export interface LoopCatalogStage {
  id: string;
  name: string;
  description: string;
  tools: string[];
  builtin: boolean;
}

export interface LoopState {
  loops: LoopEntry[];
  activeId: string;
  catalog: LoopCatalogStage[];
  hard: { maxRounds: number; maxToolCalls: number };
}

export interface LoopApi {
  state: () => Promise<LoopState>;
  save: (config: Partial<LoopEntry> & { id: string; name: string }) => Promise<LoopState>;
  remove: (id: string) => Promise<LoopState>;
  setActive: (id: string) => Promise<LoopState>;
}

function stringsOf(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return list.length > 0 ? list : undefined;
}

function stagesOf(value: unknown): LoopStage[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const list: LoopStage[] = [];
  for (const raw of value) {
    const record = asRecord(raw);
    const id = asString(record?.id);
    if (!id) continue;
    list.push({
      id,
      enabled: record?.enabled !== false,
      ...(asString(record?.name) ? { name: asString(record?.name) } : {}),
      ...(stringsOf(record?.tools) ? { tools: stringsOf(record?.tools) } : {}),
      ...(asString(record?.prompt) ? { prompt: asString(record?.prompt) } : {}),
    });
  }
  return list.length > 0 ? list : undefined;
}

function entryOf(value: unknown): LoopEntry | null {
  const record = asRecord(value);
  const id = asString(record?.id);
  if (!id) return null;
  const entry: LoopEntry = {
    id,
    name: asString(record?.name) ?? id,
    builtin: record?.builtin === true,
    active: record?.active === true,
    valid: record?.valid !== false,
  };
  if (asString(record?.description)) entry.description = asString(record?.description);
  if (asString(record?.systemPromptAppend)) entry.systemPromptAppend = asString(record?.systemPromptAppend);
  const rounds = asNumber(record?.maxRounds);
  if (rounds !== undefined) entry.maxRounds = rounds;
  const calls = asNumber(record?.maxToolCalls);
  if (calls !== undefined) entry.maxToolCalls = calls;
  if (stringsOf(record?.allowedTools)) entry.allowedTools = stringsOf(record?.allowedTools);
  if (stagesOf(record?.stages)) entry.stages = stagesOf(record?.stages);
  if (asString(record?.error)) entry.error = asString(record?.error);
  return entry;
}

export function createLoopApi(http: HostHttp): LoopApi {
  const parse = (data: Record<string, unknown>): LoopState => ({
    loops: (Array.isArray(data.loops) ? data.loops : []).map(entryOf).filter((item): item is LoopEntry => item !== null),
    activeId: asString(data.activeId) ?? "core-loop",
    catalog: (Array.isArray(data.catalog) ? data.catalog : []).map((raw) => {
      const record = asRecord(raw);
      return {
        id: asString(record?.id) ?? "",
        name: asString(record?.name) ?? "",
        description: asString(record?.description) ?? "",
        tools: stringsOf(record?.tools) ?? [],
        builtin: record?.builtin !== false,
      };
    }),
    hard: {
      maxRounds: asNumber(asRecord(data.hard)?.maxRounds) ?? 0,
      maxToolCalls: asNumber(asRecord(data.hard)?.maxToolCalls) ?? 0,
    },
  });

  return {
    async state() {
      return parse(await http.getJson<Record<string, unknown>>("/api/loop"));
    },
    async save(config) {
      return parse(await http.postJson<Record<string, unknown>>("/api/loop/save", config));
    },
    async remove(id) {
      return parse(await http.postJson<Record<string, unknown>>("/api/loop/remove", { id }));
    },
    async setActive(id) {
      return parse(await http.postJson<Record<string, unknown>>("/api/loop/active", { id }));
    },
  };
}
