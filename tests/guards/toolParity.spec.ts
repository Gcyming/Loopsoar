/**
 * 两端工具对照守卫。
 *
 * 用户要求"与 PC 同步发布"。这个守卫做两件事，都不依赖手写清单：
 *   ① 用**真实注册表**跑一遍工具装配，拿到移动端实际注册了哪些工具；
 *   ② 扫 PC 源码里的 `registry.register({ name: "x" })`，凡是 PC 有而对照表没写的，直接失败。
 *
 * 也就是说：PC 新增工具 → CI 红 → 必须来这张表里表态（shipped 或写原因）。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { registerAllTools } from "../../packages/mobile-host/src/toolPack.ts";
import { PARITY_ALIASES, TOOL_PARITY, CAPABILITY_GAPS } from "../../packages/mobile-host/src/parity.ts";

/** 工具装配需要的一堆宿主依赖；这里只关心"注册了哪些名字"，所以给最小替身。 */
function realMobileTools(): Set<string> {
  const registry = new ToolRegistry();
  const noop = (): void => {};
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
    skillsDir: path.join(process.cwd(), ".tmp-parity-skills"),
    journalOf: () => undefined,
    browse: { resolveIps: async () => [], getSearchEngine: () => "bing" } as never,
    extraTools: [],
  });
  noop();
  // MCP 的四个宿主工具由 McpHost 在连接时注册（不在 toolPack 里），
  // 这里从源码扫出真实名字并进集合——不另维护一份清单。
  const mcpSource = fs.readFileSync(path.join(process.cwd(), "packages", "mobile-host", "src", "mcpHost.ts"), "utf8");
  for (const hit of mcpSource.matchAll(/name: "(mcp_[a-z_]+)"/g)) registry.register({
    name: hit[1] as string,
    description: "mcp",
    permissions: { read: true },
    schema: z.object({}),
    execute: async () => ({ ok: true, content: "" }),
  });
  return new Set(registry.list().map((tool) => tool.name));
}

/** 扫 PC 源码里注册的工具名（只认 name: 紧跟 register({ 的形状附近）。 */
function pcToolNames(): string[] {
  const root = path.join(process.cwd(), "packages", "shell", "src", "main");
  const names = new Set<string>();
  const walk = (dir: string): void => {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(abs); continue; }
      if (!entry.name.endsWith(".ts")) continue;
      let text = "";
      try { text = fs.readFileSync(abs, "utf8"); } catch { continue; }
      // 只取 registry.register({ ... name: "x" ... }) 的第一个 name（同一对象里后面的 name 是别的字段）
      for (const call of text.matchAll(/registry\.register\(\s*\{/g)) {
        const slice = text.slice(call.index ?? 0, (call.index ?? 0) + 400);
        const hit = /name:\s*"([a-z_]+)"/.exec(slice);
        if (hit?.[1]) names.add(hit[1]);
      }
    }
  };
  walk(root);
  return [...names].sort();
}

describe("两端能力对照", () => {
  it("标 shipped 的工具在真实注册表里存在（替身也算）", () => {
    const mobile = realMobileTools();
    const missing: string[] = [];
    for (const row of TOOL_PARITY) {
      if (row.status !== "shipped") continue;
      const name = PARITY_ALIASES[row.tool] ?? row.tool;
      if (!mobile.has(name)) missing.push(row.tool + " → " + name);
    }
    expect(missing, "标了已对齐但移动端没注册：" + missing.join(", ")).toEqual([]);
  });

  it("标 intentionally-absent 的确实没注册，而且写了理由", () => {
    const mobile = realMobileTools();
    const stale: string[] = [];
    for (const row of TOOL_PARITY) {
      if (row.status !== "intentionally-absent") continue;
      expect(row.reason, row.tool + " 缺少不做的理由").toBeTruthy();
      if (mobile.has(row.tool)) stale.push(row.tool);
    }
    expect(stale, "这些工具已经实现了，请把状态改成 shipped").toEqual([]);
  });

  it("PC 源码里的每个工具都在对照表里表过态", () => {
    const declared = new Set(TOOL_PARITY.map((row) => row.tool));
    const uncovered = pcToolNames().filter((name) => !declared.has(name));
    expect(uncovered, "PC 新增了这些工具，请在 parity.ts 里补一行：" + uncovered.join(", ")).toEqual([]);
  });

  it("能力级缺口逐条写清原因", () => {
    expect(CAPABILITY_GAPS.length).toBeGreaterThan(0);
    for (const gap of CAPABILITY_GAPS) expect(gap.reason.length).toBeGreaterThan(5);
  });
});
