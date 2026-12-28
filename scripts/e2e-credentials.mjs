/**
 * Credential vault E2E against a real Electron WebContentsView.
 *
 * Covers a new-password login field, cross-origin SSO navigation, encrypted save,
 * same-origin autofill, and a two-step username-only login page.
 *
 * Usage: node scripts/e2e-credentials.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.resolve(ROOT, "..", "tmp");
fs.mkdirSync(OUT, { recursive: true });
const PASSWORD = "P@ss word-2026";

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

const cdpPort = await freePort();
const dataDir = fs.mkdtempSync(path.join(OUT, "loopsoar-cred-e2e-"));
let targetB = "";

const loginHtml = () => `<!doctype html><html><head><meta charset="utf-8"><title>CAS Login</title>
<style>
body{margin:0;min-height:100vh;background:#e9f1f5;font-family:Segoe UI,Microsoft YaHei,sans-serif;display:grid;place-items:center}
.card{width:360px;background:#fff;border-radius:8px;padding:28px;box-shadow:0 10px 30px #0002}
.title{font-size:20px;font-weight:700;margin-bottom:18px}.row{margin:12px 0}
input{box-sizing:border-box;width:100%;height:42px;padding:0 12px;border:1px solid #ccd5db;border-radius:4px;font-size:15px}
button{width:100%;height:42px;border:0;border-radius:4px;background:#a51c30;color:#fff;font-size:16px;cursor:pointer}
</style></head><body><div class="card"><div class="title">统一身份认证平台</div>
<form id="login-form">
  <div class="row"><input id="account" name="username" autocomplete="username" placeholder="请输入学/工号"></div>
  <div class="row"><input id="password" type="password" name="password" autocomplete="new-password" placeholder="请输入密码"></div>
  <div class="row"><input id="captcha" name="captcha" autocomplete="off" placeholder="请输入验证码"></div>
  <div class="row"><button id="login-btn" type="submit"><span>登 录</span></button></div>
</form></div>
<script>
document.getElementById("login-form").addEventListener("submit", function (event) {
  event.preventDefault();
  setTimeout(function () { window.location.href = ${JSON.stringify(targetB + "/landing")}; }, 180);
});
</script></body></html>`;

const twoStepHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Two step login</title>
<style>body{min-height:100vh;display:grid;place-items:center;background:#f4f6fb;font-family:Segoe UI,sans-serif}.card{width:340px;background:#fff;padding:28px;border-radius:8px;box-shadow:0 10px 30px #0002}input,button{box-sizing:border-box;width:100%;height:42px;margin-top:12px;font-size:15px}button{background:#2563eb;color:#fff;border:0;border-radius:4px}</style></head>
<body><div class="card"><h2>登录</h2><form id="user-form"><input id="account" name="loginName" autocomplete="username" placeholder="邮箱、电话或用户名"><button id="next-btn" type="submit">下一步</button></form></div></body></html>`;

const serverA = http.createServer((req, res) => {
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "referrer-policy": "strict-origin-when-cross-origin",
  });
  res.end(req.url?.startsWith("/two-step") ? twoStepHtml : loginHtml());
});
const serverB = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html><head><meta charset="utf-8"><title>登录成功</title><style>body{min-height:100vh;display:grid;place-items:center;background:#10233a;color:#e9f1f5;font-family:Segoe UI,sans-serif}</style></head><body><h1 id="landing">登录成功 · 应用首页</h1></body></html>`);
});
const portA = await listen(serverA);
const portB = await listen(serverB);
const originA = `http://127.0.0.1:${portA}`;
const originB = `http://127.0.0.1:${portB}`;
targetB = originB;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, timeoutMs, label) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await check();
      if (value) return value;
      last = value;
    } catch (error) {
      last = String(error);
    }
    await sleep(150);
  }
  throw new Error(`wait timeout: ${label}; last=${JSON.stringify(last)}`);
}

function connectCdp(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let seq = 0;
    const pending = new Map();
    ws.addEventListener("open", () => {
      resolve({
        send(method, params = {}) {
          const id = ++seq;
          return new Promise((resolveSend, rejectSend) => {
            pending.set(id, { resolveSend, rejectSend });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        close() { ws.close(); },
      });
    });
    ws.addEventListener("error", (event) => reject(new Error(`websocket error: ${String(event?.message ?? event)}`)));
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      if (!msg.id) return;
      const slot = pending.get(msg.id);
      if (!slot) return;
      pending.delete(msg.id);
      if (msg.error) slot.rejectSend(new Error(`${msg.error.message}: ${JSON.stringify(msg.error.data ?? "")}`));
      else slot.resolveSend(msg.result ?? {});
    });
  });
}

async function evalJs(cdp, expression) {
  const result = await cdp.send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(`eval exception: ${result.exceptionDetails.text} ${JSON.stringify(result.exceptionDetails.exception ?? "")}`);
  }
  return result.result?.value;
}

async function cdpReady(cdp) {
  await waitFor(() => evalJs(cdp, `document.readyState !== "loading"`), 8_000, "CDP document ready");
}

function nodeText(node) {
  if (!node) return "";
  if (node.nodeType === 3) return node.nodeValue || "";
  return (node.children || []).map(nodeText).join("");
}

function findNode(root, predicate) {
  if (!root) return null;
  if (predicate(root)) return root;
  for (const child of [...(root.children || []), ...(root.shadowRoots || [])]) {
    const found = findNode(child, predicate);
    if (found) return found;
  }
  return null;
}

async function clickShadowButton(cdp, label) {
  const doc = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const host = findNode(doc.root, (node) => node.nodeName === "LOOPSOAR-VAULT-UI");
  if (!host) throw new Error(`vault host not found before clicking ${label}`);
  const button = findNode(host, (node) =>
    node.nodeName === "BUTTON" && nodeText(node).replace(/\s+/g, "").includes(label.replace(/\s+/g, "")),
  );
  if (!button?.backendNodeId) throw new Error(`shadow button not found: ${label}`);
  const resolved = await cdp.send("DOM.resolveNode", { backendNodeId: button.backendNodeId });
  await cdp.send("Runtime.callFunctionOn", {
    objectId: resolved.object.objectId,
    functionDeclaration: "function () { this.click(); }",
    userGesture: true,
  });
}

async function screenshot(cdp, file) {
  const shot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
}

const devLog = [];
const app = spawn(process.execPath, ["scripts/dev-gui.mjs"], {
  cwd: ROOT,
  env: {
    ...process.env,
    LOOPSOAR_DATA_DIR: dataDir,
    LOOPSOAR_ELECTRON_ARGS: `--remote-debugging-port=${cdpPort}\n--remote-allow-origins=*`,
    LOOPSOAR_E2E_SHOT: path.join(OUT, "credential-e2e-main.png"),
    LOOPSOAR_E2E_NAV_URL: `${originA}/login`,
    LOOPSOAR_E2E_NAV_WAIT_MS: "4500",
    LOOPSOAR_E2E_BROWSER_CLICK_SELECTOR: "#login-btn",
    LOOPSOAR_E2E_HOLD_MS: "9000",
  },
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});
app.stdout.on("data", (chunk) => devLog.push(chunk.toString("utf8")));
app.stderr.on("data", (chunk) => devLog.push(chunk.toString("utf8")));

let cdp = null;
try {
  const mainTarget = await waitFor(async () => {
    const list = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
    return list.find((item) => String(item.url).startsWith("loopsoar://app/"));
  }, 45_000, "main window target");
  const mainCdp = await connectCdp(mainTarget.webSocketDebuggerUrl);
  try {
    await cdpReady(mainCdp);
    await evalJs(mainCdp, `localStorage.setItem("loopsoar_onboarding_done", "1"); location.reload(); true`);
  } finally {
    mainCdp.close();
  }

  const target = await waitFor(async () => {
    const list = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
    const hit = list.find((item) => String(item.url).startsWith(`${originA}/login`));
    if (!hit) throw new Error(JSON.stringify(list.map((item) => ({ type: item.type, url: item.url }))));
    return hit;
  }, 60_000, "WebContentsView login target");
  cdp = await connectCdp(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("DOM.enable");
  await cdp.send("Runtime.enable");
  await waitFor(() => evalJs(cdp, `document.readyState === "complete" && !!document.querySelector("#password")`), 8_000, "login DOM");

  await evalJs(cdp, `(() => {
    const set = (id, value) => {
      const el = document.getElementById(id);
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };
    set("account", "2024422026");
    set("password", ${JSON.stringify(PASSWORD)});
    set("captcha", "14");
  })()`);

  await waitFor(async () => String(await evalJs(cdp, "location.href")).startsWith(`${originB}/landing`), 15_000, "cross-origin redirect");
  await waitFor(() => evalJs(cdp, `!!document.querySelector('loopsoar-vault-ui')`), 10_000, "save prompt on destination origin");
  const savePrompt = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const hostNode = findNode(savePrompt.root, (node) => node.nodeName === "LOOPSOAR-VAULT-UI");
  if (!findNode(hostNode, (node) => nodeText(node).includes("保存密码"))) throw new Error("save prompt text missing");
  await screenshot(cdp, path.join(OUT, "credential-e2e-save.png"));
  await clickShadowButton(cdp, "保存");

  const credentialFile = await waitFor(() => {
    const stack = [dataDir];
    while (stack.length) {
      const dir = stack.pop();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) stack.push(full);
        else if (entry.name === "browser-credentials.json") return full;
      }
    }
    return null;
  }, 8_000, "credential file");
  const raw = fs.readFileSync(credentialFile, "utf8");
  if (raw.includes(PASSWORD)) throw new Error("password was stored in plaintext");
  if (!raw.includes("2024422026")) throw new Error("saved username missing");

  await cdp.send("Page.navigate", { url: `${originA}/login` });
  await waitFor(() => evalJs(cdp, `document.readyState === "complete" && !!document.querySelector("#password")`), 8_000, "login reload");
  await waitFor(() => evalJs(cdp, `!!document.querySelector('loopsoar-vault-ui')`), 10_000, "autofill prompt");
  await screenshot(cdp, path.join(OUT, "credential-e2e-fill.png"));
  await clickShadowButton(cdp, "填入");
  await waitFor(async () => {
    const value = await evalJs(cdp, `({ u: document.querySelector("#account").value, p: document.querySelector("#password").value })`);
    return value.u === "2024422026" && value.p === PASSWORD ? value : null;
  }, 6_000, "autofilled username/password");

  await cdp.send("Page.navigate", { url: `${originA}/two-step` });
  await waitFor(() => evalJs(cdp, `document.readyState === "complete" && !!document.querySelector("#account")`), 8_000, "two-step page");
  await waitFor(() => evalJs(cdp, `!!document.querySelector('loopsoar-vault-ui')`), 10_000, "username-only autofill prompt");
  const twoStepDoc = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const twoStepHost = findNode(twoStepDoc.root, (node) => node.nodeName === "LOOPSOAR-VAULT-UI");
  if (!findNode(twoStepHost, (node) => nodeText(node).includes("是否填入已保存的账号"))) {
    throw new Error("username-only prompt copy missing");
  }
  await screenshot(cdp, path.join(OUT, "credential-e2e-two-step.png"));
  await clickShadowButton(cdp, "填入");
  await waitFor(() => evalJs(cdp, `document.querySelector("#account").value === "2024422026"`), 6_000, "username-only fill");
  const twoStep = await evalJs(cdp, `({ account: document.querySelector("#account").value, passwords: document.querySelectorAll('input[type="password"]').length })`);
  if (twoStep.account !== "2024422026" || twoStep.passwords !== 0) throw new Error(`two-step fill mismatch: ${JSON.stringify(twoStep)}`);

  console.log("CREDENTIAL_E2E_OK", JSON.stringify({ originA, originB, credentialFile, twoStep }));
  const exitCode = await new Promise((resolve) => {
    if (app.exitCode !== null) resolve(app.exitCode);
    else app.once("exit", (code) => resolve(code ?? 1));
  });
  if (exitCode !== 0) throw new Error(`dev app exited ${exitCode}`);
} catch (error) {
  console.error("CREDENTIAL_E2E_FAIL", error);
  console.error(devLog.join("").slice(-12000));
  process.exitCode = 1;
  try { app.kill("SIGTERM"); } catch { /* already gone */ }
} finally {
  try { cdp?.close(); } catch { /* ignore */ }
  try { serverA.close(); serverB.close(); } catch { /* ignore */ }
  await sleep(500);
  try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* ignore */ }
}
