/**
 * 真实打包态更新联调：本地慢速 generic feed + 打包后的 Loopsoar.exe。
 *
 * 验证内容：
 *   · 检查更新 → 发现 0.0.5-beta.1 → 下载完成（完整下载模式）；
 *   · 下载到指定百分比时取消 → available + cancelled，且绝不进入 downloaded；
 *   · 设置 → 关于更新面板与底部状态栏 chip 的实际布局/内容。
 *
 * 前置：先执行 pnpm package:win（或已有同版本 win-unpacked）。
 * 用法：
 *   node scripts/e2e-update-local.mjs --out .tmp/update-e2e/full
 *   node scripts/e2e-update-local.mjs --out .tmp/update-e2e/cancel --cancel-at 20
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const exe = path.resolve(arg(
  "--exe",
  path.join(os.tmpdir(), `loopsoar-build-${pkg.version}`, "win-unpacked", "Loopsoar.exe"),
));
const outDir = path.resolve(arg("--out", path.join(ROOT, ".tmp", "update-e2e")));
const cdpPort = Number(arg("--port", "9444"));
const feedPort = Number(arg("--feed-port", "9474"));
const cancelAtRaw = arg("--cancel-at", "");
const cancelAt = cancelAtRaw === "" ? null : Math.max(0, Math.min(100, Number(cancelAtRaw)));
const openFromStatus = process.argv.includes("--open-from-status");
const windowSizeRaw = arg("--window-size", "");
const windowSize = windowSizeRaw
  ? (() => {
      const match = /^(\d+)x(\d+)$/.exec(windowSizeRaw);
      if (!match) throw new Error("--window-size 格式应为 宽x高，例如 900x640");
      return { width: Number(match[1]), height: Number(match[2]) };
    })()
  : null;
const version = "0.0.5-beta.1";
const payloadSize = 8 * 1024 * 1024;
const serverChunkSize = 64 * 1024;
const serverDelayMs = 25;

if (process.platform !== "win32") throw new Error("该脚本只用于 Windows 打包态验证");
if (!existsSync(exe)) throw new Error(`未找到打包后的可执行文件：${exe}`);
if (cancelAt !== null && !Number.isFinite(cancelAt)) throw new Error("--cancel-at 必须是 0-100 的数字");

mkdirSync(outDir, { recursive: true });
const payload = Buffer.alloc(payloadSize, 0x4c);
const sha512 = createHash("sha512").update(payload).digest("base64");
const fileName = `Loopsoar-Setup-${version}.exe`;
const feedYaml = [
  `version: ${version}`,
  "files:",
  `  - url: ${fileName}`,
  `    sha512: '${sha512}'`,
  `    size: ${payloadSize}`,
  `path: ${fileName}`,
  `sha512: '${sha512}'`,
  "releaseDate: '2026-12-27T00:00:00.000Z'",
  `releaseName: 'Loopsoar ${version} update e2e'`,
  "releaseNotes: |-",
  "  - 本地慢速 feed 验证",
  "  - 验证下载进度、取消与设置面板布局",
  "",
].join("\n");

const feedServer = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${feedPort}`);
  if (url.pathname === "/latest.yml") {
    res.writeHead(200, {
      "Content-Type": "text/yaml; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(feedYaml),
    });
    if (req.method !== "HEAD") res.end(feedYaml);
    else res.end();
    return;
  }
  if (url.pathname !== `/${fileName}`) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
    return;
  }

  let start = 0;
  let end = payload.length - 1;
  let status = 200;
  const range = req.headers.range;
  if (typeof range === "string") {
    const match = /^bytes=(\d+)-(\d*)$/.exec(range.trim());
    if (!match) {
      res.writeHead(416, { "Content-Range": `bytes */${payload.length}` });
      res.end();
      return;
    }
    start = Number(match[1]);
    end = match[2] ? Math.min(payload.length - 1, Number(match[2])) : payload.length - 1;
    if (!Number.isFinite(start) || start > end || start >= payload.length) {
      res.writeHead(416, { "Content-Range": `bytes */${payload.length}` });
      res.end();
      return;
    }
    status = 206;
  }

  res.writeHead(status, {
    "Content-Type": "application/octet-stream",
    "Content-Length": end - start + 1,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    ...(status === 206 ? { "Content-Range": `bytes ${start}-${end}/${payload.length}` } : {}),
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }

  let offset = start;
  let timer = null;
  let closed = false;
  res.on("close", () => {
    closed = true;
    if (timer) clearTimeout(timer);
  });
  const pump = () => {
    if (closed || res.destroyed) return;
    if (offset > end) {
      res.end();
      return;
    }
    const next = Math.min(offset + serverChunkSize, end + 1);
    const canContinue = res.write(payload.subarray(offset, next));
    offset = next;
    if (offset > end) {
      res.end();
      return;
    }
    if (canContinue) {
      timer = setTimeout(pump, serverDelayMs);
    } else {
      res.once("drain", () => {
        timer = setTimeout(pump, serverDelayMs);
      });
    }
  };
  pump();
});

await new Promise((resolve, reject) => {
  feedServer.once("error", reject);
  feedServer.listen(feedPort, "127.0.0.1", resolve);
});

class CdpClient {
  constructor(socket) {
    this.socket = socket;
    this.seq = 0;
    this.pending = new Map();
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      const slot = this.pending.get(message.id);
      if (!slot) return;
      this.pending.delete(message.id);
      if (message.error) slot.reject(new Error(message.error.message));
      else slot.resolve(message.result);
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const response = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (response.exceptionDetails) {
      throw new Error(response.exceptionDetails.exception?.description ?? "CDP evaluate failed");
    }
    return response.result?.value;
  }

  close() {
    this.socket.close();
  }
}

async function settleUi(client) {
  for (let i = 0; i < 80; i += 1) {
    const state = await client.evaluate(`(() => {
      const onboarding = document.querySelector('.onboarding-overlay');
      if (onboarding) {
        const skip = onboarding.querySelector('.onboarding-btn');
        if (skip) skip.click();
        return { clean: false, onboarding: true };
      }
      const splash = Array.from(document.querySelectorAll('div')).find(
        (el) => el.style.position === 'fixed' && el.style.zIndex === '999'
      );
      return { clean: !splash, onboarding: false, splash: Boolean(splash) };
    })()`);
    if (state?.clean) return;
    await sleep(250);
  }
  throw new Error("等待启动页/首启向导退场超时");
}

async function connectCdp(timeoutMs = 60_000) {
  const started = Date.now();
  let page = null;
  while (Date.now() - started < timeoutMs) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
      page = list.find((target) => target.type === "page" && String(target.url).startsWith("loopsoar://"));
      if (page?.webSocketDebuggerUrl) break;
    } catch {
      // 应用还未监听 CDP。
    }
    await sleep(250);
  }
  if (!page?.webSocketDebuggerUrl) throw new Error("等待 Loopsoar CDP 页面超时");

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const client = new CdpClient(socket);
  const readyStarted = Date.now();
  let apiReady = false;
  while (Date.now() - readyStarted < 45_000) {
    try {
      const ready = await client.evaluate(`Boolean(window.loopsoarAPI?.update?.status)`);
      if (ready) {
        apiReady = true;
        break;
      }
    } catch {
      // 页面还在加载。
    }
    await sleep(250);
  }
  if (!apiReady) {
    client.close();
    throw new Error("等待 Loopsoar preload API 就绪超时");
  }
  await settleUi(client);
  if (!openFromStatus) {
    let panelReady = false;
    for (let i = 0; i < 60 && !panelReady; i += 1) {
      panelReady = await client.evaluate(`Boolean(document.querySelector('[data-testid="update-panel"]'))`);
      if (!panelReady) await sleep(250);
    }
    if (!panelReady) {
      client.close();
      throw new Error("等待设置·关于更新面板就绪超时");
    }
  }
  return client;
}

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}

function waitForExit(child, timeoutMs = 5_000) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), "loopsoar-update-e2e-"));
const dataDir = path.join(tempRoot, "data");
const localAppData = path.join(tempRoot, "LocalAppData");
mkdirSync(localAppData, { recursive: true });
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
Object.assign(env, {
  LOOPSOAR_DATA_DIR: dataDir,
  // electron-updater 的活动缓存固定在 %LOCALAPPDATA%\\loopsoar-updater；每个用例隔离，
  // 避免上一次完整下载的缓存让取消用例瞬间“完成”。
  LOCALAPPDATA: localAppData,
  LOOPSOAR_UPDATE_URL: `http://127.0.0.1:${feedPort}`,
});
if (!openFromStatus) env.LOOPSOAR_E2E_OPEN = "settings&section=about";
else delete env.LOOPSOAR_E2E_OPEN;

