/**
 * 极简静态文件服务（mobile-ui 构建产物）。
 *
 * 只服务 GET/HEAD；防目录穿越；SPA 回退到 index.html；/api 与 /ws 由调用方先处理。
 */
import fs from "node:fs";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

export function contentTypeOf(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

/**
 * 返回 true 表示请求已处理；false 表示静态目录不存在/未配置，交给调用方回 404。
 */
export function serveStatic(req: IncomingMessage, res: ServerResponse, rootDir: string | undefined): boolean {
  if (!rootDir) return false;
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") return false;
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
  } catch {
    pathname = "/";
  }
  const root = path.resolve(rootDir);
  const relative = pathname.replace(/^\/+/, "");
  const candidate = path.resolve(root, relative);
  // 防目录穿越：解析后必须仍在根内
  if (candidate !== root && !candidate.startsWith(root + path.sep)) return false;

  const indexPath = path.join(root, "index.html");
  let file = candidate;
  try {
    const stat = fs.statSync(candidate);
    if (stat.isDirectory()) file = path.join(candidate, "index.html");
  } catch {
    // 不存在：SPA 回退（有扩展名的资源文件回 404，避免把 js 请求喂成 html）
    if (path.extname(candidate) !== "") {
      if (fs.existsSync(candidate)) {
        file = candidate;
      } else {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return true;
      }
    } else {
      file = indexPath;
    }
  }

  let data: Buffer;
  try {
    data = fs.readFileSync(file);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not Found");
    return true;
  }
  res.writeHead(200, {
    "content-type": contentTypeOf(file),
    "content-length": String(data.length),
    "cache-control": file.endsWith("index.html") ? "no-cache" : "public, max-age=3600",
  });
  res.end(method === "HEAD" ? undefined : data);
  return true;
}
