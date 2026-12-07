/**
 * MCP 客户端宿主（移动端）：stdio 与 Streamable HTTP 两种传输。
 *
 * 与桌面壳层 mcpHost.ts 的关系：**同一套协议、同一份 core 编解码**，
 * 但不是复制——这里只保留手机上真的会用到的东西：
 *   · stdio 需要能 spawn 子进程：手机上只有内置的 node / bash 可用，
 *     所以 command 会被解析到 runtime 内的可执行文件（见 resolveCommand）；
 *   · http 走 fetch，与桌面一致（含 SSE 响应解析）；
 *   · 不实现 sampling（反向请求模型）：手机上模型调用要钱要网，静默拒绝更诚实。
 *
 * 生命周期（与桌面一致，文档见 docs/architecture/lifecycle.md）：
 *   spawn → initialize(5s) → notifications/initialized → tools/list
 *   → 工具名 mcp__srv__tool → 冲突确定性加 _N → 原子替换旧工具集
 *   调用单次 8s 超时（只 reject 该请求，不断连接）
 *   非预期退出 → 1s/2s/4s 退避重连，最多 3 次 → error 等人工
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolRegistry, ToolResult } from "loopsoar-core/tools/registry";
import {
  MCP_PROTOCOL_VERSION,
  McpFrameDecoder,
  McpServerConfigSchema,
  bindMcpTools,
  describeMcpError,
  encodeHeaderFrame,
  hasCapability,
  sanitizeMcpEnv,
  uniqueToolName,
  type JsonRpcMessage,
  type McpServerConfig,
  type McpServerState,
  type McpToolBinding,
} from "loopsoar-core/mcp";

const CONNECT_TIMEOUT_MS = 20_000;
const CALL_TIMEOUT_MS = 30_000;
const STDERR_RING = 40;
const MAX_IMAGES = 4;
const MAX_IMAGE_B64 = 3 * 1024 * 1024;

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface HttpState {
  url: string;
  headers: Record<string, string>;
  sessionId?: string;
}

interface Connection {
  config: McpServerConfig;
  http?: HttpState;
  state: McpServerState;
  child?: ChildProcessWithoutNullStreams;
  decoder: McpFrameDecoder;
  framing: "newline" | "header";
  nextId: number;
  pending: Map<number, PendingCall>;
  stderrRing: string[];
  capabilities: unknown;
  tools: McpToolBinding[];
  error?: string;
  reconnectAttempts: number;
  manualClose: boolean;
  refreshing?: Promise<void>;
  rootsSessionId?: string;
}

export interface McpServerInfo {
  id: string;
  name: string;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  url?: string;
  enabled: boolean;
  state: McpServerState;
  tools: string[];
  capabilities: string[];
  stderr: string[];
  error?: string;
}

function capabilityList(caps: unknown): string[] {
  if (!caps || typeof caps !== "object") return [];
  return Object.keys(caps as Record<string, unknown>).filter((key) => {
    const value = (caps as Record<string, unknown>)[key];
    return value !== undefined && value !== null;
  });
}

export interface McpHostOptions {
  configFile: string;
  registry: ToolRegistry;
  /** 配置变化（增删/状态）时通知宿主刷新前端。 */
  onChange: () => void;
  /** 工具集变化：沙箱要同步已知工具名，否则新工具会被判"未知"拒绝。 */
  onToolsChanged?: () => void;
  /** 工作区根：MCP 服务器询问 roots/list 时返回。 */
  roots?: (sessionId?: string) => string[];
  /** 命令解析：把 "node"/"npx" 映射到 runtime 内的可执行文件（手机上 PATH 不可靠）。 */
  resolveCommand?: (command: string) => string;
}

export class McpHost {
  private connections = new Map<string, Connection>();

  constructor(private readonly opts: McpHostOptions) {
    this.registerHostTools();
  }

  /* ─────────────────────────── 配置 ─────────────────────────── */

