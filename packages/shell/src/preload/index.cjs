// Loopsoar preload（CJS 原样文件，不经 tsc）：
// 契约白名单经 additionalArguments 注入，避免 CJS/ESM 互操作问题。
// 只暴露 window.loopsoarAPI（域方法 + on 事件订阅），不暴露原始 ipcRenderer。
"use strict";
const { contextBridge, ipcRenderer, webUtils } = require("electron");

function argValue(prefix) {
  const a = process.argv.find((x) => x.startsWith(prefix));
  return a ? a.slice(prefix.length) : "[]";
}

const bindings = JSON.parse(argValue("--loopsoar-bindings=")); // [{channel, domain, method}]
const events = JSON.parse(argValue("--loopsoar-events=")); // 契约事件白名单

const api = {};
for (const b of bindings) {
  if (!api[b.domain]) api[b.domain] = {};
  api[b.domain][b.method] = (payload) =>
    ipcRenderer.invoke(`loopsoar:${b.channel}`, payload);
}

const eventSet = new Set(events);
api.on = (event, cb) => {
  if (!eventSet.has(event)) {
    throw new Error(`事件 ${event} 不在契约白名单`);
  }
  const listener = (_e, data) => cb(data);
  ipcRenderer.on(`loopsoar:${event}`, listener);
  return () => ipcRenderer.removeListener(`loopsoar:${event}`, listener);
};

// Node 单测里 require("electron") 只返回可执行文件路径字符串（没有 contextBridge）：
// 有才暴露，既保持生产行为不变，也让本文件的纯函数可以在 vitest 里直接 require。
if (contextBridge && typeof contextBridge.exposeInMainWorld === "function") {
  contextBridge.exposeInMainWorld("loopsoarAPI", api);
}

/**
 * 主窗口文件拖放：任何类型都不能让 Chromium 走默认行为（导航到 file:// 变白屏、
 * 或触发下载弹系统 Save As）。
 *
 *   · 拖进输入框（composer）区域：一律变成输入框内的附件 chip。只有这里能拿到真实路径
 *     （File.path 在 Electron 32+ 已移除，必须走 webUtils.getPathForFile）。
 *   · 拖到输入框之外：一律新建标签页显示。Office/PDF 由 LibreOffice 转 PDF 预览，
 *     图片/文本/其它类型由主进程 documents 域按类型分流（见 documentRuntime.ts）。
 *
 * 分流逻辑抽成纯函数并 export，供 tests/shell/composerDropPreload.spec.ts 直接断言。
 */
function filePathOf(file) {
  let filePath = "";
  try {
    if (webUtils && typeof webUtils.getPathForFile === "function") {
      filePath = webUtils.getPathForFile(file) || "";
    }
  } catch {
    filePath = "";
  }
  // 旧 Electron/非真实文件对象：回退 file.path（新版永远是空串）。
  if (!filePath) filePath = String(file?.path || "");
  return filePath;
}

