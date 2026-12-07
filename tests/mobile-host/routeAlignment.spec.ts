/**
 * 路由守卫：客户端调用的每个 /api/* 都必须在宿主侧有实现。
 *
 * 为什么需要这条测试：`/api/models/fetch` 曾经在一次重构里被整段替换掉——
 * 类型检查过得去（handler 仍被 import），运行时却回 404 "未找到该接口"，
 * 表现为"获取模型列表"永远失败、模型加不上。这类错误**编译器看不见**：
 * import 存在但没调用，不会产生 unused 警告（它被当作值用过）。
 *
 * 做法：把 UI 层出现的所有 /api/... 字面量，与宿主层实际 dispatch 的路径集合比对。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const REPO = path.resolve(__dirname, "../..");
const API_PATH = /"(\/api\/[A-Za-z0-9_/-]+)"/g;
const EQ_PATH = /pathname === "(\/api\/[A-Za-z0-9_/-]+)"/g;
const PREFIX_PATH = /pathname\.startsWith\("(\/api\/[A-Za-z0-9_/-]+)"\)/g;

function clientPaths(): Set<string> {
  const dir = path.join(REPO, "packages/mobile-ui/src/api");
  const out = new Set<string>();
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".ts")) continue;
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    for (const match of text.matchAll(API_PATH)) out.add(match[1]);
  }
  return out;
}

function serverPaths(): Set<string> {
  const dir = path.join(REPO, "packages/mobile-host/src");
  const out = new Set<string>();
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".ts")) continue;
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    for (const match of text.matchAll(EQ_PATH)) out.add(match[1]);
    for (const match of text.matchAll(PREFIX_PATH)) out.add(match[1]);
  }
  return out;
}

describe("路由对齐", () => {
  it("UI 调的每个 /api 路径都有宿主实现", () => {
    const server = serverPaths();
    const missing: string[] = [];
    for (const client of clientPaths()) {
      // 前缀路由：/api/mcp/remove 由 startsWith("/api/mcp") 覆盖
      const covered = [...server].some((entry) => client === entry || client.startsWith(entry + "/"));
      if (!covered) missing.push(client);
    }
    expect(missing).toEqual([]);
  });

  it("模型探测两条路由确实被 dispatch（回归：曾经整段丢失）", () => {
    const server = serverPaths();
    expect(server.has("/api/models/fetch")).toBe(true);
    expect(server.has("/api/models/headers")).toBe(true);
  });
});