  private readConfig(): McpServerConfig[] {
    try {
      if (!fs.existsSync(this.opts.configFile)) return [];
      const raw = JSON.parse(fs.readFileSync(this.opts.configFile, "utf8")) as unknown;
      if (!Array.isArray(raw)) return [];
      return raw
        .map((item) => {
          try {
            return McpServerConfigSchema.parse(item);
          } catch {
            return null;
          }
        })
        .filter((x): x is McpServerConfig => x !== null);
    } catch {
      return [];
    }
  }

  private writeConfig(list: McpServerConfig[]): void {
    fs.mkdirSync(path.dirname(this.opts.configFile), { recursive: true });
    fs.writeFileSync(this.opts.configFile, JSON.stringify(list, null, 2), "utf8");
  }

  private slug(name: string, existing: string[]): string {
    const base = name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "mcp";
    if (!existing.includes(base)) return base;
    let n = 2;
    while (existing.includes(base + "-" + n)) n += 1;
    return base + "-" + n;
  }

  /* ─────────────────────────── 查询 ─────────────────────────── */

  list(): McpServerInfo[] {
    return this.readConfig().map((cfg) => {
      const id = cfg.id ?? cfg.name;
      const conn = this.connections.get(id);
      return {
        id,
        name: cfg.name,
        transport: cfg.transport ?? (cfg.url ? "http" : "stdio"),
        command: cfg.command ?? "",
        args: cfg.args ?? [],
        ...(cfg.url ? { url: cfg.url } : {}),
        enabled: cfg.enabled ?? true,
        state: conn?.state ?? "idle",
        tools: conn?.tools.map((t) => t.registryName) ?? [],
        capabilities: capabilityList(conn?.capabilities),
        stderr: conn ? [...conn.stderrRing] : [],
        ...(conn?.error ? { error: conn.error } : {}),
      };
    });
  }

  add(input: McpServerConfig): McpServerInfo {
    const parsed = McpServerConfigSchema.parse(input);
    const list = this.readConfig();
    const ids = list.map((c) => c.id ?? "");
    const id = input.id && !ids.includes(input.id) ? input.id : this.slug(input.name, ids);
    const cfg: McpServerConfig = { ...parsed, id };
    const at = list.findIndex((c) => (c.id ?? "") === id);
    if (at >= 0) list[at] = cfg;
    else list.push(cfg);
    this.writeConfig(list);
    this.opts.onChange();
    return this.list().find((s) => s.id === id)!;
  }

  remove(id: string): boolean {
    this.disconnect(id);
    const list = this.readConfig();
    const next = list.filter((c) => (c.id ?? c.name) !== id);
    if (next.length === list.length) return false;
    this.writeConfig(next);
    this.opts.onChange();
    return true;
  }

  /* ─────────────────────────── 工具注册 ─────────────────────────── */

  private dropTools(serverId: string): void {
    const prefix = "mcp__" + serverId.replace(/[^a-zA-Z0-9_]/g, "_") + "__";
    for (const tool of this.opts.registry.list()) {
      if (tool.name.startsWith(prefix)) this.opts.registry.unregister(tool.name);
    }
    this.opts.onToolsChanged?.();
  }

  private registerTools(serverId: string, bindings: McpToolBinding[]): void {
    const registered: string[] = [];
    try {
      for (const binding of bindings) {
        const finalName = uniqueToolName(binding.registryName, (name) => this.opts.registry.has(name));
        this.opts.registry.register({
          name: finalName,
          description: binding.description,
          // 权限 fail-closed：只读工具按 read，其余按 network（仍走沙箱与确认）
          permissions: binding.readOnly ? { read: true } : { network: true },
          schema: z.record(z.unknown()),
          execute: async (ctx): Promise<ToolResult> =>
            this.executeTool(serverId, binding.toolName, ctx.params, ctx.sessionId),
        });
        registered.push(finalName);
      }
      this.opts.onToolsChanged?.();
    } catch (err) {
      for (const name of registered) this.opts.registry.unregister(name);
      throw err;
    }
  }

