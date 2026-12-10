/**
 * 工具注册表质量守卫。
 *
 * 这一轮补了十来个工具，最容易出的问题不是逻辑错，而是**注册得潦草**：
 *   · 名字写成 camelCase（模型按名字挑工具，风格不一致会降低命中）；
 *   · description 一句话都没有（模型只能瞎猜，调用质量直接掉）；
 *   · 忘写 permissions（沙箱按 read/write/terminal/network 判定，缺了就是漏判）；
 *   · 没有 schema（参数校验形同虚设）。
 *
 * 这些都是"看一眼就能发现"的问题——所以让守卫看，而不是靠人 review。
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { registerAllTools } from "../../packages/mobile-host/src/toolPack.ts";

function buildRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  registerAllTools({
    registry,
    execEngine: { run: async () => ({ ok: true }) } as never,
    backgroundJobs: { start: () => ({ id: "x" }), get: () => undefined, list: () => [], kill: () => false } as never,
    getLlm: () => undefined,
    workspaceRoot: () => process.cwd(),
    memory: {} as never,
    skills: {} as never,
    todos: {} as never,
    ask: {} as never,
    searchEngine: () => "bing",
    platform: {} as never,
    checkpoints: { list: () => [], save: () => ({}), restore: () => ({ restored: [], missing: [] }) } as never,
    skillsDir: "/tmp/loopsoar-skill-guard",
    journalOf: () => undefined,
    browse: { resolveIps: async () => [], getSearchEngine: () => "bing" } as never,
    extraTools: [],
  });
  return registry;
}

describe("工具注册表质量", () => {
  const tools = buildRegistry().list();

  it("名字一律 snake_case（模型按名字选工具，风格要统一）", () => {
    const bad = tools.filter((tool) => !/^[a-z][a-z0-9_]*$/.test(tool.name)).map((tool) => tool.name);
    expect(bad, "这些工具名不是 snake_case：" + bad.join(", ")).toEqual([]);
  });

  it("每个工具都有像样的 description（≥12 字）", () => {
    const bad = tools.filter((tool) => (tool.description ?? "").trim().length < 12).map((tool) => tool.name);
    expect(bad, "这些工具的说明太短，模型无法判断何时使用：" + bad.join(", ")).toEqual([]);
  });

  it("每个工具都声明了至少一类权限（否则沙箱会漏判）", () => {
    const bad = tools
      .filter((tool) => {
        const perms = tool.permissions as Record<string, unknown>;
        return !perms || !["read", "write", "terminal", "network", "browser"].some((key) => perms[key] === true);
      })
      .map((tool) => tool.name);
    expect(bad, "这些工具没有声明权限：" + bad.join(", ")).toEqual([]);
  });

  it("每个工具都能产出参数 schema（缺少就是没校验）", () => {
    const registry = buildRegistry();
    const bad = registry
      .list()
      .filter((tool) => {
        try {
          return !(tool.schema ?? tool.parameters);
        } catch {
          return true;
        }
      })
      .map((tool) => tool.name);
    expect(bad, "这些工具没有 schema：" + bad.join(", ")).toEqual([]);
  });

  it("工具数不低于基线（防止误删）", () => {
    // 47 = toolPack 注册的工具数（MCP 的 4 个由 McpHost 连接时注册，不在这里）；
    // 只增不减：真要删工具，必须同步改这里并说明原因。
    expect(tools.length).toBeGreaterThanOrEqual(47);
  });
});
