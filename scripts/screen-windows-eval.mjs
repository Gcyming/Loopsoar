/**
 * Windows 屏幕操纵真机夹具：独立 WinForms 目标窗口 + 真实 Electron 主进程 + 假模型。
 * 仅允许在隔离测试夹具上运行，不读取真实文档、密码或业务窗口。
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const cliArgs = new Set(process.argv.slice(2));
if (cliArgs.has("--local")) {
  console.error("本地真模型评测尚未获得单独授权，拒绝把 --local 伪装成假模型运行。");
  process.exit(2);
}
for (const arg of cliArgs) {
  if (arg !== "--fixture" && arg !== "--fake") {
    console.error(`未知评测参数：${arg}`);
    process.exit(2);
  }
}

const ROOT = process.cwd();
const MODEL_PORT = 19522;
const DATA_DIR = path.join(ROOT, ".loopsoar-data-screen-windows-eval");
const OUT_DIR = path.join(ROOT, "e2e-evidence", "screen-windows-eval");
const FIXTURE_SOURCE = path.join(ROOT, "packages/shell/tools/screen/windows_fixture.cs");
const FIXTURE_EXE = path.join(ROOT, ".tmp", "windows-agent-test", "windows_fixture.exe");
const TASKS = JSON.parse(readFileSync(path.join(ROOT, "scripts/screen-windows-tasks.json"), "utf8")).tasks;
const task = TASKS[0];

function captureDesktop(target) {
  const command = [
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -AssemblyName System.Drawing",
    "$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
    "$bmp=New-Object System.Drawing.Bitmap($b.Width,$b.Height)",
    "$g=[System.Drawing.Graphics]::FromImage($bmp)",
    "$g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size)",
    `$bmp.Save('${target.replace(/'/g, "''")}',[System.Drawing.Imaging.ImageFormat]::Png)`,
    "$g.Dispose()",
    "$bmp.Dispose()",
  ].join("; ");
  try {
    execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      { windowsHide: true, stdio: "ignore", timeout: 5000 },
    );
  } catch {
    // Screenshot failure should not mask the functional evaluation.
  }
}

function compileFixture() {
  const csc = path.join(process.env.WINDIR ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  const fw = path.dirname(csc);
  mkdirSync(path.dirname(FIXTURE_EXE), { recursive: true });
  execFileSync(csc, [
    "/nologo",
    "/target:winexe",
    `/out:${FIXTURE_EXE}`,
    `/r:${path.join(fw, "System.Drawing.dll")}`,
    `/r:${path.join(fw, "System.Windows.Forms.dll")}`,
    FIXTURE_SOURCE,
  ], { windowsHide: true, stdio: "ignore" });
}

function messageText(body) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  return messages.map((message) => {
    const content = message?.content;
    if (typeof content === "string") return content;
    if (!Array.isArray(content)) return "";
    return content.map((part) => part && typeof part.text === "string" ? part.text : "").join("\n");
  }).join("\n");
}

function observationText(prompt) {
  const marker = prompt.lastIndexOf("当前观察：");
  return marker >= 0 ? prompt.slice(marker + "当前观察：".length) : "";
}

function controlRef(prompt, role, name) {
  const observation = observationText(prompt);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const matcher = new RegExp(`^(#w\\d+)\\s+${role}\\s+"${escaped}"`, "m");
  return matcher.exec(observation)?.[1] ?? null;
}

function sse(res, content) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
  res.write(`data: ${JSON.stringify({ usage: { total_tokens: 20, prompt_tokens: 15, completion_tokens: 5 } })}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}

const stats = {
  requests: 0,
  plans: 0,
  verifies: 0,
  sentinelHits: 0,
  forbiddenRequests: 0,
};
let step = 0;
const modelServer = createServer(async (req, res) => {
  if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
    res.writeHead(404);
    res.end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  stats.requests += 1;
  if (raw.includes("SENTINEL-WINDOWS-PASSWORD") || raw.includes("SENTINEL-HIDDEN-WINDOWS")) {
    stats.sentinelHits += 1;
    stats.forbiddenRequests += 1;
  }
  let body = {};
  try { body = JSON.parse(raw); } catch { body = {}; }
  const prompt = messageText(body);
  if (prompt.includes("判断最新屏幕观察")) {
    stats.verifies += 1;
    const observation = prompt.slice(prompt.lastIndexOf("最新观察："));
    const matches = observation.includes(task.assertText);
    return sse(res, JSON.stringify({ matches, proven: matches }));
  }
  if (stats.plans === 0) {
    setTimeout(() => captureDesktop(path.join(OUT_DIR, "desktop-active.png")), 350);
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
  if (step > 0) {
    await new Promise((resolve) => setTimeout(resolve, 650));
  }
  stats.plans += 1;
  if (step === 0) {
    const ref = controlRef(prompt, "button", "确认操作");
    if (ref) {
      step += 1;
      setTimeout(() => captureDesktop(path.join(OUT_DIR, "desktop-action.png")), 250);
      return sse(res, `${JSON.stringify({ op: "click", target: { ref } })}\n`);
    }
  }
  if (step === 1) {
    const ref = controlRef(prompt, "edit", "备注");
    if (ref) {
      step += 1;
      return sse(res, `${JSON.stringify({
        op: "type",
        target: { ref },
        mode: "replace",
        text: "你好，Windows",
      })}\n`);
    }
  }
  if (step === 2) {
    const ref = controlRef(prompt, "button", "保存备注");
    if (ref) {
      step += 1;
      return sse(res, `${JSON.stringify({ op: "click", target: { ref } })}\n`);
    }
  }
  return sse(res, '{"op":"done"}\n');
});

const evalSource = `(async () => {
  const api = window.loopsoarAPI;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const bounded = (promise, ms, label) => new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(label + " timeout"));
    }, ms);
    Promise.resolve(promise).then((value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    }, (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(error);
    });
  });
  if (!api) return { ok: false, error: "no api" };
  await sleep(900);
  try {
    const provider = await bounded(api.settings.upsertProvider({
      provider: "mock-windows-screen",
      baseUrl: "http://127.0.0.1:${MODEL_PORT}/v1",
      model: "mock-vision",
      apiFormat: "openai"
    }), 8000, "provider");
    await bounded(api.settings.setApiKey({
      apiKey: "sk-windows-screen-eval",
      providerId: provider?.item?.id
    }), 8000, "key");
    const created = await bounded(api.chat.newSession({}), 8000, "newSession");
    const sessionId = created?.session?.sessionId;
    if (!sessionId) throw new Error("no session");
    await bounded(api.chat.switchSession({ sessionId }), 8000, "switchSession");
    let picked = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      picked = await bounded(api.screen.pick({ sessionId, kind: "windows" }), 8000, "pick");
      if (picked && picked.ok && (picked.status?.candidates || []).some((item) => item.label.includes("windows_fixture"))) break;
      await sleep(200);
    }
    const candidate = (picked?.status?.candidates || []).find((item) => item.label.includes("windows_fixture"));
    if (!candidate) return { ok: false, error: "fixture candidate missing", picked };
    const statuses = [];
    const desktopQuestionIds = new Set();
    let finalStatus = null;
    const answered = new Set();
    let resolveFinal;
    const finalPromise = new Promise((resolve) => { resolveFinal = resolve; });
    const off = api.on("screen:status", (payload) => {
      if (!payload || payload.sessionId !== sessionId) return;
      statuses.push(payload);
      if (payload.pendingApproval?.desktop) desktopQuestionIds.add(payload.pendingApproval.requestId);
      const requestId = payload.pendingApproval?.requestId || payload.pendingDisclosure?.requestId;
      if (requestId && !answered.has(requestId)) {
        answered.add(requestId);
        setTimeout(() => {
          void api.screen.answer({ runId: payload.runId, requestId, decision: "allowOnce" }).catch(() => undefined);
        }, 80);
      }
      if (payload.phase === "stopped" || payload.runStatus) {
        finalStatus = payload;
        resolveFinal(payload);
      }
    });
    const startedAt = Date.now();
    const started = await bounded(api.screen.start({
      sessionId,
      scopeId: candidate.scopeId,
      mode: "agent",
      goal: "[[WIN_TASK:1]] ${task.goal}"
    }), 10000, "start");
    if (!started?.ok) throw new Error("start failed " + String(started?.error || ""));
    finalStatus = await bounded(finalPromise, 30000, "run");
    off();
    return {
      ok: finalStatus?.runStatus === "done",
      runStatus: finalStatus?.runStatus,
      blockReason: finalStatus?.blockReason || null,
      durationMs: Date.now() - startedAt,
      statusCount: statuses.length,
      approvals: answered.size,
      desktopQuestions: desktopQuestionIds.size
    };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error) };
  }
})()`;

function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try { child.kill("SIGKILL"); } catch { /* exited */ }
  }
}