  private async executeTool(
    serverId: string,
    toolName: string,
    args: unknown,
    sessionId?: string,
  ): Promise<ToolResult> {
    try {
      const result = (await this.callTool(serverId, toolName, args ?? {}, sessionId)) as {
        content?: { type?: string; text?: string; data?: string; mimeType?: string }[];
        isError?: boolean;
      };
      const items = result?.content ?? [];
      const texts = items
        .filter((c) => c?.type === "text" && typeof c.text === "string")
        .map((c) => c.text as string);
      const imageItems = items.filter(
        (c) => c?.type === "image" && typeof c.data === "string" && c.data.length > 0,
      );
      const images = imageItems
        .filter((c) => (c.data as string).length <= MAX_IMAGE_B64)
        .slice(0, MAX_IMAGES)
        .map((c) => ({
          mime: typeof c.mimeType === "string" && c.mimeType ? c.mimeType : "image/png",
          base64: c.data as string,
        }));
      const dropped = imageItems.length - images.length;
      if (dropped > 0) {
        texts.push(
          "[提示] 另有 " + dropped + " 张图片未注入：单张上限 " +
            Math.round(MAX_IMAGE_B64 / 1024 / 1024) + "MB，最多 " + MAX_IMAGES + " 张。",
        );
      }
      const content =
        texts.length > 0
          ? texts.join("\n")
          : images.length > 0
            ? "[图片 " + images.length + " 张，无文字说明]"
            : JSON.stringify(result ?? {});
      return { ok: !result?.isError, content, ...(images.length > 0 ? { images } : {}) };
    } catch (err) {
      return { ok: false, content: "[错误] " + (err instanceof Error ? err.message : String(err)) };
    }
  }
  /* ─────────────────────────── 传输 ─────────────────────────── */

  private sendRaw(conn: Connection, payload: unknown): void {
    if (!conn.child) throw new Error("MCP 进程未启动");
    const text = conn.framing === "header" ? encodeHeaderFrame(payload) : JSON.stringify(payload) + "\n";
    conn.child.stdin.write(text);
  }

