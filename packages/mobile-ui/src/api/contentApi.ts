/**
 * 技能 / 规则 / 扩展 的读取与管理。
 *
 * 三者都是"宿主读磁盘 → 返回结构化数据"，但语义完全不同：
 *   · 技能 = SKILL.md，给模型看的做法（只读，不能从手机里编辑——它们是文件）；
 *   · 规则 = AGENTS.md，硬约束（只读展示；改规则请改文件，避免两端编辑冲突）；
 *   · 扩展 = 独立子进程，可启停（状态在宿主里，需要 UI）。
 */
import type { HostHttp } from "./http.js";
import { asNumber, asRecord, asString } from "./frames.js";

export interface SkillView {
  name: string;
  description: string;
  source: "data" | "workspace";
  path: string;
}

export interface RuleSourceView {
  id: string;
  chars: number;
  text: string;
}

export interface RulesView {
  sources: RuleSourceView[];
  guards: number;
  commandGuards: number;
}

export interface ExtensionView {
  id: string;
  name: string;
  version: string;
  description?: string;
  permissions: string[];
  enabled: boolean;
  state: "idle" | "starting" | "ready" | "error";
  tools: string[];
  error?: string;
  log: string[];
  declarative: boolean;
}

export interface ContentApi {
  skills: () => Promise<SkillView[]>;
  skillBody: (name: string) => Promise<string>;
  rules: () => Promise<RulesView>;
  extensions: () => Promise<ExtensionView[]>;
  startExtension: (id: string) => Promise<void>;
  stopExtension: (id: string) => Promise<void>;
  toggleExtension: (id: string, enabled: boolean) => Promise<void>;
  /** 从设备文件导入（kind: skill / rule / extension / memory）。 */
  importFile: (kind: "skill" | "rule" | "extension" | "memory", path: string) => Promise<{ ok: boolean; target?: string; error?: string }>;
}

function asSkill(value: unknown): SkillView | null {
  const record = asRecord(value);
  const name = asString(record?.name);
  if (!name) return null;
  return {
    name,
    description: asString(record?.description) ?? "",
    source: record?.source === "workspace" ? "workspace" : "data",
    path: asString(record?.path) ?? "",
  };
}

function asExtension(value: unknown): ExtensionView | null {
  const record = asRecord(value);
  const id = asString(record?.id);
  if (!id) return null;
  const state = record?.state;
  return {
    id,
    name: asString(record?.name) ?? id,
    version: asString(record?.version) ?? "0.0.0",
    ...(asString(record?.description) ? { description: asString(record?.description) } : {}),
    permissions: Array.isArray(record?.permissions)
      ? (record.permissions as unknown[]).filter((x): x is string => typeof x === "string")
      : [],
    enabled: record?.enabled !== false,
    state: state === "ready" || state === "starting" || state === "error" ? state : "idle",
    tools: Array.isArray(record?.tools) ? (record.tools as unknown[]).filter((x): x is string => typeof x === "string") : [],
    ...(asString(record?.error) ? { error: asString(record?.error) } : {}),
    log: Array.isArray(record?.log) ? (record.log as unknown[]).filter((x): x is string => typeof x === "string") : [],
    declarative: record?.declarative === true,
  };
}

export function createContentApi(http: HostHttp): ContentApi {
  return {
    async skills() {
      const data = await http.getJson<{ skills?: unknown }>("/api/skills");
      const rows = Array.isArray(data.skills) ? data.skills : [];
      return rows.map(asSkill).filter((x): x is SkillView => x !== null);
    },
    async skillBody(name) {
      const data = await http.getJson<{ content?: unknown }>("/api/skill?name=" + encodeURIComponent(name));
      return asString(data.content) ?? "";
    },
    async rules() {
      const data = await http.getJson<{ sources?: unknown; guards?: unknown; commandGuards?: unknown }>("/api/rules");
      const rows = Array.isArray(data.sources) ? data.sources : [];
      return {
        sources: rows
          .map((item) => {
            const record = asRecord(item);
            const id = asString(record?.id);
            if (!id) return null;
            return { id, chars: asNumber(record?.chars) ?? 0, text: asString(record?.text) ?? "" };
          })
          .filter((x): x is RuleSourceView => x !== null),
        guards: asNumber(data.guards) ?? 0,
        commandGuards: asNumber(data.commandGuards) ?? 0,
      };
    },
    async extensions() {
      const data = await http.getJson<{ extensions?: unknown }>("/api/extensions");
      const rows = Array.isArray(data.extensions) ? data.extensions : [];
      return rows.map(asExtension).filter((x): x is ExtensionView => x !== null);
    },
    async startExtension(id) {
      await http.postJson("/api/extension/start", { id });
    },
    async stopExtension(id) {
      await http.postJson("/api/extension/stop", { id });
    },
    async toggleExtension(id, enabled) {
      await http.postJson("/api/extension/toggle", { id, enabled });
    },
    async importFile(kind, path) {
      const data = await http.postJson<{ ok?: boolean; target?: string; error?: string }>("/api/content/import", { kind, path });
      return {
        ok: data.ok === true,
        ...(typeof data.target === "string" ? { target: data.target } : {}),
        ...(typeof data.error === "string" ? { error: data.error } : {}),
      };
    },
  };
}
