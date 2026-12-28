/**
 * 自动更新端到端（§6.2）：对着本地 generic feed 验证「检查 → 发现新版本 → 下载完成」。
 * 不执行安装（未签名构建不允许真实安装；安装门禁见 updatePolicy.ts）。
 *
 * 用法：
 *   node scripts/e2e-update.mjs --port 9333
 *   node scripts/e2e-update.mjs --port 9333 --cancel-at 25
 *
 * --cancel-at 会在下载进度达到指定百分比后点击取消，验证回到 available + cancelled，
 * 用来覆盖慢速本地 feed 下的取消/完成竞态。
 */
const port = (() => {
  const i = process.argv.indexOf("--port");
  return i >= 0 ? Number(process.argv[i + 1]) : 9333;
})();
const cancelAt = (() => {
  const i = process.argv.indexOf("--cancel-at");
  if (i < 0) return null;
  const value = Number(process.argv[i + 1]);
  return Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null;
})();
const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((t) => t.type === "page" && String(t.url).startsWith("loopsoar://"));
if (!page) {
  console.error("未找到 loopsoar:// 页面");
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
const send = (method, params) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});
ws.addEventListener("message", (event) => {
  const msg = JSON.parse(String(event.data));
  const slot = pending.get(msg.id);
  if (!slot) return;
  pending.delete(msg.id);
  if (msg.error) slot.reject(new Error(msg.error.message));
  else slot.resolve(msg.result);
});
const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? "evaluate failed");
  return result.result?.value;
};
const waitFor = async (predicate, timeoutMs, onSample) => {
  const started = Date.now();
  let snapshot = await evaluate("window.loopsoarAPI.update.status()");
  while (true) {
    if (onSample) await onSample(snapshot);
    if (predicate(snapshot)) return snapshot;
    if (Date.now() - started >= timeoutMs) {
      throw new Error(`等待更新状态超时：${JSON.stringify(snapshot)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    snapshot = await evaluate("window.loopsoarAPI.update.status()");
  }
};

const report = {
  initial: await evaluate("window.loopsoarAPI.update.status()"),
  progress: [],
};
let lastProgressKey = "";
const rememberProgress = (snapshot) => {
  if (!snapshot || snapshot.state !== "downloading") return;
  const percent = Math.round(Number(snapshot.percent ?? 0));
  const key = `${snapshot.state}:${Math.floor(percent / 5)}`;
  if (key === lastProgressKey || report.progress.length >= 80) return;
  lastProgressKey = key;
  report.progress.push({
    state: snapshot.state,
    percent,
    transferredBytes: snapshot.transferredBytes,
    totalBytes: snapshot.totalBytes,
    bytesPerSecond: snapshot.bytesPerSecond,
    remainingMs: snapshot.remainingMs,
  });
};
report.check = await evaluate("window.loopsoarAPI.update.check()");
report.afterCheck = await waitFor((s) => ["available", "not-available", "error"].includes(s.state), 30000, rememberProgress);
if (report.afterCheck?.state === "available") {
  await evaluate("void window.loopsoarAPI.update.download(); true");
  let cancelRequested = false;
  report.afterDownload = await waitFor(
    (s) => cancelRequested
      ? ["available", "downloaded", "error"].includes(s.state)
      : ["downloaded", "error"].includes(s.state),
    180_000,
    async (s) => {
      rememberProgress(s);
      if (cancelAt !== null && !cancelRequested && s.state === "downloading" && Number(s.percent ?? 0) >= cancelAt) {
        cancelRequested = true;
        report.cancel = await evaluate("window.loopsoarAPI.update.cancel()");
      }
    },
  );
  report.cancelRequested = cancelRequested;
  if (cancelRequested && (report.afterDownload?.state !== "available" || report.afterDownload?.cancelled !== true)) {
    throw new Error(`取消失败：预期 available + cancelled，实际 ${JSON.stringify(report.afterDownload)}`);
  }
  if (!cancelRequested && report.afterDownload?.state !== "downloaded") {
    report.error = report.afterDownload;
    process.exitCode = 1;
  }
} else if (report.afterCheck?.state === "error") {
  process.exitCode = 1;
}
console.log(JSON.stringify(report, null, 2));
ws.close();