let appProcess = null;
let cdp = null;
try {
  appProcess = spawn(exe, [`--remote-debugging-port=${cdpPort}`], {
    cwd: path.dirname(exe),
    env,
    stdio: "ignore",
    windowsHide: true,
  });
  cdp = await connectCdp();

  const scriptArgs = [path.join(ROOT, "scripts", "e2e-update.mjs"), "--port", String(cdpPort)];
  if (cancelAt !== null) scriptArgs.push("--cancel-at", String(cancelAt));
  const scriptResult = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, scriptArgs, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
  if (scriptResult.code !== 0) {
    throw new Error(`e2e-update 失败（${scriptResult.code}）：\n${scriptResult.stderr}\n${scriptResult.stdout}`);
  }
  const report = JSON.parse(scriptResult.stdout);
  await settleUi(cdp);
  let mainScreenshot = null;
  if (openFromStatus) {
    const mainCapture = await cdp.send("Page.captureScreenshot", { format: "png" });
    mainScreenshot = path.join(outDir, "main-update-chip.png");
    writeFileSync(mainScreenshot, Buffer.from(mainCapture.data, "base64"));
    const clicked = await cdp.evaluate(
      `(() => { const el = document.querySelector('[data-testid="status-update"]'); if (!el) return false; el.click(); return true; })()`,
    );
    if (!clicked) throw new Error("主界面状态栏没有可点击的更新入口");
    let panelReady = false;
    for (let i = 0; i < 40 && !panelReady; i += 1) {
      panelReady = await cdp.evaluate(`Boolean(document.querySelector('[data-testid="update-panel"]'))`);
      if (!panelReady) await sleep(250);
    }
    if (!panelReady) throw new Error("点击状态栏更新入口后未打开设置·关于");
  }

  if (windowSize) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: windowSize.width,
      height: windowSize.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(600);
  }
  await cdp.evaluate(
    `document.querySelector('[data-testid="update-panel"]')?.scrollIntoView({ block: 'center', inline: 'nearest' })`,
  );
  await sleep(120);

  const ui = await cdp.evaluate(`(() => {
    const panel = document.querySelector('[data-testid="update-panel"]');
    const footer = document.querySelector('footer');
    const chip = document.querySelector('[data-testid="status-update"]');
    const rect = panel?.getBoundingClientRect();
    const chipRect = chip?.getBoundingClientRect();
    const outside = panel && rect
      ? Array.from(panel.querySelectorAll('*')).filter((el) => {
          if (el.getClientRects().length === 0) return false;
          const r = el.getBoundingClientRect();
          return r.left < rect.left - 1 || r.right > rect.right + 1 || r.top < rect.top - 1 || r.bottom > rect.bottom + 1;
        }).slice(0, 10).map((el) => el.tagName + '.' + (el.className || ''))
      : [];
    return {
      viewport: { width: innerWidth, height: innerHeight },
      panel: rect ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height } : null,
      panelScroll: panel ? { clientWidth: panel.clientWidth, scrollWidth: panel.scrollWidth, clientHeight: panel.clientHeight, scrollHeight: panel.scrollHeight } : null,
      outside,
      statusChip: chip && chipRect ? {
        text: chip.textContent,
        width: chipRect.width,
        height: chipRect.height,
        visible: getComputedStyle(chip).display !== 'none',
      } : null,
      footer: footer ? { clientWidth: footer.clientWidth, scrollWidth: footer.scrollWidth } : null,
      statusText: panel?.querySelector('[role="status"]')?.textContent ?? null,
      progress: panel?.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') ?? null,
    };
  })()`);

  if (!ui.panel || !ui.viewport) throw new Error("更新面板未渲染");
  if (ui.panel.left < -1 || ui.panel.right > ui.viewport.width + 1 || ui.panel.top < -1 || ui.panel.bottom > ui.viewport.height + 1) {
    throw new Error(`更新面板越界：${JSON.stringify(ui.panel)} / ${JSON.stringify(ui.viewport)}`);
  }
  if (ui.panelScroll.scrollWidth > ui.panelScroll.clientWidth + 2) {
    throw new Error(`更新面板横向溢出：${JSON.stringify(ui.panelScroll)}`);
  }
  if (ui.outside.length > 0) throw new Error(`更新面板子元素越界：${ui.outside.join(", ")}`);
  if (!ui.statusChip?.visible || ui.statusChip.width < 1) throw new Error("状态栏更新入口不可见");
  if (ui.footer && ui.footer.scrollWidth > ui.footer.clientWidth + 2) {
    throw new Error(`状态栏横向溢出：${JSON.stringify(ui.footer)}`);
  }

  const screenshot = await cdp.send("Page.captureScreenshot", { format: "png" });
  const screenshotPath = path.join(outDir, cancelAt === null ? "downloaded.png" : "cancelled.png");
  writeFileSync(screenshotPath, Buffer.from(screenshot.data, "base64"));
  const summary = {
    report,
    ui,
    screenshot: screenshotPath,
    mainScreenshot,
    exe,
    version,
    cancelAt,
    openFromStatus,
  };
  writeFileSync(path.join(outDir, "report.json"), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(summary, null, 2));
} finally {
  cdp?.close();
  killTree(appProcess);
  await waitForExit(appProcess);
  await new Promise((resolve) => feedServer.close(resolve));
  await sleep(300);
  if (tempRoot.startsWith(os.tmpdir())) {
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
}
