/**
 * MCP 宿主：配置增删、命令解析、HTTP 握手与工具注册。
 *
 * 这一组不需要真子进程：stdio 用"命令不存在"验证错误路径，
 * HTTP 用本地假服务器验证握手/工具名/调用链——这三条是 MCP 最容易坏的地方。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { McpHost, resolveMcpCommand } from "../../packages/mobile-host/src/mcpHost.ts";

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-mcp-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeHost(registry = new ToolRegistry()): McpHost {
  return new McpHost({
    configFile: path.join(dir, "mcp-servers.json"),
    registry,
    onChange: () => {},
    onToolsChanged: () => {},
    roots: () => [dir],
  });
}

describe("命令解析", () => {
  it("node 映射到当前运行时（手机 PATH 是空的）", () => {
    expect(resolveMcpCommand("node")).toBe(process.execPath);
    expect(resolveMcpCommand("nodejs")).toBe(process.execPath);
  });

  it("绝对路径原样保留", () => {
    const absolute = process.platform === "win32" ? "C:/tools/x.exe" : "/usr/local/bin/x";
    expect(resolveMcpCommand(absolute)).toBe(absolute);
  });

  it("包管理器命令给出可读错误（而不是 spawn 后只说 ENOENT）", () => {
    expect(() => resolveMcpCommand("npx")).toThrow(/包管理器/);
    expect(() => resolveMcpCommand("uvx")).toThrow(/包管理器/);
  });
});

describe("配置增删", () => {
  it("新增后能列出，删除后消失", () => {
    const host = makeHost();
    const added = host.add({ name: "fs", transport: "http", url: "https://example.com/mcp" });
    expect(host.list().map((s) => s.name)).toEqual(["fs"]);
    expect(host.remove(added.id)).toBe(true);
    expect(host.list()).toEqual([]);
  });

  it("缺 url 的 http 配置被拒（契约层校验）", () => {
    const host = makeHost();
    expect(() => host.add({ name: "bad", transport: "http" } as never)).toThrow();
  });
});

describe("HTTP 传输", () => {
  it("握手 → 列工具 → 调用，工具名带 mcp__ 前缀", async () => {
    const calls: string[] = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const msg = JSON.parse(body || "{}") as { id?: number; method?: string; params?: unknown };
        calls.push(msg.method ?? "");
        const reply = (result: unknown): void => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
        };
        if (msg.method === "initialize") {
          reply({ protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fake" } });
          return;
        }
        if (msg.method === "tools/list") {
          reply({ tools: [{ name: "echo", description: "回显", inputSchema: { type: "object" } }] });
          return;
        }
        if (msg.method === "tools/call") {
          reply({ content: [{ type: "text", text: "pong" }] });
          return;
        }
        // notifications/initialized 没有 id，直接 200 空
        res.writeHead(202);
        res.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    const registry = new ToolRegistry();
    const host = makeHost(registry);
    try {
      const added = host.add({ name: "fake", transport: "http", url: "http://127.0.0.1:" + port + "/mcp" });
      const info = await host.connect(added.id);
      expect(info?.state).toBe("ready");
      expect(calls).toContain("initialize");
      expect(calls).toContain("tools/list");
      // 工具名统一加前缀，避免和本地工具撞名
      expect(info?.tools).toEqual(["mcp__fake__echo"]);
      expect(registry.has("mcp__fake__echo")).toBe(true);

      const result = (await registry.list().find((t) => t.name === "mcp__fake__echo")!.execute({
        params: {},
        sessionId: "s1",
      } as never)) as { ok: boolean; content: string };
      expect(result.ok).toBe(true);
      expect(result.content).toBe("pong");
    } finally {
      host.disconnect(host.list()[0]?.id ?? "");
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
