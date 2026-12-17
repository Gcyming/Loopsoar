#!/usr/bin/env node
/**
 * 远程客户端（零依赖）：把 gateway 的 HTTP 协议变成一条命令。
 *
 * 为什么需要它：手工拼 PowerShell 时，引号、编码、二进制落盘、两个头（Access + 配对令牌）
 * 每一样都能咬人一口——今晚已经咬过一次（截图必须 -OutFile，否则 PowerShell 去解析 JPEG）。
 * 把这些固定成脚本，既省事，也让协议有了可执行的说明书：未来的手机端照这个抄。
 *
 * 凭证一律从环境变量读，**不接受也不打印明文**：
 *   LOOPSOAR_GATEWAY_URL      默认 https://gateway.loopsoar.com
 *   LOOPSOAR_GATEWAY_TOKEN    配对换来的令牌（Bearer）
 *   LOOPSOAR_CF_ID            Cloudflare Access Service Token · Client ID（可选）
 *   LOOPSOAR_CF_SECRET        同上 · Client Secret（可选）
 *
 * 用法：
 *   node scripts/remote.mjs health
 *   node scripts/remote.mjs pair 123456 [设备名]
 *   node scripts/remote.mjs status
 *   node scripts/remote.mjs sessions
 *   node scripts/remote.mjs ls [路径]
 *   node scripts/remote.mjs cat  <路径>
 *   node scripts/remote.mjs shot [输出文件]
 *   node scripts/remote.mjs timeline <sessionId>
 *   node scripts/remote.mjs approvals | ask? (见下)
 *   node scripts/remote.mjs approve <requestId> [allow-once|allow-session|deny]
 *   node scripts/remote.mjs asks / answer <requestId> <回答>
 *   node scripts/remote.mjs exec <命令...>
 *   node scripts/remote.mjs 任何命令 --json     # 原样输出 JSON
 */
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const BASE = (process.env.LOOPSOAR_GATEWAY_URL ?? "https://gateway.loopsoar.com").replace(/\/+$/, "");

/** 只带"有值"的头：空值会让某些代理直接判 401，且无谓地暴露凭证存在与否。 */
function headers(withToken) {
  const out = {};
  const id = process.env.LOOPSOAR_CF_ID;
  const secret = process.env.LOOPSOAR_CF_SECRET;
  if (id && secret) {
    out["CF-Access-Client-Id"] = id;
    out["CF-Access-Client-Secret"] = secret;
  }
  const token = process.env.LOOPSOAR_GATEWAY_TOKEN;
  if (withToken && token) out.Authorization = "Bearer " + token;
  return out;
}

function fail(message, extra) {
  console.error("✗ " + message);
  if (extra) console.error(extra);
  process.exit(1);
}

/** 统一请求：把 HTTP 状态与响应体一起报出来（远程排障时"看到原文"比"猜"有用得多）。 */
async function call(method, pathname, options = {}) {
  const url = BASE + pathname;
  const init = { method, headers: { ...headers(options.auth !== false), ...(options.body ? { "content-type": "application/json" } : {}) } };
  if (options.body) init.body = JSON.stringify(options.body);
  let response;
  try {
    response = await fetch(url, init);
  } catch (err) {
    fail("请求失败（网络/DNS/隧道）", err instanceof Error ? err.message : String(err));
  }
  if (options.raw) {
    if (!response.ok) fail("HTTP " + response.status, await response.text());
    return response;
  }
  const text = await response.text();
  if (!response.ok) fail("HTTP " + response.status + " " + (response.statusText || ""), text.slice(0, 800));
  try {
    return text.length > 0 ? JSON.parse(text) : null;
  } catch {
    return text;
  }
}

function print(value) {
  console.log(JSON.stringify(value, null, 2));
}

const [command, ...rest] = process.argv.slice(2);
const asJson = rest.includes("--json");
const args = rest.filter((arg) => arg !== "--json");

if (!command) {
  fail("缺少命令。可用：health | pair | status | sessions | timeline | approvals | approve | asks | answer | ls | cat | shot | exec");
}