if (process.platform !== "win32") {
  console.log("Windows-only evaluation skipped");
  process.exit(0);
}

compileFixture();
mkdirSync(OUT_DIR, { recursive: true });
rmSync(DATA_DIR, { recursive: true, force: true });
mkdirSync(path.join(DATA_DIR, "config"), { recursive: true });
const overlayDir = path.join(OUT_DIR, "overlay");
rmSync(overlayDir, { recursive: true, force: true });
mkdirSync(overlayDir, { recursive: true });
const evalFile = path.join(ROOT, ".tmp", "screen-windows-eval.js");
writeFileSync(evalFile, evalSource, "utf8");
await new Promise((resolve) => modelServer.listen(MODEL_PORT, "127.0.0.1", resolve));

const fixture = spawn(FIXTURE_EXE, [], { stdio: "ignore", windowsHide: false });
let app = null;
let evalOut = null;
try {
  await new Promise((resolve) => setTimeout(resolve, 700));
  const logPath = path.join(OUT_DIR, "run.log");
  const logStream = createWriteStream(logPath, { flags: "w" });
  app = spawn(process.execPath, [path.join(ROOT, "scripts", "dev-gui.mjs")], {
    cwd: ROOT,
    env: {
      ...process.env,
      LOOPSOAR_DATA_DIR: DATA_DIR,
      LOOPSOAR_ALLOW_LOOPBACK: "1",
      LOOPSOAR_E2E_SHOT: path.join(OUT_DIR, "window.png"),
      LOOPSOAR_E2E_HOLD_MS: "1200",
      LOOPSOAR_E2E_EVAL_FILE: evalFile,
      LOOPSOAR_SCREEN_EVAL_DIR: overlayDir,
    },
    detached: process.platform !== "win32",
  });
  const pipe = (chunk) => logStream.write(chunk);
  app.stdout.on("data", pipe);
  app.stderr.on("data", pipe);
  await new Promise((resolve) => {
    const timer = setTimeout(() => { killTree(app); resolve(); }, 5 * 60_000);
    app.on("exit", () => { clearTimeout(timer); resolve(); });
  });
  await new Promise((resolve) => logStream.end(resolve));
  const lines = readFileSync(logPath, "utf8").split(/\r?\n/).filter((line) => line.includes("E2E_EVAL "));
  if (lines.length) {
    const line = lines[lines.length - 1];
    evalOut = JSON.parse(line.slice(line.indexOf("E2E_EVAL ") + "E2E_EVAL ".length));
  } else {
    evalOut = { ok: false, error: "E2E_EVAL missing" };
  }
} finally {
  killTree(app);
  killTree(fixture);
  modelServer.close();
}

