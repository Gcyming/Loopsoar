/**
 * CDP 探针：在真实的 Chromium 里派发 pointer 事件并读回页面状态。
 *
 * 为什么需要它：滑动这类交互靠截图看不出来——只能靠"派发真事件 → 看界面真的变了"。
 * 这里连 DevTools 的 WebSocket，用 Runtime.evaluate 在页面里 synthesize 一串
 * pointerdown/pointerup（与手指路径等价），再读 .app-stage 的类名判断效果。
 */
import http from "node:http";
// 直接指向 pnpm store 里的 ws：本脚本不属于任何 workspace 包，解析不到裸包名。
import WebSocket from "../node_modules/.pnpm/ws@8.23.1/node_modules/ws/index.js";

import { readFileSync } from "node:fs";

// 参数要么是表达式，要么是 @路径。
// 为什么要文件：表达式里有引号、箭头函数、模板串，走 shell 参数几乎必然被转义坏。
const [, , raw] = process.argv;
if (!raw) {
  console.error("用法: node cdp-probe.mjs '<js>' 或 node cdp-probe.mjs @path/to/expr.js");
  process.exit(2);
}
const expression = raw.startsWith("@") ? readFileSync(raw.slice(1), "utf8") : raw;

const targets = await new Promise((resolve, reject) => {
  http.get("http://127.0.0.1:9222/json", (res) => {
    let body = "";
    res.on("data", (c) => (body += c));
    res.on("end", () => {
      try {
        resolve(JSON.parse(body));
      } catch (err) {
        reject(err);
      }
    });
  }).on("error", reject);
});

const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
if (!page) {
  console.error("没有可用的页面 target");
  process.exit(3);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.once("open", resolve);
  ws.once("error", reject);
});

const result = await new Promise((resolve, reject) => {
  const id = 1;
  ws.on("message", (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.id !== id) return;
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  });
  ws.send(JSON.stringify({
    id,
    method: "Runtime.evaluate",
    params: { expression, returnByValue: true, awaitPromise: true },
  }));
});

ws.close();
console.log(JSON.stringify(result.result?.value ?? result.result ?? null));