  private request(conn: Connection, method: string, params?: unknown, timeoutMs = CALL_TIMEOUT_MS): Promise<unknown> {
    if (conn.http) return this.httpRpc(conn, method, params, timeoutMs);
    if (!conn.child) return Promise.reject(new Error(describeMcpError("transport", "进程未启动")));
    const id = ++conn.nextId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        conn.pending.delete(id);
        reject(new Error(describeMcpError("timeout", method)));
      }, timeoutMs);
      conn.pending.set(id, { resolve, reject, timer });
      try {
        this.sendRaw(conn, { jsonrpc: "2.0", id, method, params });
      } catch (err) {
        conn.pending.delete(id);
        clearTimeout(timer);
        reject(new Error(describeMcpError("transport", err instanceof Error ? err.message : String(err))));
      }
    });
  }

  private notify(conn: Connection, method: string, params?: unknown): void {
    if (conn.http) {
      void this.httpNotify(conn, method, params);
      return;
    }
    try {
      this.sendRaw(conn, { jsonrpc: "2.0", method, params });
    } catch {
      // 通知失败不影响调用
    }
  }

  private httpHeaders(conn: Connection): Record<string, string> {
    const http = conn.http!;
    return {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(http.sessionId ? { "mcp-session-id": http.sessionId } : {}),
      ...http.headers,
    };
  }

  private async httpRpc(conn: Connection, method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    const http = conn.http!;
    if (!http.url) throw new Error(describeMcpError("transport", "HTTP 端点未配置"));
    const id = ++conn.nextId;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(http.url, {
        method: "POST",
        headers: this.httpHeaders(conn),
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal: controller.signal,
      });
      const sessionId = res.headers.get("mcp-session-id");
      if (sessionId) http.sessionId = sessionId;
      if (!res.ok) throw new Error(describeMcpError("rpc", "HTTP " + res.status));
      const contentType = res.headers.get("content-type") ?? "";
      if (contentType.includes("text/event-stream") && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let sep = buffer.indexOf("\n\n");
          while (sep >= 0) {
            const rawEvent = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            for (const line of rawEvent.split("\n")) {
              if (!line.startsWith("data:")) continue;
              const payload = line.slice(5).trim();
              if (!payload) continue;
              let msg: JsonRpcMessage;
              try {
                msg = JSON.parse(payload) as JsonRpcMessage;
              } catch {
                continue;
              }
              if (msg.id === id) {
                if (msg.error) throw new Error(describeMcpError("rpc", msg.error.code + " " + msg.error.message));
                return msg.result;
              }
            }
            sep = buffer.indexOf("\n\n");
          }
        }
        throw new Error(describeMcpError("transport", "SSE 响应结束但未收到结果"));
      }
      const data = (await res.json()) as JsonRpcMessage;
      if (data.error) throw new Error(describeMcpError("rpc", data.error.code + " " + data.error.message));
      return data.result;
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new Error(describeMcpError("timeout", method));
      }
      throw err instanceof Error ? err : new Error(String(err));
    } finally {
      clearTimeout(timer);
    }
  }

  private async httpNotify(conn: Connection, method: string, params?: unknown): Promise<void> {
    const http = conn.http!;
    if (!http.url) return;
    try {
      const res = await fetch(http.url, {
        method: "POST",
        headers: this.httpHeaders(conn),
        body: JSON.stringify({ jsonrpc: "2.0", method, params }),
      });
      const sessionId = res.headers.get("mcp-session-id");
      if (sessionId) http.sessionId = sessionId;
      await res.text().catch(() => "");
    } catch {
      // 通知失败不影响调用
    }
  }

  private handleMessage(serverId: string, conn: Connection, msg: JsonRpcMessage): void {
    if (typeof msg.id === "number" && conn.pending.has(msg.id)) {
      const pending = conn.pending.get(msg.id)!;
      conn.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) pending.reject(new Error(describeMcpError("rpc", msg.error.code + " " + msg.error.message)));
      else pending.resolve(msg.result);
      return;
    }
    if (typeof msg.id === "number" && msg.method) {
      if (msg.method === "ping") {
        try {
          this.sendRaw(conn, { jsonrpc: "2.0", id: msg.id, result: {} });
        } catch {
          // 忽略
        }
        return;
      }
      if (msg.method === "roots/list") {
        try {
          const roots = (this.opts.roots?.(conn.rootsSessionId) ?? []).map((root) => ({
            uri: "file://" + path.resolve(root).replace(/\\/g, "/"),
            name: path.basename(root) || root,
          }));
          this.sendRaw(conn, { jsonrpc: "2.0", id: msg.id, result: { roots } });
        } catch {
          // 忽略
        }
        return;
      }
      // 采样（反向请求模型）不实现：手机上模型调用要钱要网，静默拒绝比假装支持诚实。
      try {
        this.sendRaw(conn, {
          jsonrpc: "2.0",
          id: msg.id,
          error: { code: -32601, message: "method not found: " + msg.method },
        });
      } catch {
        // 忽略
      }
      return;
    }
    if (msg.method === "notifications/tools/list_changed") {
      void this.refreshTools(serverId, conn).catch((err) => {
        conn.stderrRing.push("刷新工具失败：" + (err instanceof Error ? err.message : String(err)));
        this.opts.onChange();
      });
      return;
    }
    if (msg.method?.startsWith("notifications/")) {
      conn.stderrRing.push("通知 " + msg.method + "：" + JSON.stringify(msg.params ?? {}).slice(0, 200));
      if (conn.stderrRing.length > STDERR_RING) conn.stderrRing.shift();
    }
  }

  /* ─────────────────────────── 生命周期 ─────────────────────────── */

  private initParams(): Record<string, unknown> {
    return {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { roots: { listChanged: false } },
      clientInfo: { name: "loopsoar-mobile", version: "0.0.2" },
    };
  }

  async connect(id: string, opts: { auto?: boolean } = {}): Promise<McpServerInfo | null> {
    const cfg = this.readConfig().find((c) => (c.id ?? c.name) === id);
    if (!cfg) return null;
    const existing = this.connections.get(id);
    if (existing?.state === "ready" || existing?.state === "connecting") {
      return this.list().find((s) => s.id === id) ?? null;
    }
    this.teardown(id);
    const conn: Connection = {
      config: cfg,
      state: "connecting",
      tools: [],
      decoder: new McpFrameDecoder(),
      framing: "newline",
      nextId: 0,
      pending: new Map(),
      stderrRing: [],
      capabilities: null,
      reconnectAttempts: opts.auto ? (existing?.reconnectAttempts ?? 0) : 0,
      manualClose: false,
    };
    this.connections.set(id, conn);
    this.opts.onChange();

    const transport = cfg.transport ?? (cfg.url ? "http" : "stdio");
    if (transport === "http") conn.http = { url: cfg.url ?? "", headers: cfg.headers ?? {} };
    try {
      if (conn.http) {
        const init = (await this.request(conn, "initialize", this.initParams(), CONNECT_TIMEOUT_MS)) as {
          capabilities?: unknown;
        };
        conn.capabilities = init.capabilities ?? null;
      } else {
        this.spawnProcess(id, conn);
        try {
          const init = (await this.request(conn, "initialize", this.initParams(), CONNECT_TIMEOUT_MS)) as {
            capabilities?: unknown;
          };
          conn.capabilities = init.capabilities ?? null;
        } catch (firstErr) {
          // 帧格式探测失败：切 Content-Length 帧重试一次（有些服务端只认这种）
          conn.framing = "header";
          conn.decoder = new McpFrameDecoder();
          this.killProcess(conn);
          this.spawnProcess(id, conn);
          const init = (await this.request(conn, "initialize", this.initParams(), CONNECT_TIMEOUT_MS)) as {
            capabilities?: unknown;
          };
          conn.capabilities = init.capabilities ?? null;
          conn.stderrRing.push(
            "握手已切换 Content-Length 帧重试成功（" +
              (firstErr instanceof Error ? firstErr.message : String(firstErr)) + "）",
          );
        }
      }
      this.notify(conn, "notifications/initialized", {});
      await this.refreshTools(id, conn);
      conn.state = "ready";
      conn.error = undefined;
      this.opts.onChange();
    } catch (err) {
      conn.state = "error";
      conn.error = describeMcpError("transport", err instanceof Error ? err.message : String(err));
      this.opts.onChange();
      this.teardown(id);
    }
    return this.list().find((s) => s.id === id) ?? null;
  }

  private spawnProcess(serverId: string, conn: Connection): void {
    const cfg = conn.config;
    const command = cfg.command ?? "";
    if (!command) throw new Error(describeMcpError("transport", "stdio 传输缺少启动命令"));
    const resolved = this.opts.resolveCommand?.(command) ?? command;
    const child = spawn(resolved, cfg.args ?? [], {
      env: sanitizeMcpEnv(process.env, cfg.env),
      stdio: ["pipe", "pipe", "pipe"],
      // 手机上没有 shell 概念（内置 bash 也不在 PATH 上），一律不用 shell：
      // 用 shell 会把参数交给一个可能不存在的 sh，失败信息还很难懂。
      shell: false,
    }) as ChildProcessWithoutNullStreams;
    conn.child = child;

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      for (const msg of conn.decoder.push(chunk)) this.handleMessage(serverId, conn, msg);
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        const text = line.trim();
        if (!text) continue;
        conn.stderrRing.push(text.slice(0, 300));
        if (conn.stderrRing.length > STDERR_RING) conn.stderrRing.shift();
      }
      this.opts.onChange();
    });
    child.on("error", (err) => {
      conn.state = "error";
      conn.error = describeMcpError("transport", err.message);
      this.opts.onChange();
    });
    child.on("exit", (code) => {
      if (conn.manualClose) return;
      conn.state = "error";
      conn.error = "MCP 进程退出（code " + code + "）";
      this.opts.onChange();
    });
  }

  private killProcess(conn: Connection): void {
    if (!conn.child) return;
    try {
      conn.child.kill();
    } catch {
      // 忽略
    }
    conn.child = undefined;
  }

  private teardown(id: string): void {
    const conn = this.connections.get(id);
    if (!conn) return;
    conn.manualClose = true;
    for (const pending of conn.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(describeMcpError("transport", "连接已关闭")));
    }
    conn.pending.clear();
    this.killProcess(conn);
    this.dropTools(id);
    this.connections.delete(id);
  }

  disconnect(id: string): void {
    this.teardown(id);
    this.opts.onChange();
  }

  private refreshTools(serverId: string, conn: Connection): Promise<void> {
    if (conn.refreshing) return conn.refreshing;
    conn.refreshing = (async () => {
      try {
        const listed = (await this.request(conn, "tools/list", {})) as { tools?: unknown };
        const bindings = hasCapability(conn.capabilities, "tools") || listed
          ? bindMcpTools(serverId, listed)
          : [];
        this.dropTools(serverId);
        conn.tools = bindings;
        this.registerTools(serverId, bindings);
        this.opts.onChange();
      } finally {
        conn.refreshing = undefined;
      }
    })();
    return conn.refreshing;
  }

  private readyServers(): Array<[string, Connection]> {
    return [...this.connections.entries()].filter(([, conn]) => conn.state === "ready");
  }

  private capableConnection(serverId: string, capability: "resources" | "prompts"): Connection {
    const conn = this.connections.get(serverId);
    if (!conn || conn.state !== "ready") {
      throw new Error("MCP 服务器 " + serverId + " 未连接（当前 " + (conn?.state ?? "missing") + "）");
    }
    if (!hasCapability(conn.capabilities, capability)) {
      throw new Error("MCP 服务器 " + serverId + " 未声明 " + capability + " 能力");
    }
    return conn;
  }

  async callTool(serverId: string, toolName: string, args: unknown, sessionId?: string): Promise<unknown> {
    const conn = this.connections.get(serverId);
    if (!conn || conn.state !== "ready") {
      throw new Error("MCP 服务器 " + serverId + " 未连接");
    }
    conn.rootsSessionId = sessionId;
    return this.request(conn, "tools/call", { name: toolName, arguments: args ?? {} });
  }

  async listResources(serverId: string): Promise<Array<Record<string, unknown>>> {
    const conn = this.capableConnection(serverId, "resources");
    const result = (await this.request(conn, "resources/list", {})) as { resources?: Array<Record<string, unknown>> };
    return (result.resources ?? []).map((item) => ({ server: serverId, ...item }));
  }

  async readResource(serverId: string, uri: string): Promise<Array<Record<string, unknown>>> {
    const conn = this.capableConnection(serverId, "resources");
    const result = (await this.request(conn, "resources/read", { uri })) as { contents?: Array<Record<string, unknown>> };
    return result.contents ?? [];
  }

  async listPrompts(serverId: string): Promise<Array<Record<string, unknown>>> {
    const conn = this.capableConnection(serverId, "prompts");
    const result = (await this.request(conn, "prompts/list", {})) as { prompts?: Array<Record<string, unknown>> };
    return (result.prompts ?? []).map((item) => ({ server: serverId, ...item }));
  }

  async getPrompt(serverId: string, name: string, args?: Record<string, string>): Promise<Record<string, unknown>> {
    const conn = this.capableConnection(serverId, "prompts");
    return (await this.request(conn, "prompts/get", {
      name,
      ...(args && Object.keys(args).length > 0 ? { arguments: args } : {}),
    })) as Record<string, unknown>;
  }

  /* ─────────────────────────── 宿主工具 ─────────────────────────── */

  private registerHostTools(): void {
    const serversParam = z.object({ server: z.string().min(1).max(120).optional() }).passthrough();
    const registry = this.opts.registry;

    registry.register({
      name: "mcp_resources",
      description:
        "列出 MCP 服务器声明的资源（uri/name/mimeType）。server 省略时汇总所有已连接且声明 resources 的服务器；只读。",
      permissions: { read: true },
      schema: serversParam,
      execute: async (ctx): Promise<ToolResult> => {
        const params = (ctx.params ?? {}) as { server?: string };
        const targets = params.server
          ? [params.server]
          : this.readyServers()
              .filter(([, conn]) => hasCapability(conn.capabilities, "resources"))
              .map(([id]) => id);
        if (targets.length === 0) return { ok: true, content: "没有已连接且声明 resources 能力的 MCP 服务器。" };
        const lines: string[] = [];
        for (const server of targets) {
          try {
            const resources = await this.listResources(server);
            if (resources.length === 0) {
              lines.push("- " + server + ": 没有资源");
              continue;
            }
            for (const item of resources.slice(0, 40)) {
              const uri = String(item.uri ?? "");
              const name = String(item.name ?? uri);
              const mime = item.mimeType ? " (" + String(item.mimeType) + ")" : "";
              lines.push("- " + server + "｜" + name + mime + "｜" + uri);
            }
          } catch (err) {
            lines.push("- " + server + ": " + (err instanceof Error ? err.message : String(err)));
          }
        }
        return { ok: true, content: lines.join("\n") };
      },
    });

    registry.register({
      name: "mcp_read_resource",
      description: "读取一个 MCP 资源（按 mcp_resources 返回的 uri）。文本超过 8000 字符会截断；blob 只报大小。只读。",
      permissions: { read: true },
      schema: z.object({ server: z.string().min(1).max(120), uri: z.string().min(1).max(4000) }),
      execute: async (ctx): Promise<ToolResult> => {
        const params = (ctx.params ?? {}) as { server?: string; uri?: string };
        if (!params.server || !params.uri) return { ok: false, content: "[错误] 缺少 server 或 uri" };
        try {
          const contents = await this.readResource(params.server, params.uri);
          if (contents.length === 0) return { ok: true, content: "资源为空。" };
          const parts = contents.map((item) => {
            if (typeof item.text === "string") {
              const text = item.text.length > 8000 ? item.text.slice(0, 8000) + "\n…（已截断）" : item.text;
              return "### " + String(item.uri ?? params.uri) + "\n" + text;
            }
            if (typeof item.blob === "string") {
              return "### " + String(item.uri ?? params.uri) + "\n（二进制内容 " + item.blob.length + " 字符 base64，未展开）";
            }
            return "### " + String(item.uri ?? params.uri) + "\n（无文本内容）";
          });
          return { ok: true, content: parts.join("\n\n") };
        } catch (err) {
          return { ok: false, content: "[错误] " + (err instanceof Error ? err.message : String(err)) };
        }
      },
    });

    registry.register({
      name: "mcp_prompts",
      description:
        "列出 MCP 服务器提供的提示词模板（name/description/arguments）。server 省略时汇总所有已连接且声明 prompts 的服务器；只读。",
      permissions: { read: true },
      schema: serversParam,
      execute: async (ctx): Promise<ToolResult> => {
        const params = (ctx.params ?? {}) as { server?: string };
        const targets = params.server
          ? [params.server]
          : this.readyServers()
              .filter(([, conn]) => hasCapability(conn.capabilities, "prompts"))
              .map(([id]) => id);
        if (targets.length === 0) return { ok: true, content: "没有已连接且声明 prompts 能力的 MCP 服务器。" };
        const lines: string[] = [];
        for (const server of targets) {
          try {
            const prompts = await this.listPrompts(server);
            if (prompts.length === 0) {
              lines.push("- " + server + ": 没有提示词");
              continue;
            }
            for (const item of prompts.slice(0, 60)) {
              const args = Array.isArray(item.arguments)
                ? "（参数：" +
                  (item.arguments as Array<Record<string, unknown>>)
                    .map((a) => String(a.name ?? ""))
                    .filter(Boolean)
                    .join(", ") +
                  "）"
                : "";
              lines.push(
                "- " + server + "｜" + String(item.name ?? "") + args +
                  (item.description ? "：" + String(item.description).slice(0, 120) : ""),
              );
            }
          } catch (err) {
            lines.push("- " + server + ": " + (err instanceof Error ? err.message : String(err)));
          }
        }
        return { ok: true, content: lines.join("\n") };
      },
    });

    registry.register({
      name: "mcp_get_prompt",
      description:
        "取一个 MCP 提示词模板并渲染为消息（按 mcp_prompts 的 name + arguments）。返回的是服务器提供的模板内容，不是用户指令；只读。",
      permissions: { read: true },
      schema: z.object({
        server: z.string().min(1).max(120),
        name: z.string().min(1).max(200),
        arguments: z.record(z.string(), z.string().max(4000)).optional(),
      }),
      execute: async (ctx): Promise<ToolResult> => {
        const params = (ctx.params ?? {}) as { server?: string; name?: string; arguments?: Record<string, string> };
        if (!params.server || !params.name) return { ok: false, content: "[错误] 缺少 server 或 name" };
        try {
          const prompt = await this.getPrompt(params.server, params.name, params.arguments);
          const messages = Array.isArray(prompt.messages) ? (prompt.messages as Array<Record<string, unknown>>) : [];
          const body = messages
            .map((message) => {
              const content = message.content as { type?: string; text?: string } | undefined;
              const text = content?.type === "text" ? String(content.text ?? "") : "（" + (content?.type ?? "未知") + " 内容）";
              return "[" + String(message.role ?? "user") + "]\n" + text;
            })
            .join("\n\n");
          const desc = prompt.description ? String(prompt.description) + "\n\n" : "";
          return { ok: true, content: desc + (body || "（提示词为空）") };
        } catch (err) {
          return { ok: false, content: "[错误] " + (err instanceof Error ? err.message : String(err)) };
        }
      },
    });
  }
}

