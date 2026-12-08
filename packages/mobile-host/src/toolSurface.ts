/**
 * 工具可见面：默认策略（plan 只读 / build 全开）∩ 当前 loop 限制。
 *
 * 单独成文件有两个原因：
 *   1. server.ts 是组合根，只该读起来像目录；这段是"策略计算"，属于可测逻辑；
 *   2. loop 的收紧规则（关闭阶段剔除工具、allowedTools 取交集）必须被单测固定住 ——
 *      它一旦放宽就是权限漏洞，不该只能靠读组合根来验证。
 */
import type { ToolRegistry } from "loopsoar-core/tools/registry";
import type { LoopStore } from "./loopStore.js";

/** 工具分类：给设置页展示，也决定 plan 模式下哪些工具可见。 */
export type MobileToolCategory = "read" | "write" | "terminal" | "network" | "memory" | "agent" | "other";

export function categoryOfTool(name: string, permissions: Record<string, unknown> | undefined): MobileToolCategory {
  if (name.startsWith("memory_") || name.startsWith("skill_")) return "memory";
  if (name.startsWith("delegate_") || name.startsWith("subagent_") || name === "todo_write" || name === "ask_user") return "agent";
  if (permissions?.browser) return "network";
  if (permissions?.terminal) return "terminal";
  if (permissions?.network) return "network";
  if (permissions?.write) return "write";
  if (permissions?.read) return "read";
  return "other";
}

/** plan 模式下只放只读类工具（与桌面「plan 只读」语义一致）。 */
export function planAllowed(category: MobileToolCategory): boolean {
  return category === "read" || category === "memory" || category === "agent";
}

export function buildToolAllowlist(
  registry: ToolRegistry,
  loopStore: LoopStore,
  mode: "build" | "plan" | undefined,
): string[] | undefined {
  const all = registry.list().map((tool) => tool.name);
  const base =
    mode === "plan"
      ? registry
          .list()
          .filter((tool) => planAllowed(categoryOfTool(tool.name, tool.permissions as Record<string, unknown>)))
          .map((tool) => tool.name)
      : undefined;
  return loopStore.restrictTools(base, all);
}
