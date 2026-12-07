/**
 * MCP 服务器管理：GET /api/mcp、POST /api/mcp、/api/mcp/connect|disconnect|remove。
 *
 * 与扩展、技能严格隔离：扩展是本地可执行插件，技能是纯文本提示词，
 * MCP 是外部进程/服务通过 JSON-RPC 暴露工具——三者不共用生命周期。
 */
import type { HostHttp } from "./http.js";

export interface McpServerView {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  url?: string;
  enabled: boolean;
  state: "idle" | "connecting" | "ready" | "error";
  tools: string[];
  capabilities: string[];
  stderr: string[];
  error?: string;
}

export interface McpDraft {
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
}

export interface McpApi {
  list: () => Promise<McpServerView[]>;
  add: (draft: McpDraft) => Promise<McpServerView>;
  remove: (id: string) => Promise<boolean>;
  connect: (id: string) => Promise<McpServerView | null>;
  disconnect: (id: string) => Promise<void>;
}

const STATES = new Set(["idle", "connecting", "ready", "error"]);

function asServer(value: unknown): McpServerView | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== "string" || typeof record.name !== "string") return null;
  const transport = record.transport === "http" ? "http" : "stdio";
  const state = typeof record.state === "string" && STATES.has(record.state) ? record.state : "idle";
  return {
    id: record.id,
    name: record.name,
    transport,
    command: typeof record.command === "string" ? record.command : "",
    args: Array.isArray(record.args) ? record.args.filter((x): x is string => typeof x === "string") : [],
    ...(typeof record.url === "string" ? { url: record.url } : {}),
    enabled: record.enabled !== false,
    state: state as McpServerView["state"],
    tools: Array.isArray(record.tools) ? record.tools.filter((x): x is string => typeof x === "string") : [],
    capabilities: Array.isArray(record.capabilities)
      ? record.capabilities.filter((x): x is string => typeof x === "string")
      : [],
    stderr: Array.isArray(record.stderr) ? record.stderr.filter((x): x is string => typeof x === "string") : [],
    ...(typeof record.error === "string" ? { error: record.error } : {}),
  };
}

export function createMcpApi(http: HostHttp): McpApi {
  return {
    async list() {
      const data = await http.getJson<{ servers?: unknown }>("/api/mcp");
      return Array.isArray(data.servers) ? data.servers.map(asServer).filter((x): x is McpServerView => x !== null) : [];
    },
    async add(draft) {
      const data = await http.postJson<{ server?: unknown }>("/api/mcp", draft);
      const server = asServer(data.server);
      if (!server) throw new Error("宿主未返回服务器信息");
      return server;
    },
    async remove(id) {
      const data = await http.postJson<{ ok?: boolean }>("/api/mcp/remove", { id });
      return data.ok === true;
    },
    async connect(id) {
      const data = await http.postJson<{ server?: unknown }>("/api/mcp/connect", { id });
      return asServer(data.server);
    },
    async disconnect(id) {
      await http.postJson<{ ok?: boolean }>("/api/mcp/disconnect", { id });
    },
  };
}
