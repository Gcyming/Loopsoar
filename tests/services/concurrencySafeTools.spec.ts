/**
 * 工具并发安全判定：浏览器工具即使只声明 read，也共享活动标签/快照 ref 注册表，
 * 不能进入通用只读结果缓存（否则连续两次 browser_snapshot 会被缓存折叠）。
 */
import { describe, expect, it } from "vitest";
import type { ToolRegistry } from "loopsoar-core/tools/registry";
import { isConcurrencySafeTool } from "../../packages/services/src/chat.ts";

const registry = {
  get(name: string) {
    switch (name) {
      case "file_read":
      case "browser_snapshot":
      case "browser_screenshot":
        return { permissions: { read: true } };
      case "browser_click":
        return { permissions: { browser: true } };
      case "web_search":
        return { permissions: { read: true, network: true } };
      case "file_write":
        return { permissions: { read: true, write: true } };
      default:
        return undefined;
    }
  },
} as unknown as ToolRegistry;

describe("isConcurrencySafeTool", () => {
  it("纯读本地工具可并发/缓存，浏览器族强制串行且不缓存", () => {
    expect(isConcurrencySafeTool(registry, "file_read")).toBe(true);
    expect(isConcurrencySafeTool(registry, "browser_snapshot")).toBe(false);
    expect(isConcurrencySafeTool(registry, "browser_screenshot")).toBe(false);
    expect(isConcurrencySafeTool(registry, "browser_click")).toBe(false);
  });

  it("有网络/写入副作用或未注册的工具一律不安全", () => {
    expect(isConcurrencySafeTool(registry, "web_search")).toBe(false);
    expect(isConcurrencySafeTool(registry, "file_write")).toBe(false);
    expect(isConcurrencySafeTool(registry, "missing_tool")).toBe(false);
    expect(isConcurrencySafeTool(undefined, "file_read")).toBe(false);
  });
});
