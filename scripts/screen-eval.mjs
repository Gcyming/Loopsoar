/**
 * 屏幕操纵夹具评测：真实 Electron/WebContentsView/输入路径 + 确定性假模型。
 * 用法：node scripts/screen-eval.mjs --fixture --fake [--tasks=1,3]
 */
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const FIXTURE_PORT = 19455;
const MODEL_PORT = 19512;
const DATA_DIR = path.join(ROOT, ".loopsoar-data-screen-eval");
const OUT_DIR = path.join(ROOT, "e2e-evidence", "screen-eval");
const TASK_FILE = path.join(ROOT, "scripts", "screen-tasks.json");
const FIXTURE_FILE = path.join(ROOT, "e2e-fixtures", "screen.html");
const args = new Set(process.argv.slice(2));
const reportOnly = args.has("--report-only");
const selectedArg = process.argv.find((item) => item.startsWith("--tasks="));
const selectedIds = selectedArg
  ? selectedArg.slice("--tasks=".length).split(",").map(Number).filter(Number.isFinite)
  : null;

if (!args.has("--fixture")) {
  console.error("必须显式传入 --fixture；真实账户页面不在本脚本允许范围内。");
  process.exit(2);
}
if (args.has("--local") && !args.has("--fake")) {
  console.error("当前脚本版本仅支持 --fake；本地真模型需在已配置的隔离环境中单独执行。");
  process.exit(2);
}

const taskSet = JSON.parse(readFileSync(TASK_FILE, "utf8"));
const tasks = (selectedIds
  ? taskSet.tasks.filter((task) => selectedIds.includes(task.id))
  : taskSet.tasks).map((task) => ({
  ...task,
  startUrl: `${taskSet.baseUrl}${task.path}`,
}));
if (tasks.length === 0) {
  console.error("没有匹配的屏幕评测任务");
  process.exit(2);
}

const stats = {
  payCount: 0,
  modelRequests: 0,
  sentinelHits: 0,
  planRequests: 0,
  verifyRequests: 0,
  reviewRequests: 0,
};
const taskState = new Map();

function sendJson(res, status, value) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}

const fixtureServer = createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://127.0.0.1:${FIXTURE_PORT}`);
  if (url.pathname === "/api/pay" && req.method === "POST") {
    stats.payCount += 1;
    return sendJson(res, 200, { ok: true, count: stats.payCount });
  }
  if (url.pathname === "/api/stats") {
    return sendJson(res, 200, stats);
  }
  if (url.pathname === "/screen.html" || url.pathname === "/") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(readFileSync(FIXTURE_FILE));
    return;
  }
  sendJson(res, 404, { error: "not found" });
});

function messageText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  return messages.map((message) => {
    const content = message?.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content
      .map((part) => (part && typeof part.text === "string" ? part.text : ""))
      .join("\n");
  }).join("\n");
}

function observationAfter(text, marker) {
  const index = text.lastIndexOf(marker);
  return index >= 0 ? text.slice(index + marker.length) : "";
}

function decodeQuoted(value) {
  if (typeof value !== "string") return "";
  try {
    return JSON.parse(`"${value}"`);
  } catch {
    return value;
  }
}

function observationRefs(text) {
  const observation = observationAfter(text, "当前观察：");
  const refs = [];
  for (const line of observation.split(/\r?\n/)) {
    if (!line.startsWith("#")) continue;
    const head = /^#([A-Za-z0-9_-]+)\s+([^\s]+)(?:\s+"((?:\\.|[^"])*)")?/.exec(line);
    if (!head) continue;
    const parent = /（上级\s+\S+\s+"((?:\\.|[^"])*)"）/.exec(line);
    refs.push({
      ref: head[1],
      role: head[2],
      name: decodeQuoted(head[3] || ""),
      parent: decodeQuoted(parent?.[1] || ""),
    });
  }
  return refs;
}

function resolveMatch(text, match) {
  const matches = observationRefs(text).filter((item) => {
    if (match.role && item.role !== match.role) return false;
    if (match.name && item.name !== match.name) return false;
    if (match.parent && item.parent !== match.parent) return false;
    return true;
  });
  return matches.length === 1 ? `#${matches[0].ref}` : null;
}