/** 去空白 + 去重（同一个文件重复拖入只处理一次）。 */
function uniquePaths(paths) {
  const seen = new Set();
  const out = [];
  for (const raw of paths || []) {
    const value = String(raw || "").trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** 从 FileList 取全部真实路径；取不到路径的条目丢弃（调用方据此提示）。 */
function droppedFilePaths(files, getPath = filePathOf) {
  return uniquePaths(Array.from(files || []).map((file) => getPath(file)));
}

/**
 * 落点是否在输入框内。
 *
 * event.target 可能是 iframe、Shadow DOM 内部节点或文本节点，closest 不一定取得到，因此：
 *   ① target（文本节点从父元素起）closest 命中即内部；
 *   ② 否则用 elementFromPoint(clientX, clientY) 再 closest（覆盖 Shadow DOM / 坐标精确）；
 *   ③ 仍判不出时，落点落在任一带 data-composer-dropzone 元素的 bounding rect 内也算内部
 *      （元素被遮挡、pointer-events:none 等极端情况下的最后兜底）。
 */
function closestZone(node) {
  let el = node;
  if (el && el.nodeType === 3 && el.parentElement) el = el.parentElement;
  if (el && typeof el.closest === "function") return el.closest("[data-composer-dropzone]");
  return null;
}

function composerZoneAt(input) {
  const direct = closestZone(input && input.target);
  if (direct) return direct;
  const x = input ? input.x : NaN;
  const y = input ? input.y : NaN;
  const hasPoint = Number.isFinite(x) && Number.isFinite(y);
  if (!hasPoint) return null;
  if (typeof input.elementFromPoint === "function") {
    const hit = closestZone(input.elementFromPoint(x, y));
    if (hit) return hit;
  }
  for (const zone of input.zones || []) {
    const rect = zone && typeof zone.getBoundingClientRect === "function" ? zone.getBoundingClientRect() : null;
    if (!rect) continue;
    if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return zone;
  }
  return null;
}

function isInsideComposer(event, doc) {
  return Boolean(
    composerZoneAt({
      target: event && event.target,
      x: event ? event.clientX : NaN,
      y: event ? event.clientY : NaN,
      elementFromPoint:
        doc && typeof doc.elementFromPoint === "function" ? (x, y) => doc.elementFromPoint(x, y) : undefined,
      zones: doc && typeof doc.querySelectorAll === "function" ? Array.from(doc.querySelectorAll("[data-composer-dropzone]")) : [],
    }),
  );
}

/** 分流计划：输入框内 → composer chip；框外 → 新标签页打开；无路径 → ignore（提示用户）。 */
function planFileDrop(input) {
  const paths = uniquePaths(input && input.paths);
  if (paths.length === 0) return { action: "ignore", paths: [] };
  return input.inComposer ? { action: "composer", paths } : { action: "open", paths };
}

/** ui:toast 的 schema 上限 300 字符：路径可能很长，先截断再发。 */
function toastText(text) {
  const value = String(text || "");
  return value.length > 280 ? `${value.slice(0, 279)}…` : value;
}

function toast(text) {
  try {
    const pending = api.ui && typeof api.ui.toast === "function" ? api.ui.toast({ text: toastText(text), sticky: true }) : null;
    if (pending && typeof pending.catch === "function") pending.catch(() => undefined);
  } catch {
    // 没有 ui 域（旧装配）：提示失败不影响拖放本身。
  }
}

function openLocalFile(path) {
  if (!api.documents || typeof api.documents.open !== "function") {
    toast(`当前构建不支持打开本地文件：${path}`);
    return;
  }
  let pending;
  try {
    pending = api.documents.open({ path });
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
    return;
  }
  Promise.resolve(pending)
    .then((result) => {
      if (result && result.ok === false) toast(result.error || `无法打开文件：${path}`);
    })
    .catch((err) => toast(err instanceof Error ? err.message : String(err)));
}

function installFileDropHandler() {
  if (typeof window === "undefined") return;
  window.addEventListener(
    "dragover",
    (event) => {
      const types = event.dataTransfer && Array.from(event.dataTransfer.types || []);
      if (types && types.includes("Files")) event.preventDefault();
    },
    true,
  );
  window.addEventListener(
    "drop",
    (event) => {
      const transfer = event.dataTransfer;
      if (!transfer) return;
      const files = Array.from(transfer.files || []);
      if (!files.length) return;
      // 主窗口是应用 UI，不是文件查看器：任何文件拖入都不允许走 Chromium 默认。
      event.preventDefault();
      const plan = planFileDrop({ inComposer: isInsideComposer(event, typeof document !== "undefined" ? document : null), paths: droppedFilePaths(files) });
      if (plan.action === "composer") {
        // 不 stopPropagation：输入框自己的 onDrop 需要收到事件，才能在 preload 失效
        // （webUtils 缺失/旧构建）时给出提示。按 path 去重保证不会重复添加。
        // 用 postMessage 而不是 CustomEvent：contextIsolation 下两个世界不共享 JS 对象，
        // postMessage 走结构化克隆，detail 不会变成 null。
        window.postMessage({ type: "loopsoar:composer-files", paths: plan.paths }, "*");
        return;
      }
      event.stopPropagation();
      if (plan.action !== "open") {
        toast("无法读取拖入文件的本地路径（拖放通道不可用）");
        return;
      }
      for (const path of plan.paths) openLocalFile(path);
    },
    true,
  );
}

installFileDropHandler();

// Node 单测（vitest）下没有 window；导出纯函数供测试直接断言，不影响沙箱 preload 运行。
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    composerZoneAt,
    droppedFilePaths,
    filePathOf,
    isInsideComposer,
    planFileDrop,
    uniquePaths,
  };
}
