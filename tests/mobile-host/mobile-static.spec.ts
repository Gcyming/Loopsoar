/**
 * 静态服务：mobile-ui 构建产物由同一进程吐出（PWA 同源，免单独端口/免 CORS）。
 * 覆盖 content-type、SPA 回退、缺资源 404、目录穿越拒绝，以及静态服务不影响 /api。
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { serveStatic } from "../../packages/mobile-host/src/static.ts";
import { startHost, stopHost } from "./helpers.ts";

const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-static-"));
fs.writeFileSync(path.join(staticDir, "index.html"), "<!doctype html><title>Loopsoar Mobile</title>");
fs.mkdirSync(path.join(staticDir, "assets"));
fs.writeFileSync(path.join(staticDir, "assets", "app.js"), "console.log('mobile-ui');");
fs.writeFileSync(path.join(staticDir, "assets", "app.css"), "body{margin:0}");

afterAll(() => {
  fs.rmSync(staticDir, { recursive: true, force: true });
});

/** 原样发送路径（fetch 会先规范化 URL，测不出服务端自己的穿越防护）。 */
function rawGet(baseUrl: string, rawPath: string): Promise<{ status: number; body: string }> {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: url.hostname, port: url.port, method: "GET", path: rawPath },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

describe("mobile-host 静态服务", () => {
  it("同源服务 index/assets，SPA 回退，缺资源 404", async () => {
    const started = await startHost({ staticDir });
    try {
      const index = await fetch(started.url + "/");
      expect(index.status).toBe(200);
      expect(index.headers.get("content-type")).toContain("text/html");
      expect(index.headers.get("cache-control")).toBe("no-cache");
      expect(await index.text()).toContain("Loopsoar Mobile");

      const js = await fetch(started.url + "/assets/app.js");
      expect(js.status).toBe(200);
      expect(js.headers.get("content-type")).toContain("text/javascript");
      expect(await js.text()).toContain("mobile-ui");

      const css = await fetch(started.url + "/assets/app.css");
      expect(css.status).toBe(200);
      expect(css.headers.get("content-type")).toContain("text/css");

      // 前端路由（无扩展名）回退到 index.html，刷新不 404
      const route = await fetch(started.url + "/sessions/demo");
      expect(route.status).toBe(200);
      expect(await route.text()).toContain("Loopsoar Mobile");

      // 带扩展名但不存在：必须 404，不能把 JS 请求喂成 HTML
      const missing = await fetch(started.url + "/assets/missing.js");
      expect(missing.status).toBe(404);

      const head = await fetch(started.url + "/", { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).not.toBe("0");
    } finally {
      await stopHost(started);
    }
  });

  it("目录穿越被拒绝；静态服务不影响 /api 鉴权", async () => {
    const started = await startHost({ staticDir });
    try {
      // HTTP 层：URL 解析会把 %2e%2e 归一化掉，穿越请求最多落到 SPA 回退（200 index），
      // 绝不能读到根目录外的文件。
      for (const rawPath of ["/%2e%2e/%2e%2e/etc/passwd", "/..%2f..%2fetc/passwd"]) {
        const traversal = await rawGet(started.url, rawPath);
        expect(traversal.body, rawPath).not.toContain("root:");
      }
      // 直接测守卫：%2f 不会被 URL 归一化，解码后是真正的 ../..，必须拒绝处理（返回 false）。
      const req = { method: "GET", url: "/..%2f..%2fetc/passwd" } as any;
      const writes: number[] = [];
      const res = {
        writeHead: (status: number) => writes.push(status),
        end: () => undefined,
      } as any;
      expect(serveStatic(req, res, staticDir)).toBe(false);
      expect(writes).toEqual([]);

      const health = await fetch(started.url + "/api/health");
      expect(health.status).toBe(200);
      const protectedApi = await fetch(started.url + "/api/sessions");
      expect(protectedApi.status).toBe(401);
    } finally {
      await stopHost(started);
    }
  });
});