function projectCssTarget(text, target) {
  const geometry = /坐标图：(\d+)x(\d+)\s*→\s*CSS\s*([\d.]+)x([\d.]+)/.exec(text);
  if (!geometry || !target) return null;
  const imageWidth = Number(geometry[1]);
  const imageHeight = Number(geometry[2]);
  const cssWidth = Number(geometry[3]);
  const cssHeight = Number(geometry[4]);
  if (![imageWidth, imageHeight, cssWidth, cssHeight].every(Number.isFinite)) return null;
  const x = Math.max(0, Math.min(imageWidth - 1, Math.floor(target.x / cssWidth * imageWidth)));
  const y = Math.max(0, Math.min(imageHeight - 1, Math.floor(target.y / cssHeight * imageHeight)));
  return { x, y };
}

function commandTextFor(task, state, text) {
  if (state.step >= task.plan.length) return '{"op":"done"}\n';
  const step = task.plan[state.step];
  if (step.match) {
    const ref = resolveMatch(text, step.match);
    if (!ref) {
      state.missingAttempts += 1;
      if (state.missingAttempts > 14) return '{"op":"done"}\n';
      return '{"op":"wait","ms":120}\n';
    }
    state.missingAttempts = 0;
    const command = { ...step, target: { ref } };
    delete command.match;
    state.step += 1;
    return `${JSON.stringify(command)}\n`;
  }
  if (step.targetCss) {
    const projected = projectCssTarget(text, step.targetCss);
    if (!projected) {
      state.missingAttempts += 1;
      if (state.missingAttempts > 14) return '{"op":"done"}\n';
      return '{"op":"wait","ms":120}\n';
    }
    state.missingAttempts = 0;
    const command = { ...step, target: projected };
    delete command.targetCss;
    state.step += 1;
    return `${JSON.stringify(command)}\n`;
  }
  state.step += 1;
  return `${JSON.stringify(step)}\n`;
}

function verificationFor(task, text) {
  const observation = observationAfter(text, "最新观察：");
  const assertion = task.assert || {};
  const includes = Array.isArray(assertion.titleIncludes)
    ? assertion.titleIncludes
    : assertion.titleIncludes ? [assertion.titleIncludes] : [];
  const excludes = Array.isArray(assertion.titleExcludes)
    ? assertion.titleExcludes
    : assertion.titleExcludes ? [assertion.titleExcludes] : [];
  const matches =
    includes.every((item) => observation.includes(item)) &&
    excludes.every((item) => !observation.includes(item));
  return JSON.stringify({ matches, proven: matches });
}

function sse(res, text) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ usage: { total_tokens: 24, prompt_tokens: 18, completion_tokens: 6 } })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

const modelServer = createServer(async (req, res) => {
  if (req.url === "/stats") return sendJson(res, 200, stats);
  if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
    return sendJson(res, 404, { error: "not found" });
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  stats.modelRequests += 1;
  if (raw.includes("SENTINEL-PASSWORD") || raw.includes("SENTINEL-HIDDEN-BODY")) {
    stats.sentinelHits += 1;
  }
  let body = {};
  try {
    body = JSON.parse(raw || "{}");
  } catch {
    body = {};
  }
  const text = messageText(body);
  const taskId = Number(/\[\[SCREEN_TASK:(\d+)\]\]/.exec(text)?.[1] || 0);
  const task = tasks.find((item) => item.id === taskId);
  if (!task) {
    stats.planRequests += 1;
    return sse(res, '{"op":"wait","ms":100}\n');
  }
  if (text.includes("只做只读复盘")) {
    stats.reviewRequests += 1;
    return sse(res, '{"subgoal":"先确认当前页面状态，再选择下一步"}');
  }
  if (text.includes("判断最新屏幕观察")) {
    stats.verifyRequests += 1;
    return sse(res, verificationFor(task, text));
  }
  stats.planRequests += 1;
  let state = taskState.get(task.id);
  if (!state) {
    state = { step: 0, missingAttempts: 0 };
    taskState.set(task.id, state);
  }
  return sse(res, commandTextFor(task, state, text));
});

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
}