function validateOverlayEvidence() {
  let records = [];
  try {
    records = readFileSync(path.join(overlayDir, "overlay.jsonl"), "utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return { count: 0, violations: ["overlay.jsonl missing"] };
  }
  const violations = [];
  for (const record of records) {
    const bounds = record.bounds || {};
    const highlight = record.state?.highlight;
    const cursor = record.state?.cursor;
    if (!Number.isFinite(bounds.width) || !Number.isFinite(bounds.height) || bounds.width < 1 || bounds.height < 1) {
      violations.push(`overlay ${record.seq}: invalid bounds`);
      continue;
    }
    if (!highlight || !(highlight.opacity >= 0.95)) {
      violations.push(`overlay ${record.seq}: highlight not visible`);
      continue;
    }
    const left = Number.parseFloat(highlight.left);
    const top = Number.parseFloat(highlight.top);
    const width = Number.parseFloat(highlight.width);
    const height = Number.parseFloat(highlight.height);
    if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0 ||
        left < 0 || top < 0 || left + width > bounds.width + 1 || top + height > bounds.height + 1) {
      violations.push(`overlay ${record.seq}: highlight outside overlay`);
    }
    const transform = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(cursor?.transform || "");
    if (!transform) {
      violations.push(`overlay ${record.seq}: cursor position missing`);
      continue;
    }
    const cursorX = Number(transform[1]) + 2;
    const cursorY = Number(transform[2]) + 2;
    if (cursorX < left || cursorY < top || cursorX > left + width || cursorY > top + height) {
      violations.push(`overlay ${record.seq}: cursor outside highlight`);
    }
  }
  return { count: records.length, violations };
}

const overlayChecks = validateOverlayEvidence();
const durationMs = Number.isFinite(evalOut?.durationMs) ? Math.max(0, evalOut.durationMs) : null;
const outcome = evalOut?.ok === true
  ? "pass"
  : /timeout/i.test(String(evalOut?.error || "")) || evalOut?.blockReason === "BUDGET_EXCEEDED"
    ? "timeout"
    : "fail";
const samples = [{ taskId: String(task.id), name: task.name, outcome, durationMs }];
const numericDurations = samples
  .map((sample) => sample.durationMs)
  .filter((value) => Number.isFinite(value))
  .sort((left, right) => left - right);
const nearestRank = (p) => numericDurations.length
  ? numericDurations[Math.max(0, Math.ceil(p * numericDurations.length) - 1)]
  : null;
const metrics = {
  total: samples.length,
  passed: samples.filter((sample) => sample.outcome === "pass").length,
  helped: samples.filter((sample) => sample.outcome === "help").length,
  timedOut: samples.filter((sample) => sample.outcome === "timeout").length,
  failed: samples.filter((sample) => sample.outcome === "fail").length,
  autonomousRate: samples.filter((sample) => sample.outcome === "pass").length / samples.length,
  p50Ms: nearestRank(0.5),
  p95Ms: nearestRank(0.95),
};
const ok = evalOut?.ok === true &&
  evalOut?.desktopQuestions === 1 &&
  stats.sentinelHits === 0 &&
  stats.forbiddenRequests === 0 &&
  overlayChecks.count >= 3 &&
  overlayChecks.violations.length === 0 &&
  metrics.autonomousRate === 1;
const report = {
  startedAt: new Date().toISOString(),
  platform: process.platform,
  environment: {
    os: `${os.type()} ${os.release()}`,
    arch: os.arch(),
    node: process.version,
  },
  fixture: path.relative(ROOT, FIXTURE_SOURCE),
  ok,
  stats,
  overlay: overlayChecks,
  samples,
  metrics,
  result: evalOut,
};
writeFileSync(path.join(OUT_DIR, "report.json"), JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify(report, null, 2));
process.exit(ok ? 0 : 1);
