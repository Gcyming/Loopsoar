/**
 * 打包态界面极端压力测试：连接已启动的 Loopsoar CDP 页面。
 *
 * 覆盖：
 *   - 设置全部分区连续快速切换、搜索空结果/超长输入/布局溢出；
 *   - 侧栏收起/展开高频往返与最终状态；
 *   - 模型菜单 50 次开合、超长搜索词与浮层关闭；
 *   - 标签页批量创建、逐项切换、批量关闭与溢出滚动状态。
 *
 * 前置：应用以 --remote-debugging-port=<port> 启动，且使用隔离数据目录。
 * 用法：node scripts/e2e-ui-stress.mjs --port 9452 --out .tmp/rc-stress/ui
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};
const port = Number(arg("--port", "9452"));
const outDir = path.resolve(arg("--out", ".tmp/rc-stress/ui"));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const started = Date.now();

mkdirSync(outDir, { recursive: true });

const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
const page = targets.find((item) => item.type === "page" && String(item.url).startsWith("loopsoar://"));
if (!page?.webSocketDebuggerUrl) throw new Error("未找到 Loopsoar 主页面 CDP 目标");

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});

let seq = 0;
const pending = new Map();
const exceptions = [];
ws.addEventListener("message", (event) => {
  const message = JSON.parse(String(event.data));
  if (!message.id) {
    if (message.method === "Runtime.exceptionThrown") {
      const details = message.params?.exceptionDetails;
      exceptions.push(details?.exception?.description || details?.text || "unknown renderer exception");
    }
    return;
  }
  const slot = pending.get(message.id);
  if (!slot) return;
  pending.delete(message.id);
  if (message.error) slot.reject(new Error(message.error.message));
  else slot.resolve(message.result ?? {});
});

const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params }));
});

const evaluate = async (expression) => {
  const result = await send("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || "evaluate failed");
  }
  return result.result?.value;
};

const waitFor = async (expression, timeoutMs, label) => {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await evaluate(expression);
      if (last) return last;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await sleep(100);
  }
  throw new Error(`等待超时：${label}；last=${JSON.stringify(last)}`);
};

await send("Page.enable");
const settingsUrl = new URL(page.url);
if (settingsUrl.searchParams.get("e2e") !== "settings") {
  settingsUrl.searchParams.set("e2e", "settings");
  await send("Page.navigate", { url: settingsUrl.href });
  await sleep(800);
}
await send("Runtime.enable");
const initialHeap = await waitFor(`(async () => {
  const onboarding = document.querySelector(".onboarding-overlay");
  if (onboarding) {
    const skip = onboarding.querySelector(".onboarding-btn");
    if (skip) skip.click();
    return false;
  }
  if (!window.loopsoarAPI?.settings || !document.querySelector(".settings-overlay")) return false;
  return true;
})()`, 45_000, "设置面板就绪");

await evaluate(`(() => {
  window.__uiStress = { errors: [], longTasks: [] };
  window.addEventListener("error", (event) => {
    window.__uiStress.errors.push(String(event.message || event.error || "window error"));
  });
  window.addEventListener("unhandledrejection", (event) => {
    window.__uiStress.errors.push(String(event.reason?.message || event.reason || "unhandled rejection"));
  });
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) window.__uiStress.longTasks.push(Math.round(entry.duration));
    });
    observer.observe({ entryTypes: ["longtask"] });
  } catch {}
  return true;
})()`);

// 首次进入设置时默认展开供应商新增弹窗，先关闭并写入隔离的 mock 供应商，供模型菜单压测使用。
await evaluate(`(async () => {
  const close = document.querySelector('[role="dialog"] button.icon-btn');
  if (close) close.click();
  const result = await window.loopsoarAPI.settings.upsertProvider({
    provider: "ui-stress-mock",
    baseUrl: "http://127.0.0.1:9/v1",
    model: "stress-model",
    apiFormat: "openai",
  });
  await window.loopsoarAPI.settings.setApiKey({
    apiKey: "sk-ui-stress-local",
    providerId: result?.item?.id,
  });
  window.dispatchEvent(new Event("loopsoar:providers-changed"));
  return true;
})()`);
await sleep(300);

const settings = await evaluate(`(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const initialCount = document.querySelectorAll(".settings-nav-item").length;
  const rounds = 10;
  let mismatches = 0;
  let maxFrameMs = 0;
  for (let round = 0; round < rounds; round += 1) {
    for (let index = 0; index < initialCount; index += 1) {
      const before = performance.now();
      const item = document.querySelectorAll(".settings-nav-item")[index];
      if (!item) {
        mismatches += 1;
        continue;
      }
      item.click();
      await frame();
      maxFrameMs = Math.max(maxFrameMs, performance.now() - before);
      const activeIndex = Array.from(document.querySelectorAll(".settings-nav-item"))
        .findIndex((node) => node.getAttribute("aria-current") === "page");
      if (activeIndex !== index) mismatches += 1;
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
  const pages = Array.from(document.querySelectorAll(".settings-page"));
  const visiblePages = pages.filter((node) => getComputedStyle(node).display !== "none");
  const panel = document.querySelector(".settings-panel");
  const panelOverflow = panel ? panel.scrollWidth - panel.clientWidth : 9999;
  const activeNav = document.querySelectorAll('.settings-nav-item[aria-current="page"]').length;

  const input = document.querySelector(".settings-search-input");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  const queries = [
    "a",
    "压缩",
    "语言",
    "not-found-query",
    "x".repeat(2000),
    "上下文 压缩",
    "主题 动画",
  ];
  let searchMaxRows = 0;
  let searchOverflow = 0;
  let searchCrashes = 0;
  for (const query of queries) {
    if (!input) {
      searchCrashes += 1;
      break;
    }
    setter.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await frame();
    searchMaxRows = Math.max(searchMaxRows, document.querySelectorAll(".settings-search-results [role='option']").length);
    const results = document.querySelector(".settings-search-results");
    if (results && results.scrollWidth > results.clientWidth + 2) searchOverflow += 1;
  }
  if (input) {
    setter.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await frame();
  }
  return {
    navCount: initialCount,
    clicks: initialCount * rounds,
    mismatches,
    maxFrameMs: Math.round(maxFrameMs * 10) / 10,
    visited: pages.length,
    visible: visiblePages.length,
    activeSection: visiblePages[0]?.getAttribute("data-settings-section") || null,
    activeNav,
    panelOverflow,
    searchMaxRows,
    searchOverflow,
    searchCrashes,
  };
})()`);

await evaluate(`document.querySelector(".settings-panel > div:first-child button.icon-btn")?.click()`);
await waitFor(`!document.querySelector(".settings-overlay")`, 8_000, "关闭设置面板");
await waitFor(`Boolean(document.querySelector('[data-tab-add="1"]'))`, 8_000, "主界面就绪");
await evaluate(`(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  if (!document.querySelector(".sidebar-collapse-btn")) {
    const expand = document.querySelector('.sidebar-toggle[data-expanded="false"]');
    if (expand) expand.click();
    for (let index = 0; index < 30 && !document.querySelector(".sidebar-collapse-btn"); index += 1) await frame();
  }
  return Boolean(document.querySelector(".sidebar-collapse-btn"));
})()`);

const sidebar = await evaluate(`(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const waitForSelector = async (selector) => {
    for (let wait = 0; wait < 30; wait += 1) {
      const found = document.querySelector(selector);
      if (found) return found;
      await frame();
    }
    return null;
  };
  const cycles = 28;
  let failures = 0;
  for (let index = 0; index < cycles; index += 1) {
    const collapse = await waitForSelector(".sidebar-collapse-btn");
    if (!collapse) {
      failures += 1;
      break;
    }
    collapse.click();
    const expand = await waitForSelector('.sidebar-toggle[data-expanded="false"]');
    if (!expand) {
      failures += 1;
      break;
    }
    expand.click();
    if (!(await waitForSelector(".sidebar-collapse-btn"))) failures += 1;
  }
  await new Promise((resolve) => setTimeout(resolve, 350));
  const finalButton = document.querySelector(".sidebar-collapse-btn");
  return {
    cycles,
    failures,
    finalExpanded: Boolean(finalButton),
    finalWidth: finalButton ? Math.round(finalButton.getBoundingClientRect().width * 10) / 10 : 0,
  };
})()`);

const modelMenu = await evaluate(`(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const findTrigger = () => Array.from(document.querySelectorAll('[data-composer-dropzone] button'))
    .find((button) => /模型|model/i.test((button.getAttribute("aria-label") || "") + " " + (button.title || "")));
  for (let wait = 0; wait < 60 && !findTrigger(); wait += 1) await frame();
  const cycles = 50;
  let opened = 0;
  let failures = 0;
  let maxOverflow = 0;
  for (let index = 0; index < cycles; index += 1) {
    const trigger = findTrigger();
    if (!trigger) {
      failures += 1;
      break;
    }
    trigger.click();
    let menu = null;
    for (let wait = 0; wait < 20 && !menu; wait += 1) {
      await frame();
      menu = document.querySelector('[data-testid="model-menu-scroll"]');
    }
    if (!menu) {
      failures += 1;
      break;
    }
    opened += 1;
    if (index === 0) {
      const input = document.querySelector('[data-testid="model-menu-search"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      if (input) {
        setter.call(input, "超长模型搜索-" + "x".repeat(2000));
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await frame();
      }
      maxOverflow = Math.max(maxOverflow, menu.scrollWidth - menu.clientWidth);
      if (input) {
        setter.call(input, "");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await frame();
      }
    }
    findTrigger()?.click();
    for (let wait = 0; wait < 20 && document.querySelector('[data-testid="model-menu-scroll"]'); wait += 1) {
      await frame();
    }
    if (document.querySelector('[data-testid="model-menu-scroll"]')) failures += 1;
  }
  return {
    cycles,
    opened,
    failures,
    maxOverflow,
    finalOpen: Boolean(document.querySelector('[data-testid="model-menu-scroll"]')),
  };
})()`);

const tabs = await evaluate(`(async () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const countTabs = () => document.querySelectorAll(".tab-item").length;
  for (let wait = 0; wait < 100 && countTabs() === 0; wait += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const initial = countTabs();
  const wanted = 20;
  for (let index = 0; index < wanted; index += 1) {
    const add = document.querySelector('[data-tab-add="1"]');
    if (!add) break;
    add.click();
    await new Promise((resolve) => setTimeout(resolve, 18));
  }
  let settled = initial;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    settled = countTabs();
    if (settled >= initial + wanted) break;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  const created = settled - initial;
  const strip = document.querySelector(".tab-strip");
  const overflowDuring = Boolean(strip && strip.scrollWidth > strip.clientWidth + 2);
  const rightControl = Boolean(document.querySelector('[data-tab-scroll="right"]'));
  let switchFailures = 0;
  for (let round = 0; round < 4; round += 1) {
    const total = countTabs();
    for (let index = 0; index < total; index += 1) {
      const tab = document.querySelectorAll(".tab-item")[index];
      if (!tab) {
        switchFailures += 1;
        continue;
      }
      tab.focus();
      tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      let selected = false;
      for (let wait = 0; wait < 30 && !selected; wait += 1) {
        await frame();
        selected = document.querySelectorAll(".tab-item")[index]?.getAttribute("aria-selected") === "true";
      }
      if (!selected) switchFailures += 1;
    }
  }
  let closed = 0;
  for (let attempt = 0; attempt < 80 && countTabs() > initial; attempt += 1) {
    const list = document.querySelectorAll(".tab-item");
    const close = list[list.length - 1]?.querySelector(".tab-close");
    if (!close) break;
    const before = countTabs();
    close.click();
    for (let wait = 0; wait < 40 && countTabs() >= before; wait += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (countTabs() < before) closed += 1;
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
  const finalCount = countTabs();
  const finalStrip = document.querySelector(".tab-strip");
  return {
    initial,
    wanted,
    created,
    overflowDuring,
    rightControl,
    switchFailures,
    closed,
    finalCount,
    finalOverflow: Boolean(finalStrip && finalStrip.scrollWidth > finalStrip.clientWidth + 2),
  };
})()`);

await sleep(300);
const monitor = await evaluate(`(() => {
  const heap = performance.memory ? performance.memory.usedJSHeapSize : null;
  const root = document.documentElement;
  const footer = document.querySelector("footer");
  return {
    errors: window.__uiStress.errors.slice(0, 20),
    longTasks: window.__uiStress.longTasks.slice(0, 300),
    heap,
    documentOverflow: root.scrollWidth - root.clientWidth,
    footerOverflow: footer ? footer.scrollWidth - footer.clientWidth : 0,
  };
})()`);

const maxLongTask = monitor.longTasks.length ? Math.max(...monitor.longTasks) : 0;
const heapDelta = typeof initialHeap === "number" && typeof monitor.heap === "number"
  ? monitor.heap - initialHeap
  : null;

const checks = [
  { name: "settings.navCount", ok: settings.navCount >= 10, value: settings.navCount },
  { name: "settings.clickMismatch", ok: settings.mismatches === 0, value: settings.mismatches },
  { name: "settings.allVisited", ok: settings.visited === settings.navCount, value: settings.visited },
  { name: "settings.oneVisible", ok: settings.visible === 1 && settings.activeNav === 1, value: settings.visible },
  { name: "settings.noOverflow", ok: settings.panelOverflow <= 2, value: settings.panelOverflow },
  { name: "settings.searchBounded", ok: settings.searchMaxRows <= 8 && settings.searchOverflow === 0 && settings.searchCrashes === 0, value: settings.searchMaxRows },
  { name: "settings.frameBudget", ok: settings.maxFrameMs <= 500, value: settings.maxFrameMs },
  { name: "sidebar.cycles", ok: sidebar.failures === 0 && sidebar.finalExpanded && sidebar.finalWidth > 0, value: sidebar },
  { name: "modelMenu.cycles", ok: modelMenu.opened === modelMenu.cycles && modelMenu.failures === 0 && !modelMenu.finalOpen && modelMenu.maxOverflow <= 2, value: modelMenu },
  { name: "tabs.created", ok: tabs.created >= tabs.wanted, value: tabs.created },
  { name: "tabs.overflow", ok: tabs.overflowDuring && tabs.rightControl, value: { overflow: tabs.overflowDuring, rightControl: tabs.rightControl } },
  { name: "tabs.switching", ok: tabs.switchFailures === 0, value: tabs.switchFailures },
  { name: "tabs.cleanup", ok: tabs.finalCount === tabs.initial && !tabs.finalOverflow, value: tabs.finalCount },
  { name: "renderer.errors", ok: exceptions.length === 0 && monitor.errors.length === 0, value: exceptions.slice(0, 5).concat(monitor.errors.slice(0, 5)) },
  { name: "renderer.longTask", ok: maxLongTask <= 2000, value: maxLongTask },
  { name: "renderer.heapDelta", ok: heapDelta === null || heapDelta <= 300 * 1024 * 1024, value: heapDelta },
  { name: "layout.overflow", ok: monitor.documentOverflow <= 2 && monitor.footerOverflow <= 2, value: { document: monitor.documentOverflow, footer: monitor.footerOverflow } },
];
const failed = checks.filter((check) => !check.ok);
const report = {
  ok: failed.length === 0,
  elapsedMs: Date.now() - started,
  port,
  settings,
  sidebar,
  modelMenu,
  tabs,
  monitor: { ...monitor, maxLongTask, heapDelta },
  exceptions,
  checks,
  failed,
};

const capture = await send("Page.captureScreenshot", { format: "png" });
const screenshot = path.join(outDir, "ui-stress.png");
writeFileSync(screenshot, Buffer.from(capture.data, "base64"));
writeFileSync(path.join(outDir, "report.json"), JSON.stringify({ ...report, screenshot }, null, 2) + "\n", "utf8");
console.log(JSON.stringify({ ...report, screenshot }, null, 2));

ws.close();
if (failed.length) process.exitCode = 1;
