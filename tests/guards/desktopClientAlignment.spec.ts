/**
 * 守卫：手机端的「桌面源」客户端只有调 **gateway 里真实存在的路由** 才不算白写。
 *
 * 为什么需要：mobile-ui 另有一条同名守卫（routeAlignment）只扫 `src/api/*.ts`，
 * 那是「本机宿主」的客户端；桌面源在 `src/desktop/` 下，是**另一个宿主**的消费者。
 * 两个宿主、两条守卫，各自钉住自己的真相源。漏了这条，改 gateway 路由时
 * 手机端会静默 404（编译器看不见）。
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

const REPO = path.resolve(__dirname, "../..");
const CLIENT_DIR = path.join(REPO, "packages/mobile-ui/src/desktop");
const POLICY = path.join(REPO, "packages/gateway/src/policy.ts");

/** 客户端里出现的所有裸路径字面量（/api/... 与 /health）。 */
// 允许带查询串（"/api/view?sessionId=" 这种拼接），取路径部分比对。
const CLIENT_PATH = /"(\/(?:api\/[A-Za-z0-9_/-]+|health))(?:\?[^"]*)?"/g;
/** 网关路由表里的 path 字段。 */
const ROUTE_PATH = /path:\s*"(\/[A-Za-z0-9_/-]+)"/g;

function clientPaths(): Set<string> {
  const out = new Set<string>();
  for (const file of fs.readdirSync(CLIENT_DIR)) {
    if (!file.endsWith(".ts")) continue;
    const text = fs.readFileSync(path.join(CLIENT_DIR, file), "utf8");
    for (const match of text.matchAll(CLIENT_PATH)) out.add(match[1]);
  }
  return out;
}

function gatewayPaths(): Set<string> {
  const text = fs.readFileSync(POLICY, "utf8");
  const out = new Set<string>();
  for (const match of text.matchAll(ROUTE_PATH)) out.add(match[1]);
  return out;
}

/**
 * 走本机宿主的路径不算 gateway 路由：它是 /api/desktop/proxy（同源转发），
 * 存在的理由是绕开 Access 对跨域预检的拦截。排除它，其余仍必须对得上 gateway。
 */
const HOST_ONLY_PATHS = new Set<string>(["/api/desktop/proxy"]);

describe("桌面源路由对齐", () => {
  it("手机端桌面源调的每个路径都在 gateway 路由表里", () => {
    const routes = gatewayPaths();
    const missing = [...clientPaths()].filter((p) => !HOST_ONLY_PATHS.has(p) && !routes.has(p));
    expect(missing, "这些路径在 gateway 里不存在：" + missing.join(", ")).toEqual([]);
  });

  it("客户端确实用了 /api/sessions 与 /api/pair（防止守卫空转）", () => {
    const used = clientPaths();
    expect(used.has("/api/sessions")).toBe(true);
    expect(used.has("/api/pair")).toBe(true);
  });
});