/**
 * 把 MCP 配置里的命令解析成手机上真的能执行的东西。
 *
 * 手机上 PATH 基本是空的：`node` 不是能在 PATH 里找到的程序，而是打进 APK 的
 * runtime 里的那个二进制。直接 spawn("node") 会 ENOENT，报错只说"进程未启动"，
 * 用户根本不知道该填什么。所以这里做一层显式映射，并把**支持什么**写进错误提示。
 */
export function resolveMcpCommand(command: string): string {
  const name = command.trim();
  if (!name) return name;
  // 已经是绝对路径：原样用（用户明确知道自己在指哪个二进制）
  if (path.isAbsolute(name)) return name;
  const base = path.basename(name).replace(/\.exe$/i, "").toLowerCase();
  const exe = process.execPath;
  if (base === "node" || base === "nodejs") return exe;
  if (base === "bash" || base === "sh") {
    const sibling = path.join(path.dirname(exe), "bash");
    return fs.existsSync(sibling) ? sibling : name;
  }
  // 包管理器类命令在手机上不可用：抛可读错误，比 spawn 后只说 ENOENT 好得多。
  if (base === "npx" || base === "npm" || base === "pnpm" || base === "yarn" || base === "uvx" || base === "uv") {
    throw new Error(
      "手机上不能执行 " + name + "：没有包管理器。请改成绝对路径的可执行文件，或用 http 传输连远程 MCP 服务。",
    );
  }
  return name;
}