if (command === "health") {
  const health = await call("GET", "/health", { auth: false });
  if (asJson) print(health);
  else {
    console.log("服务    : " + health.service + " (protocol " + health.protocol + ")");
    console.log("主机    : " + health.host);
    console.log("档位    : " + health.mode);
    console.log("锁定    : " + (health.locked ? "是" : "否"));
    console.log("配对窗口: " + (health.pairingOpen ? "开着" : "关闭"));
  }
} else if (command === "pair") {
  const code = args[0];
  if (!code) fail("用法：pair <六位码> [设备名]");
  const out = await call("POST", "/api/pair", { auth: false, body: { code, label: args[1] ?? "remote-cli" } });
  if (asJson) print(out);
  else {
    console.log("配对成功。把下面这行加进环境变量（不要提交到仓库）：");
    console.log("");
    console.log('  $env:LOOPSOAR_GATEWAY_TOKEN = "' + out.token + '"');
  }
} else if (command === "status") {
  const status = await call("GET", "/api/device/status");
  if (asJson) print(status);
  else {
    console.log("档位: " + status.mode + "（" + status.label + "，level " + status.level + "）");
    console.log("空闲降级: " + (status.idleTimeoutMs > 0 ? Math.round(status.idleTimeoutMs / 60000) + " 分钟" : "不降"));
    console.log("待批准: " + (status.pending ? new Date(status.pending.expiresAt).toLocaleString() : "无"));
  }
} else if (command === "sessions") {
  const out = await call("GET", "/api/sessions");
  if (asJson) print(out);
  else for (const s of out.sessions) console.log(s.status.padEnd(8) + s.id + "  " + s.title + "  (" + s.turns + " 轮)");
} else if (command === "ls") {
  const target = args[0] ?? "";
  const out = await call("GET", "/api/fs/list?path=" + encodeURIComponent(target));
  if (asJson) print(out);
  else {
    console.log(out.path);
    for (const entry of out.entries) {
      console.log("  " + (entry.kind === "directory" ? "d " : "  ") + String(entry.bytes).padStart(9) + "  " + entry.name);
    }
    if (out.omitted > 0) console.log("  …还有 " + out.omitted + " 项未显示");
  }
} else if (command === "cat") {
  const target = args[0];
  if (!target) fail("用法：cat <路径>");
  const out = await call("GET", "/api/fs/read?path=" + encodeURIComponent(target));
  if (asJson) print(out);
  else process.stdout.write(out.text);
} else if (command === "shot") {
  const file = path.resolve(args[0] ?? "remote-shot.jpg");
  const response = await call("POST", "/api/screenshot", { raw: true, body: { maxWidth: 1600 } });
  const bytes = Buffer.from(await response.arrayBuffer());
  await fs.writeFile(file, bytes);
  console.log("已保存 " + file + "  (" + Math.round(bytes.length / 1024) + " KB, " + (response.headers.get("x-shot-size") ?? "?") + ")");
} else if (command === "timeline") {
  const sessionId = args[0];
  if (!sessionId) fail("用法：timeline <sessionId>");
  const out = await call("GET", "/api/timeline?sessionId=" + encodeURIComponent(sessionId));
  if (asJson) print(out);
  else {
    console.log("会话 " + out.sessionId + (out.truncated ? "（已截断，只显示最近部分）" : ""));
    for (const item of out.items) {
      if (item.kind === "message") {
        console.log("\n[" + item.role + "] " + item.text);
      } else {
        const mark = item.status === "ok" ? "✓" : item.status === "failed" ? "✗" : "…";
        console.log("\n" + mark + " " + item.name + "  " + item.args);
        if (item.content) console.log("  → " + item.content);
        if (item.error) console.log("  ! " + item.error);
      }
    }
  }
} else if (command === "approvals") {
  const out = await call("GET", "/api/approvals");
  if (asJson) print(out);
  else if (out.approvals.length === 0) console.log("没有待确认的请求");
  else for (const a of out.approvals) console.log(a.requestId + "  " + a.toolName + (a.target ? "  → " + a.target : "") + (a.reason ? "  （" + a.reason + "）" : ""));
} else if (command === "approve") {
  const [requestId, choice = "allow-once"] = args;
  if (!requestId) fail("用法：approve <requestId> [allow-once|allow-session|deny]");
  const out = await call("POST", "/api/approvals/respond", { body: { requestId, choice } });
  console.log(out.received ? "已结算 " + requestId + " → " + choice : "未命中（重复或已过期）");
} else if (command === "asks") {
  const out = await call("GET", "/api/asks");
  if (asJson) print(out);
  else if (out.asks.length === 0) console.log("没有待回答的询问");
  else for (const a of out.asks) console.log(a.requestId + "  " + a.question + "  [" + a.options.map((o) => o.label).join(" / ") + "]");
} else if (command === "answer") {
  const [requestId, ...rest] = args;
  if (!requestId) fail("用法：answer <requestId> <回答>");
  const out = await call("POST", "/api/asks/respond", { body: { requestId, answer: rest.join(" ") } });
  console.log(out.received ? "已回答 " + requestId : "未命中（重复或已过期）");
} else if (command === "exec") {
  const line = args.join(" ");
  if (!line) fail("用法：exec <命令...>");
  const out = await call("POST", "/api/exec", { body: { command: line } });
  if (asJson) print(out);
  else {
    if (out.stdout) process.stdout.write(out.stdout);
    if (out.stderr) process.stderr.write(out.stderr);
    console.log("\n[exit " + String(out.code) + (out.timedOut ? " · 超时" : "") + (out.truncated ? " · 输出被截断" : "") + " · " + out.ms + "ms]");
  }
} else {
  fail("未知命令：" + command);
}