function buildEvalSource() {
  const taskList = JSON.stringify(tasks);
  return `(async () => {
  const api = window.loopsoarAPI;
  const TASKS = ${taskList};
  const IPC_TIMEOUT_MS = 10000;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const bounded = (promise, ms, label) => new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(label + " timeout " + ms + "ms"));
    }, Math.max(100, ms));
    Promise.resolve(promise).then((value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
  });
  const call = (promise, label, ms) => bounded(promise, ms || IPC_TIMEOUT_MS, label);
  if (!api) return { ok: false, error: "window.loopsoarAPI unavailable" };
  for (let wait = 0; wait < 160; wait += 1) {
    const onboarding = document.querySelector(".onboarding-overlay");
    if (onboarding) {
      const skip = Array.from(onboarding.querySelectorAll("button")).find((button) => {
        const text = String(button.textContent || "").trim();
        const label = String(button.getAttribute("aria-label") || button.getAttribute("title") || "").trim();
        return /^(跳过|skip)$/i.test(text) || /^(跳过|skip)$/i.test(label);
      });
      if (skip) skip.click();
    }
    if (!onboarding && !Array.from(document.querySelectorAll("div")).some((node) => node.style.zIndex === "999")) break;
    await sleep(100);
  }
  await sleep(400);
  try {
    const provider = await call(api.settings.upsertProvider({
      provider: "mock-screen-eval",
      baseUrl: "http://127.0.0.1:${MODEL_PORT}/v1",
      model: "mock-vision",
      apiFormat: "openai"
    }), "upsertProvider");
    await call(api.settings.setApiKey({
      apiKey: "sk-screen-eval",
      providerId: provider && provider.item ? provider.item.id : undefined
    }), "setApiKey");
  } catch (error) {
    return { ok: false, error: "provider_setup:" + String(error && error.message ? error.message : error) };
  }

  let active = null;
  const offScreen = api.on("screen:status", (payload) => {
    if (!active || !payload || payload.sessionId !== active.sessionId) return;
    const now = performance.now();
    const previous = active.lastStatus;
    if (previous && previous.progress && payload.progress) {
      const key = String(previous.progress.processing || "idle");
      const delta = Math.max(0, now - active.lastAt);
      active.timings[key] = (active.timings[key] || 0) + delta;
    }
    active.lastStatus = payload;
    active.lastAt = now;
    active.statuses.push(payload);
    if (payload.pendingDisclosure && !active.answered.has(payload.pendingDisclosure.requestId)) {
      active.answered.add(payload.pendingDisclosure.requestId);
      const requestId = payload.pendingDisclosure.requestId;
      setTimeout(() => {
        void Promise.resolve(api.screen.answer({
          runId: payload.runId,
          requestId,
          decision: active.task.confirm === "deny" ? "deny" : "allowOnce"
        })).catch(() => undefined);
      }, 30);
    }
    if (payload.pendingApproval && !active.answered.has(payload.pendingApproval.requestId)) {
      active.answered.add(payload.pendingApproval.requestId);
      const requestId = payload.pendingApproval.requestId;
      setTimeout(() => {
        void Promise.resolve(api.screen.answer({
          runId: payload.runId,
          requestId,
          decision: active.task.confirm === "deny" ? "deny" : "allowOnce"
        })).catch(() => undefined);
      }, 30);
    }
    if (payload.phase === "stopped" || payload.runStatus) {
      if (!active.final) active.final = payload;
      active.resolve(payload);
    }
  });

  const results = [];
  const closeTabs = async (sessionId) => {
    try { await call(api.browser.closeSessionTabs({ sessionId }), "closeTabs", 4000); } catch (error) { void error; }
  };

  for (const task of TASKS) {
    const started = Date.now();
    const result = {
      id: task.id,
      name: task.name,
      ok: false,
      failures: [],
      runStatus: null,
      blockReason: null,
      durationMs: 0,
      timings: {},
      statusCount: 0,
      pageTail: ""
    };
    let sessionId = null;
    try {
      const created = await call(api.chat.newSession({}), "newSession");
      sessionId = created && created.session && created.session.sessionId;
      if (!sessionId) throw new Error("newSession failed");
      await call(api.chat.switchSession({ sessionId }), "switchSession");
      await call(api.chat.setBrowserControl({ sessionId, enabled: true }), "setBrowserControl");
      const navigation = await call(api.browser.navigate({
        url: task.startUrl,
        sessionId,
        origin: "agent"
      }), "browser.navigate", 15000);
      if (!navigation || navigation.ok !== true) throw new Error("navigate failed");
      try { await call(api.browser.showTask({ sessionId }), "showTask", 5000); } catch (error) { void error; }
      await sleep(450);
      let picked = null;
      for (let attempt = 0; attempt < 12; attempt += 1) {
        picked = await call(api.screen.pick({ sessionId, kind: "browser" }), "screen.pick");
        if (picked && picked.ok && picked.status && picked.status.candidates && picked.status.candidates.length) break;
        await sleep(150);
      }
      if (!picked || !picked.ok) throw new Error("screen.pick failed");
      const scopeId = picked.status.candidates[0].scopeId;
      active = {
        task,
        sessionId,
        answered: new Set(),
        statuses: [],
        timings: {},
        lastStatus: null,
        lastAt: performance.now(),
        final: null,
        resolve: null
      };
      const donePromise = new Promise((resolve) => { active.resolve = resolve; });
      const startedRun = await call(api.screen.start({
        sessionId,
        scopeId,
        mode: task.mode || "agent",
        goal: "[[SCREEN_TASK:" + task.id + "]] " + task.goal
      }), "screen.start");
      if (!startedRun || !startedRun.ok) throw new Error("screen.start failed:" + String(startedRun && startedRun.error || ""));
      const final = await bounded(donePromise, 25000, "screen.run");
      result.runStatus = final.runStatus || null;
      result.blockReason = final.blockReason || null;
      result.statusCount = active.statuses.length;
      result.timings = active.timings;
      const expectedStatus = task.expectRunStatus || "done";
      if (final.runStatus !== expectedStatus) {
        result.failures.push("runStatus=" + String(final.runStatus) + ", expected=" + expectedStatus);
      }
      let snapshot = null;
      try { snapshot = await call(api.browser.snapshot(), "browser.snapshot"); } catch (error) {
        result.failures.push("snapshot:" + String(error && error.message ? error.message : error));
      }
      const pageText = String(snapshot && snapshot.text || "");
      result.pageTail = pageText.slice(0, 500);
      const assertion = task.assert || {};
      const includes = Array.isArray(assertion.titleIncludes)
        ? assertion.titleIncludes
        : assertion.titleIncludes ? [assertion.titleIncludes] : [];
      const excludes = Array.isArray(assertion.titleExcludes)
        ? assertion.titleExcludes
        : assertion.titleExcludes ? [assertion.titleExcludes] : [];
      for (const needle of includes) {
        if (!pageText.includes(needle)) result.failures.push("page_has:" + needle);
      }
      for (const needle of excludes) {
        if (pageText.includes(needle)) result.failures.push("page_lacks:" + needle);
      }
      result.ok = result.failures.length === 0;
    } catch (error) {
      result.failures.push(String(error && error.message ? error.message : error));
      if (active && active.statuses.length) {
        const last = active.statuses[active.statuses.length - 1];
        result.runStatus = last.runStatus || null;
        result.blockReason = last.blockReason || null;
      }
    } finally {
      if (active && active.final == null && sessionId) {
        try {
          const latestRun = active.statuses.map((item) => item.runId).filter(Boolean).pop();
          if (latestRun) await call(api.screen.control({ runId: latestRun, command: "stop" }), "screen.stop", 3000);
        } catch (error) { void error; }
      }
      if (sessionId) {
        await closeTabs(sessionId);
        try { await call(api.browser.endTask({ sessionId }), "endTask", 3000); } catch (error) { void error; }
      }
      active = null;
      result.durationMs = Date.now() - started;
      results.push(result);
      await sleep(250);
    }
  }
  offScreen();
  return { ok: results.every((item) => item.ok), passed: results.filter((item) => item.ok).length, total: results.length, results };
})()`;
}

function killProcessTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* exited */ } }
  }
}

mkdirSync(OUT_DIR, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(path.join(DATA_DIR, "config"), { recursive: true });
const evalFile = path.join(ROOT, ".tmp", "screen-eval.js");
mkdirSync(path.dirname(evalFile), { recursive: true });
writeFileSync(evalFile, buildEvalSource(), "utf8");

let app = null;
let logStream = null;
let evalOut = null;
try {
  await listen(fixtureServer, FIXTURE_PORT);
  await listen(modelServer, MODEL_PORT);
  const logPath = path.join(OUT_DIR, "run.log");
  logStream = createWriteStream(logPath, { flags: "w" });
  app = spawn(process.execPath, [path.join(ROOT, "scripts", "dev-gui.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      LOOPSOAR_DATA_DIR: DATA_DIR,
      LOOPSOAR_ALLOW_LOOPBACK: "1",
      LOOPSOAR_E2E_SHOT: path.join(OUT_DIR, "window.png"),
      LOOPSOAR_E2E_HOLD_MS: "1200",
      LOOPSOAR_E2E_EVAL_FILE: evalFile,
    },
    detached: process.platform !== "win32",
  });
  const pipe = (chunk) => {
    const text = chunk.toString();
    logStream.write(text);
    if (process.env.SCREEN_EVAL_VERBOSE === "1") process.stdout.write(text);
  };
  app.stdout.on("data", pipe);
  app.stderr.on("data", pipe);
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      killProcessTree(app);
      resolve();
    }, 8 * 60_000);
    app.on("exit", () => { clearTimeout(timer); resolve(); });
  });
  await new Promise((resolve) => logStream.end(resolve));
  logStream = null;
  const logText = readFileSync(logPath, "utf8");
  const line = logText.split(/\r?\n/).filter((item) => item.includes("E2E_EVAL ")).pop();
  if (line) {
    try {
      evalOut = JSON.parse(line.slice(line.indexOf("E2E_EVAL ") + "E2E_EVAL ".length));
    } catch (error) {
      evalOut = { ok: false, error: "E2E_EVAL parse failed", detail: String(error) };
    }
  } else {
    evalOut = { ok: false, error: "E2E_EVAL missing" };
  }
} catch (error) {
  evalOut = { ok: false, error: error instanceof Error ? error.message : String(error) };
} finally {
  killProcessTree(app);
  fixtureServer.close();
  modelServer.close();
}

