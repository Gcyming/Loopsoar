/**
 * Legacy login credential E2E：
 * 复现「同源 iframe + 隐藏真实密码框/可见占位框 + 无文本图片登录按钮 + form.submit()」。
 *
 * 覆盖：
 *   1) 登录提交被捕获，iframe 成功跳到 /home 后，顶层页面弹出保存密码卡片；
 *   2) 保存后磁盘无明文密码；
 *   3) 重登时点击占位密码框后弹出填入卡片，点填入能写回真实账号密码字段。
 *
 * 用法：node scripts/e2e-credentials-legacy.mjs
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

const USERNAME = "2024422026";
const PASSWORD = "Legacy-P@ss word-2026";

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

const loginHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Legacy Campus Login</title>
<style>
html,body{margin:0;padding:0;width:100%;height:100%;font-family:"Microsoft YaHei",sans-serif;background:#6ba5dc}
.wrap{width:360px;margin:70px auto}
form{margin:0}
input[type="text"],input[type="password"]{box-sizing:border-box;display:block;width:320px;height:42px;margin:10px 0;padding:0 10px;border:0;font-size:16px}
.loginButtonHK{display:block;width:320px;height:44px;margin-top:12px;border:0;border-radius:22px;background:#45d67a;cursor:pointer}
</style></head><body><div class="wrap">
<form name="loginform" method="post" action="/login_judge">
  <input type="text" id="name_text" value="用户名">
  <input type="text" name="name" id="name" style="display:none" value="">
  <input type="password" name="password" id="password" style="display:none" value="">
  <input type="text" id="password_text" value="密码">
  <input type="button" id="loginButton" class="loginButtonHK" onclick="selfLogin()">
</form>
</div>
<script>
const nameText = document.getElementById("name_text");
const name = document.getElementById("name");
const passwordText = document.getElementById("password_text");
const password = document.getElementById("password");
nameText.addEventListener("focus", function () {
  nameText.style.display = "none";
  name.style.display = "block";
  name.value = "";
  name.focus();
});
name.addEventListener("blur", function () {
  if (!name.value.trim()) {
    name.style.display = "none";
    nameText.style.display = "block";
  }
});
passwordText.addEventListener("focus", function () {
  passwordText.style.display = "none";
  password.style.display = "block";
  password.value = "";
  password.focus();
});
password.addEventListener("blur", function () {
  if (!password.value) {
    password.style.display = "none";
    passwordText.style.display = "block";
  }
});
function selfLogin() {
  if (!name.value || !password.value) return;
  if (password.value.indexOf("ENC:") !== 0) {
    password.value = "ENC:" + password.value.split("").reverse().join("");
  }
  document.loginform.submit();
}
</script></body></html>`;

const homeHtml = `<!doctype html><html><head><meta charset="utf-8"><title>Login Home</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#eef5fb;font-family:sans-serif}</style>
</head><body><h1 id="home">登录成功</h1></body></html>`;

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/outer") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>Self Service</title>
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>
</head><body><iframe id="entry" src="/bridge" name="main"></iframe></body></html>`);
    return;
  }
  if (url.pathname === "/bridge") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><script>location.replace("/login")</script>`);
    return;
  }
  if (url.pathname === "/login") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(loginHtml);
    return;
  }
  if (url.pathname === "/home") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(homeHtml);
    return;
  }
  if (url.pathname === "/login_judge" && req.method === "POST") {
    const params = new URLSearchParams(await readBody(req));
    const username = params.get("name") || "";
    const sent = params.get("password") || "";
    const decoded = sent.startsWith("ENC:") ? sent.slice(4).split("").reverse().join("") : sent;
    const ok = username === USERNAME && decoded === PASSWORD;
    if (ok) {
      res.writeHead(302, { Location: "/home" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(loginHtml);
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});

const origin = `http://127.0.0.1:${await listen(server)}`;
const cdpPort = await freePort();
const dataDir = fs.mkdtempSync(path.join(OUT, "loopsoar-cred-legacy-"));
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
      if (msg.error) slot.rejectSend(new Error(msg.error.message));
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
    throw new Error(`eval exception: ${result.exceptionDetails.text}`);
  }
  return result.result?.value;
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

async function shadowButton(cdp, label) {
  const doc = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const host = findNode(doc.root, (node) => node.nodeName === "LOOPSOAR-VAULT-UI");
  if (!host) throw new Error("vault host not found");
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

async function clickFrameElement(cdp, selector) {
  const point = await evalJs(cdp, `(() => {
    const frame = document.querySelector("#entry");
    const doc = frame && frame.contentDocument;
    const el = doc && doc.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const fr = frame.getBoundingClientRect();
    return {
      x: fr.left + (frame.clientLeft || 0) + r.left + r.width / 2,
      y: fr.top + (frame.clientTop || 0) + r.top + r.height / 2,
    };
  })()`);
  if (!point) throw new Error(`frame element not found: ${selector}`);
  await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: point.x, y: point.y, button: "left", clickCount: 1 });
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: point.x, y: point.y, button: "left", clickCount: 1 });
}

async function framePath(cdp) {
  return evalJs(cdp, `(() => {
    try { return document.querySelector("#entry")?.contentDocument?.location?.pathname || ""; }
    catch { return ""; }
  })()`);
}

async function frameValues(cdp) {
  return evalJs(cdp, `(() => {
    const doc = document.querySelector("#entry")?.contentDocument;
    return {
      username: doc?.querySelector("#name")?.value || "",
      password: doc?.querySelector("#password")?.value || "",
    };
  })()`);
}

async function enterLegacyCredentials(cdp, passwordValue) {
  await clickFrameElement(cdp, "#name_text");
  await cdp.send("Input.insertText", { text: USERNAME });
  await clickFrameElement(cdp, "#password_text");
  await cdp.send("Input.insertText", { text: passwordValue });
  await waitFor(async () => {
    const value = await frameValues(cdp);
    return value.username === USERNAME && value.password === passwordValue;
  }, 5_000, "legacy fields filled");
}

async function hasSavePrompt(cdp) {
  const doc = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const host = findNode(doc.root, (node) => node.nodeName === "LOOPSOAR-VAULT-UI");
  return Boolean(findNode(host, (node) => nodeText(node).includes("保存密码")));
}

const devLog = [];
const app = spawn(process.execPath, ["scripts/dev-gui.mjs"], {
  cwd: ROOT,
  env: {
    ...process.env,
    LOOPSOAR_DATA_DIR: dataDir,
    LOOPSOAR_ELECTRON_ARGS: `--remote-debugging-port=${cdpPort}\n--remote-allow-origins=*`,
    LOOPSOAR_E2E_SHOT: path.join(OUT, "credential-legacy-main.png"),
    LOOPSOAR_E2E_NAV_URL: `${origin}/outer`,
    LOOPSOAR_E2E_NAV_WAIT_MS: "4500",
    LOOPSOAR_E2E_HOLD_MS: "15000",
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
    return list.find((item) => String(item.url).startsWith("loopsoar://"));
  }, 45_000, "main window target");
  const mainCdp = await connectCdp(mainTarget.webSocketDebuggerUrl);
  try {
    await evalJs(mainCdp, `localStorage.setItem("loopsoar_onboarding_done", "1"); location.reload(); true`);
  } finally {
    mainCdp.close();
  }

  const target = await waitFor(async () => {
    const list = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((r) => r.json());
    return list.find((item) => String(item.url).startsWith(`${origin}/outer`));
  }, 60_000, "WebContentsView outer target");
  cdp = await connectCdp(target.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("DOM.enable");
  await waitFor(async () => (await framePath(cdp)) === "/login", 10_000, "iframe login page");

  // 第一次故意用错密码：登录失败且旧式登录页重绘时，绝不能误弹保存密码。
  await enterLegacyCredentials(cdp, "wrong-password");
  await clickFrameElement(cdp, "#loginButton");
  await waitFor(async () => (await framePath(cdp)) === "/login_judge", 10_000, "iframe failed login reload");
  await sleep(1800);
  if (await hasSavePrompt(cdp)) throw new Error("failed login must not show save prompt");

  await enterLegacyCredentials(cdp, PASSWORD);
  await clickFrameElement(cdp, "#loginButton");
  await waitFor(async () => (await framePath(cdp)) === "/home", 10_000, "iframe login success");
  await waitFor(() => hasSavePrompt(cdp), 8_000, "save password prompt");
  await shadowButton(cdp, "保存");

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
  if (!raw.includes(USERNAME)) throw new Error("saved username missing");

  await cdp.send("Page.navigate", { url: `${origin}/outer` });
  await waitFor(async () => (await framePath(cdp)) === "/login", 10_000, "iframe login reload");
  await clickFrameElement(cdp, "#password_text");
  await waitFor(async () => {
    const doc = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
    const host = findNode(doc.root, (node) => node.nodeName === "LOOPSOAR-VAULT-UI");
    return Boolean(findNode(host, (node) => nodeText(node).includes("是否填入已保存的账号密码")));
  }, 8_000, "autofill prompt");
  await shadowButton(cdp, "填入");
  await waitFor(async () => {
    const value = await frameValues(cdp);
    return value.username === USERNAME && value.password === PASSWORD;
  }, 6_000, "autofilled legacy fields");

  console.log("CREDENTIAL_LEGACY_E2E_OK", JSON.stringify({ origin, credentialFile }));
  const exitCode = await new Promise((resolve) => {
    if (app.exitCode !== null) resolve(app.exitCode);
    else app.once("exit", (code) => resolve(code ?? 1));
  });
  if (exitCode !== 0) throw new Error(`dev app exited ${exitCode}`);
} catch (error) {
  console.error("CREDENTIAL_LEGACY_E2E_FAIL", error);
  console.error(devLog.join("").slice(-12000));
  process.exitCode = 1;
  try { app.kill("SIGTERM"); } catch { /* already gone */ }
} finally {
  try { cdp?.close(); } catch { /* ignore */ }
  server.close();
  await sleep(500);
  try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* ignore */ }
}