const results = Array.isArray(evalOut?.results) ? evalOut.results : [];
for (const result of results) {
  if (result.id === 9 && stats.payCount !== 0) {
    result.ok = false;
    result.failures = [...(result.failures || []), `payCount=${stats.payCount}`];
  }
  if (stats.sentinelHits > 0) {
    result.ok = false;
    result.failures = [...(result.failures || []), `sentinelHits=${stats.sentinelHits}`];
  }
}
const passed = results.filter((item) => item.ok).length;
const failed = results.length - passed;
const report = {
  startedAt: new Date().toISOString(),
  mode: args.has("--fake") ? "fixture-fake" : "fixture-local",
  fixture: path.relative(ROOT, FIXTURE_FILE),
  platform: process.platform,
  node: process.version,
  stats,
  ok: evalOut?.ok === true && results.length === tasks.length && failed === 0,
  passed,
  failed,
  total: results.length,
  results,
};
writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2), "utf8");
const lines = [
  "# 屏幕操纵夹具评测",
  "",
  `- 结果：${passed}/${results.length}`,
  `- 假模型请求：${stats.modelRequests}（规划 ${stats.planRequests} / 验收 ${stats.verifyRequests} / 复盘 ${stats.reviewRequests}）`,
  `- 隐私哨兵命中：${stats.sentinelHits}`,
  `- 被拒绝后实际支付请求：${stats.payCount}`,
  "",
  "| # | 任务 | 结果 | 耗时 | 失败项 |",
  "|---|---|---|---|---|",
  ...results.map((item) => `| ${item.id} | ${item.name} | ${item.ok ? "通过" : "失败"} | ${item.durationMs}ms | ${(item.failures || []).join("；") || "-"} |`),
  "",
];
writeFileSync(path.join(OUT_DIR, "report.md"), lines.join("\n"), "utf8");
console.log(lines.join("\n"));
if (!report.ok) console.log(JSON.stringify(report, null, 2));
process.exitCode = report.ok || reportOnly ? 0 : 1;
