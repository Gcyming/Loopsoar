/**
 * 浏览器标签页专用 preload（WebContentsView）。
 *
 * 只做一件事：在 Chrome / Edge 应用商店详情页拦截「添加至浏览器 / Add to Chrome」
 * 按钮点击，改走 Loopsoar 的扩展安装通道（Electron 没有 chrome.webstore.install，
 * 原按钮点击会静默无反应 —— 用户 m09029 反馈）。
 *
 * 安全：
 *   · 仅当 location 是官方商店域名时安装点击代理；
 *   · 只发送「商店 ID」这一个字段给主进程，主进程再校验发送者必须是 Loopsoar 的浏览器标签；
 *   · 不向页面暴露任何 Node/Electron 能力（contextIsolation + sandbox）。
 *
 * 说明：sandbox 下的 preload 只能 require('electron') 等少数模块，因此匹配函数内联在本文件，
 * 并在 Node 环境（单测）通过 module.exports 导出纯函数。
 */
"use strict";

let ipcRenderer = null;
let webUtils = null;
try {
  // sandbox preload 允许 require('electron')；Node 单测里拿到的是 electron 可执行路径字符串。
  const electron = require("electron");
  ipcRenderer = typeof electron === "object" && electron ? electron.ipcRenderer : null;
  webUtils = typeof electron === "object" && electron ? electron.webUtils : null;
} catch {
  ipcRenderer = null;
  webUtils = null;
}

const CHROME_HOSTS = new Set(["chromewebstore.google.com", "chrome.google.com"]);
const EDGE_HOSTS = new Set(["microsoftedge.microsoft.com"]);

function hostOf(rawUrl) {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** 是否 Chrome/Edge 应用商店页面。 */
function isWebStoreUrl(rawUrl) {
  const host = hostOf(rawUrl);
  return CHROME_HOSTS.has(host) || EDGE_HOSTS.has(host) || host.endsWith(".microsoftedge.microsoft.com");
}

/** 从商店详情页 URL 提取扩展 ID（Chromium 系 32 位 a-p）。 */
function extractStoreId(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const m =
      url.pathname.match(/\/detail\/[^/]+\/([a-p]{32})(?:\/|$)/) ||
      url.pathname.match(/\/(?:detail\/[^/]+\/)?([a-p]{32})(?:\/|$)/) ||
      url.searchParams.get("id");
    const value = Array.isArray(m) ? m[1] : m;
    return value && /^[a-p]{32}$/.test(value) ? value : null;
  } catch {
    return null;
  }
}

/** 商店 “添加至 Chrome / Add to Chrome / 获取” 等按钮文案判定。 */
function isInstallButtonText(text) {
  const normalized = String(text || "").replace(/\s+/g, " ").trim();
  if (!normalized) return false;
  if (/remove|卸载|删除/i.test(normalized)) return false;
  return /add to chrome|添加至 chrome|添加到 chrome|add to edge|添加到 edge|获取扩展|获取|install/i.test(normalized);
}

function toast(text, kind) {
  try {
    const existing = document.getElementById("loopsoar-webstore-toast");
    const node = existing || document.createElement("div");
    node.id = "loopsoar-webstore-toast";
    node.textContent = text;
    node.style.cssText = [
      "position:fixed",
      "left:50%",
      "bottom:28px",
      "transform:translateX(-50%)",
      "z-index:2147483647",
      "max-width:min(560px,80vw)",
      "padding:10px 16px",
      "border-radius:10px",
      "font:13px/1.5 system-ui,sans-serif",
      "box-shadow:0 10px 30px rgba(0,0,0,0.35)",
      "background:" + (kind === false ? "#7f1d1d" : "#1f2937"),
      "color:#f9fafb",
      "border:1px solid " + (kind === false ? "rgba(248,113,113,0.6)" : "rgba(200,118,60,0.55)"),
      "pointer-events:none",
      "transition:opacity 200ms ease",
    ].join(";");
    if (!existing) document.documentElement.appendChild(node);
    if (kind === true) {
      window.setTimeout(() => {
        node.style.opacity = "0";
      }, 3200);
    }
  } catch {
    // 页面 DOM 异常时静默
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { isWebStoreUrl, extractStoreId, isInstallButtonText, hostOf };
}

/* ───────── 本地 Office/PDF 拖入：网页视图没有主窗口 preload 的兜底 ───────── */

const OFFICE_EXTENSIONS = /\.(pdf|doc|docx|docm|dot|dotx|dotm|rtf|odt|ott|xls|xlsx|xlsm|xlsb|xlt|xltx|xltm|csv|ods|ots|ppt|pptx|pptm|pps|ppsx|ppsm|pot|potx|potm|odp|otp)$/i;

function officeFilePath(file) {
  if (!file) return "";
  try {
    if (webUtils && typeof webUtils.getPathForFile === "function") {
      const path = webUtils.getPathForFile(file);
      if (path) return String(path);
    }
  } catch {
    // 旧 Electron/非真实文件对象：回退 file.path
  }
  return typeof file.path === "string" ? file.path : "";
}

function officeFileFromDrop(event) {
  try {
    const files = Array.from((event && event.dataTransfer && event.dataTransfer.files) || []);
    return files.find((file) => OFFICE_EXTENSIONS.test(String(file && file.name ? file.name : officeFilePath(file)))) || null;
  } catch {
    return null;
  }
}

function installOfficeDropHandler() {
  if (!ipcRenderer || typeof window === "undefined" || window.top !== window) return;
  window.addEventListener(
    "dragover",
    (event) => {
      if (!officeFileFromDrop(event)) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  window.addEventListener(
    "drop",
    (event) => {
      const file = officeFileFromDrop(event);
      if (!file) return;
      event.preventDefault();
      event.stopPropagation();
      const path = officeFilePath(file);
      if (!path) {
        toast("无法读取拖入文件的本地路径", false);
        return;
      }
      ipcRenderer
        .invoke("loopsoar-browser:local-file-drop", { path })
        .then((result) => {
          if (!result || !result.ok) toast(`打开文档失败：${(result && result.error) || "未知错误"}`, false);
        })
        .catch((err) => toast(`打开文档失败：${err instanceof Error ? err.message : String(err)}`, false));
    },
    true,
  );
}

if (ipcRenderer) installOfficeDropHandler();

if (ipcRenderer && typeof location !== "undefined" && isWebStoreUrl(location.href)) {
  document.addEventListener(
    "click",
    (event) => {
      const target = event.target instanceof Element ? event.target.closest("button, [role='button'], a") : null;
      if (!target) return;
      const label = [target.getAttribute("aria-label"), target.textContent].filter(Boolean).join(" ");
      if (!isInstallButtonText(label)) return;
      const id = extractStoreId(location.href);
      if (!id) return;
      // 阻止商店脚本走 Electron 不支持的安装路径（原行为：静默无反应）
      event.preventDefault();
      event.stopPropagation();
      toast("Loopsoar 正在安装扩展…");
      ipcRenderer
        .invoke("loopsoar-browser:install-extension", { id })
        .then((result) => {
          if (result && result.ok) toast(`扩展已安装：${result.name ?? id}（重启后仍保留）`, true);
          else toast(`安装失败：${(result && result.error) || "未知错误"}`, false);
        })
        .catch((err) => toast(`安装失败：${err instanceof Error ? err.message : String(err)}`, false));
    },
    true,
  );
}
/* ══════════════════════════════════════════════════════════════════════════
 * 本地账号密码保管（Chrome 风格：登录后询问保存 → 下次同站登录界面提示填入）
 *   ① 可信的登录提交（点击登录按钮 / 回车 / submit）时，把「账号 + 密码」作为待保存快照发给主进程（仅内存）；
 *   ② 登录成功（整页跳转后新文档没有登录表单，或 SPA 密码框消失/隐藏且页面不再有登录表单）→ 弹出「保存密码？」卡片，
 *      只有用户点「保存」才由主进程用系统安全存储（safeStorage）加密落盘；
 *   ③ 再次访问同站登录界面（有可见密码框）且本站有已保存账号 → 在输入框下方弹出「是否填入已保存的账号密码？」，
 *      用户点击条目才填入（不自动填，避免误填）；可在卡片里管理 / 删除已保存账号；
 *   ④ UI 全部在 closed shadow DOM + CSSOM inline style 中，不受页面 CSS 影响，不向页面暴露任何 API。
 * 安全：密码只经 ipcRenderer.invoke（cred-* 通道，主进程校验标签页/主帧/同 origin）传递，面板只显示掩码。
 * ══════════════════════════════════════════════════════════════════════════ */
(function initCredentialVault() {
  if (!ipcRenderer) return;
  if (typeof window === "undefined" || typeof document === "undefined") return;
  try {
    if (window.top !== window) return;
  } catch (e) {
    return;
  }

  const CRED = {
    put: "loopsoar-browser:cred-pending-put",
    take: "loopsoar-browser:cred-pending-take",
    clear: "loopsoar-browser:cred-pending-clear",
    list: "loopsoar-browser:cred-list",
    fill: "loopsoar-browser:cred-fill",
    save: "loopsoar-browser:cred-save",
    remove: "loopsoar-browser:cred-delete",
    openManager: "loopsoar-browser:cred-open-manager",
  };

  const FONT = '"Segoe UI","Microsoft YaHei UI","PingFang SC",system-ui,-apple-system,"Helvetica Neue",Arial,sans-serif';
  const PANEL_BASE =
    "position:fixed;pointer-events:auto;box-sizing:border-box;margin:0;padding:14px 14px 12px;" +
    "background:#202124;color:#e8eaed;border:1px solid rgba(255,255,255,0.12);border-radius:12px;" +
    "box-shadow:0 16px 40px rgba(0,0,0,0.45),0 2px 8px rgba(0,0,0,0.35);" +
    "font-family:" + FONT + ";font-size:13px;font-weight:400;line-height:1.45;text-align:left;letter-spacing:normal;" +
    "text-transform:none;white-space:normal;z-index:2147483647;overflow:hidden;";

  const state = {
    entries: [],          // [{ id, username, url, updatedAt }] —— 只有摘要，永远没有密码
    available: true,
    listLoaded: false,
    autoOfferedKey: "",
    dismissedKey: "",
    lastHref: "",
    lastPutAt: 0,
    lastFilled: null,     // 刚用已保存密码填入 / 刚保存的 { username, password }，同值再次提交时无需重复询问
    suppressOfferUntil: 0,
    armed: null,          // { passwordInput, at, sig, done }
  };
  const ui = { host: null, root: null, panel: null, mode: "", key: "", form: null };

  /* ───────────── 基础工具 ───────────── */

  function canUseHere() {
    try {
      return location.protocol === "http:" || location.protocol === "https:";
    } catch (e) {
      return false;
    }
  }

  function nodeDocument(node) {
    if (!node) return null;
    try {
      return node.nodeType === 9 ? node : node.ownerDocument || null;
    } catch (e) {
      return null;
    }
  }

  function nodeWindow(node) {
    const doc = nodeDocument(node);
    try {
      return doc && doc.defaultView ? doc.defaultView : null;
    } catch (e) {
      return null;
    }
  }

  /**
   * 顶层文档 + 所有同源 iframe/frame 文档。
   * 跨域 frame 的 location / DOM 不可访问，此处直接跳过，不改变既有 origin 隔离边界。
   */
  function accessibleDocuments() {
    const docs = [];
    function add(doc) {
      if (!doc || docs.indexOf(doc) >= 0) return;
      try {
        if (!doc.documentElement) return;
        const view = doc.defaultView;
        if (!view || view.location.origin !== location.origin) return;
      } catch (e) {
        return;
      }
      docs.push(doc);
      let frames;
      try {
        frames = doc.querySelectorAll("iframe, frame");
      } catch (e) {
        frames = [];
      }
      for (let i = 0; i < frames.length; i++) {
        let child = null;
        try {
          child = frames[i].contentDocument;
        } catch (e) {
          child = null;
        }
        if (child) add(child);
      }
    }
    add(document);
    return docs;
  }

  function entryElement(entry) {
    return entry ? entry.passwordInput || entry.usernameInput || entry.usernameProxy || entry.passwordProxy || null : null;
  }

  function entryDocument(entry) {
    return nodeDocument(entryElement(entry)) || document;
  }

  function entryPathname(entry) {
    try {
      const view = entryDocument(entry).defaultView;
      return view && view.location ? view.location.pathname : location.pathname;
    } catch (e) {
      return location.pathname;
    }
  }

  function entryHref(entry) {
    try {
      const view = entryDocument(entry).defaultView;
      return view && view.location ? view.location.href : location.href;
    } catch (e) {
      return location.href;
    }
  }

  /** 把同源 iframe 内元素的 rect 换算到顶层视口坐标（浮层挂在顶层文档）。 */
  function rectInTopFrame(el) {
    if (!el || !el.isConnected) return null;
    let rect;
    try {
      rect = el.getBoundingClientRect();
    } catch (e) {
      return null;
    }
    if (!rect || rect.width < 2 || rect.height < 2) return null;
    let left = rect.left;
    let top = rect.top;
    let win = nodeWindow(el);
    let guard = 0;
    while (win && win !== window && guard < 8) {
      let frameEl = null;
      try {
        frameEl = win.frameElement;
      } catch (e) {
        frameEl = null;
      }
      if (!frameEl) break;
      const frameRect = frameEl.getBoundingClientRect();
      left += frameRect.left + (frameEl.clientLeft || 0);
      top += frameRect.top + (frameEl.clientTop || 0);
      win = nodeWindow(frameEl);
      guard += 1;
    }
    return { left: left, top: top, right: left + rect.width, bottom: top + rect.height, width: rect.width, height: rect.height };
  }

  /**
   * 旧式登录页常用 `<input id="password" style="display:none">` 保存值，
   * 同时用 `<input id="password_text">` 作为可见占位框。两输入通常共享父容器且后者的 id
   * 是前者加 `_text`；这里按同容器 id 配对，不跨表单/跨块猜测。
   */
  function pairedInputOf(input) {
    if (!input || !input.parentElement) return null;
    const id = String(input.id || "");
    if (!id) return null;
    const base = /_text$/i.test(id) ? id.slice(0, -5) : id;
    let list;
    try {
      list = input.parentElement.querySelectorAll("input");
    } catch (e) {
      return null;
    }
    for (let i = 0; i < list.length; i++) {
      const other = list[i];
      if (other === input) continue;
      const otherId = String(other.id || "");
      if (otherId === id + "_text" || otherId === base) return other;
    }
    return null;
  }

  function pairForInput(input) {
    if (!input) return { real: null, proxy: null };
    const other = pairedInputOf(input);
    if (!other) return { real: input, proxy: null };
    if (/_text$/i.test(String(input.id || ""))) return { real: other, proxy: input };
    return { real: input, proxy: other };
  }

  function makeEl(tag, css, text) {
    const el = document.createElement(tag);
    if (css) el.style.cssText = css;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  function displayName(name) {
    const s = String(name || "").trim();
    return s ? s : "（未填写用户名）";
  }

  function maskFor() {
    return "••••••••";
  }

  function initialOf(username) {
    const s = String(username || "").trim();
    if (!s) return "•";
    try {
      const first = Array.from(s)[0];
      return first ? first.toUpperCase() : "•";
    } catch (e) {
      return s.charAt(0).toUpperCase() || "•";
    }
  }

  function toastSafe(message, ok) {
    try {
      toast(message, ok);
    } catch (e) {
      // toast 不可用时忽略
    }
  }

  function hoverBg(el, hover, normal) {
    el.addEventListener("pointerenter", () => {
      if (el.disabled) return;
      el.style.background = hover;
    });
    el.addEventListener("pointerleave", () => {
      if (el.disabled) return;
      el.style.background = normal;
    });
    return el;
  }

  /* ───────────── 登录表单识别 ───────────── */

  function inputType(el) {
    return String(el.getAttribute("type") || "text").toLowerCase();
  }

  function isUsableInput(el) {
    if (!el || !el.isConnected) return false;
    if (el.disabled || el.readOnly) return false;
    let rect;
    try {
      rect = el.getBoundingClientRect();
    } catch (e) {
      return false;
    }
    if (!rect || rect.width < 2 || rect.height < 2) return false;
    try {
      const view = nodeWindow(el) || window;
      const cs = view.getComputedStyle(el);
      if (cs) {
        if (cs.visibility === "hidden" || cs.visibility === "collapse" || cs.display === "none") return false;
        if (cs.opacity !== "" && Number(cs.opacity) === 0) return false;
      }
    } catch (e) {
      // 拿不到样式时按 rect 判断
    }
    return true;
  }

  const USER_HINT = /(user(name)?|e-?mail|login|account|phone|mobile|tel|uname|nick(name)?|手机|手机号|邮箱|账号|帐号|账户|用户名|用户|电话)/i;
  const NON_USER_HINT = /(search|搜索|查询|captcha|验证码|verify|otp|one-?time|sms|code|token|password|密码|短信)/i;
  const LOGIN_LABEL = /(登\s*录|登\s*入|登\s*陆|log\s*in|sign\s*in|submit|提\s*交|确\s*定|下一步|continue|next)/i;
  // 只含"登录动作"语义的词（用于识别合并式「登录 / 注册」按钮）
  const LOGIN_ACTION_LABEL = /(登\s*录|登\s*入|登\s*陆|log\s*in|sign\s*in)/i;
  const SIGNUP_LABEL = /(注册|创建账号|创建账户|新建账号|sign\s*up|create\s*(an\s*)?account|reset\s*password|change\s*password|set\s*password|create\s*password|new\s*password|重置密码|设置密码|找回密码|忘记密码|修改密码|更改密码|创建密码)/i;
  const SECONDARY_CONTROL = /(remember|forgot|reset|register|sign\s*up|captcha|verify|refresh|show|hide|toggle|close|cancel|faq|download|记住|忘记|重置|注册|验证码|刷新|显示|隐藏|关闭|取消)/i;

  function passwordInputsIn(root) {
    let list;
    try {
      list = root.querySelectorAll('input[type="password" i]');
    } catch (e) {
      try {
        list = root.querySelectorAll("input");
      } catch (e2) {
        return [];
      }
    }
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (el.tagName === "INPUT" && inputType(el) === "password") out.push(el);
    }
    return out;
  }

  function scoreUsernameInput(el, passwordInput) {
    const type = inputType(el);
    if (
      type !== "text" && type !== "email" && type !== "tel" && type !== "number" && type !== ""
    ) {
      return -1;
    }
    if (!isUsableInput(el)) return -1;
    const ac = String(el.getAttribute("autocomplete") || "").toLowerCase();
    const acTokens = ac.split(/\s+/).filter(Boolean);
    if (acTokens.indexOf("one-time-code") >= 0) {
      return -1;
    }
    const name = String(el.getAttribute("name") || "");
    const id = String(el.id || "");
    const placeholder = String(el.getAttribute("placeholder") || "");
    const aria = String(el.getAttribute("aria-label") || "");
    const acText = acTokens.filter((t) => t !== "on" && t !== "off").join(" ");
    if (NON_USER_HINT.test(acText + " " + name + " " + id)) return -1;
    if (NON_USER_HINT.test(placeholder + " " + aria) && !USER_HINT.test(placeholder + " " + aria)) return -1;

    let score = 0;
    if (
      acTokens.indexOf("username") >= 0 ||
      acTokens.indexOf("email") >= 0 ||
      acTokens.indexOf("tel") >= 0 ||
      acTokens.indexOf("phone") >= 0
    ) {
      score += 6;
    }
    if (type === "email") score += 3;
    if (type === "tel") score += 2;
    if (USER_HINT.test(name) || USER_HINT.test(id)) score += 3;
    if (USER_HINT.test(placeholder) || USER_HINT.test(aria)) score += 2;
    // 真正会随表单提交的字段通常有 name；`foo_text` 往往只是可见占位框。
    if (name.trim()) score += 1;
    if (/_text$/i.test(id) && !name.trim()) score -= 2;
    try {
      if (el.compareDocumentPosition(passwordInput) & Node.DOCUMENT_POSITION_FOLLOWING) score += 1;
    } catch (e) {
      // ignore
    }
    // 与密码框在同一个近邻容器里（无 form 的 SPA 登录面板）加分，压过页面远处的搜索框
    const doc = nodeDocument(el);
    const root = doc && (doc.body || doc.documentElement);
    let p = passwordInput.parentElement;
    for (let depth = 0; p && depth < 4; depth++, p = p.parentElement) {
      if (p === root) break;
      try {
        if (p.contains(el)) {
          score += 2;
          break;
        }
      } catch (e) {
        break;
      }
    }
    return score;
  }

  function pickUsernameInput(passwordInput, scope) {
    let list;
    try {
      list = scope.querySelectorAll("input");
    } catch (e) {
      return null;
    }
    let best = null;
    let bestScore = 0;
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (el === passwordInput || el.tagName !== "INPUT") continue;
      const score = scoreUsernameInput(el, passwordInput);
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  function closestCommonBlock(passwordInput, el) {
    const doc = nodeDocument(passwordInput);
    const root = doc && (doc.body || doc.documentElement);
    let p = passwordInput && passwordInput.parentElement;
    for (let depth = 0; p && depth < 6; depth++, p = p.parentElement) {
      if (p === root) break;
      try {
        if (p.contains(el)) return p;
      } catch (e) {
        break;
      }
    }
    return null;
  }

  function submitLikeButton(btn, entry, inForm) {
    if (!btn || btn.disabled) return false;
    const tag = btn.tagName;
    let semanticSubmit = false;
    let buttonLike = false;
    if (tag === "INPUT") {
      const t = inputType(btn);
      semanticSubmit = t === "submit" || t === "image";
      buttonLike = t === "button";
      if (!semanticSubmit && !buttonLike) return false;
    } else if (tag === "BUTTON") {
      const btnType = String(btn.getAttribute("type") || "").toLowerCase();
      semanticSubmit = btnType === "submit" || (btnType === "" && inForm);
      buttonLike = btnType === "button";
      if (!semanticSubmit && !buttonLike) return false;
    } else if (tag === "A") {
      buttonLike = true;
    } else if (
      btn.getAttribute &&
      (btn.getAttribute("role") === "button" || btn.hasAttribute("onclick") || btn.hasAttribute("onmousedown"))
    ) {
      buttonLike = true;
    } else {
      return false;
    }
    if (semanticSubmit) return true;
    if (!buttonLike) return false;
    const label = [
      btn.getAttribute("aria-label"),
      btn.getAttribute("value"),
      btn.textContent,
      btn.getAttribute("title"),
      btn.getAttribute("id"),
      btn.getAttribute("name"),
      typeof btn.className === "string" ? btn.className : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (SECONDARY_CONTROL.test(label)) return false;
    if (LOGIN_LABEL.test(label)) return true;
    // 图片背景按钮 / 纯脚本按钮：同一表单内不能因无文字而漏掉真正的登录动作。
    if (tag === "A") return false;
    return Boolean(
      entry &&
      entry.passwordInput &&
      (inForm || closestCommonBlock(entry.passwordInput, btn)),
    );
  }

  function formLooksLikeSignup(anchorInput, form) {
    const scope = form || nodeDocument(anchorInput) || document;
    let btns;
    try {
      btns = scope.querySelectorAll('button, input[type="submit"], input[type="image"]');
    } catch (e) {
      return false;
    }
    for (let i = 0; i < btns.length; i++) {
      const b = btns[i];
      if (b.disabled) continue;
      const bt = String(b.getAttribute("type") || "").toLowerCase();
      if (b.tagName === "BUTTON") {
        if (!(bt === "submit" || (bt === "" && b.form === form))) continue;
      } else if (bt !== "submit" && bt !== "image") {
        continue;
      }
      try {
        if (b.getClientRects().length === 0) continue;
      } catch (e) {
        // ignore
      }
      if (!form && !closestCommonBlock(anchorInput, b)) continue;
      const txt = [b.getAttribute("value") || "", b.textContent || ""].join(" ").trim();
      // 合并式「登录 / 注册」按钮是登录页常见写法（如 LOFTER）：按钮同时含登录动作词时不当成注册表单，
      // 否则整个登录页会被跳过（既不提示填入也不提示保存）。
      if (SIGNUP_LABEL.test(txt) && !LOGIN_ACTION_LABEL.test(txt)) return true;
    }
    return false;
  }

  function findLoginEntries() {
    if (!document || !document.documentElement) return [];
    const entries = [];
    const docs = accessibleDocuments();
    for (let d = 0; d < docs.length; d++) {
      const doc = docs[d];
      const all = passwordInputsIn(doc);
      const visible = [];
      for (let i = 0; i < all.length; i++) {
        if (isUsableInput(all[i])) visible.push(all[i]);
      }
      for (let k = 0; k < visible.length; k++) {
        const pwd = visible[k];
        if (pwd.disabled || pwd.readOnly) continue;
        const form = pwd.form || null;
        // 同一文档/表单只允许一个可见密码框；多密码框 = 注册 / 改密 / 两步输入，跳过
        let sameScopeCount = 0;
        for (let m = 0; m < visible.length; m++) {
          if (form ? visible[m].form === form : !visible[m].form && nodeDocument(visible[m]) === doc) {
            sameScopeCount++;
          }
        }
        if (sameScopeCount !== 1) continue;
        if (formLooksLikeSignup(pwd, form)) continue;
        const passwordPair = pairForInput(pwd);
        const usernameRaw = pickUsernameInput(passwordPair.real, form || doc);
        const usernamePair = pairForInput(usernameRaw);
        entries.push({
          form: form,
          passwordInput: passwordPair.real,
          passwordProxy: passwordPair.proxy,
          usernameInput: usernamePair.real,
          usernameProxy: usernamePair.proxy,
        });
      }
    }
    return entries;
  }

  /** 登录失败后旧站点常重新显示「隐藏真实密码框 + 可见占位框」，用于避免误判登录成功。 */
  function hasHiddenLegacyLoginForm() {
    const docs = accessibleDocuments();
    for (let d = 0; d < docs.length; d++) {
      const all = passwordInputsIn(docs[d]);
      for (let i = 0; i < all.length; i++) {
        const pwd = all[i];
        if (isUsableInput(pwd)) continue;
        if (formLooksLikeSignup(pwd, pwd.form || null)) continue;
        const proxy = pairForInput(pwd).proxy;
        if (proxy && isUsableInput(proxy)) return true;
      }
    }
    return false;
  }

  function looksLikeUsernameField(el) {
    if (!el || el.tagName !== "INPUT" || !isUsableInput(el)) return false;
    const type = inputType(el);
    if (type !== "text" && type !== "email" && type !== "tel" && type !== "number" && type !== "") return false;
    const ac = String(el.getAttribute("autocomplete") || "").toLowerCase();
    const tokens = ac.split(/\s+/).filter(Boolean);
    if (tokens.indexOf("one-time-code") >= 0) return false;
    const name = String(el.getAttribute("name") || "");
    const id = String(el.id || "");
    const ph = String(el.getAttribute("placeholder") || "");
    const aria = String(el.getAttribute("aria-label") || "");
    const acText = tokens.filter((t) => t !== "on" && t !== "off").join(" ");
    if (NON_USER_HINT.test(acText + " " + name + " " + id)) return false;
    if (NON_USER_HINT.test(ph + " " + aria) && !USER_HINT.test(ph + " " + aria)) return false;
    return (
      tokens.some((t) => t === "username" || t === "email" || t === "tel" || t === "phone") ||
      type === "email" ||
      type === "tel" ||
      USER_HINT.test(name) ||
      USER_HINT.test(id) ||
      USER_HINT.test(ph) ||
      USER_HINT.test(aria)
    );
  }

  /**
   * 两步登录（Google / Microsoft 等）：第一步只有账号框和「下一步」。
   * 只在明确像账号输入且邻近登录/继续按钮时启用，避免把搜索框当账号框。
   */
  function findUsernameOnlyEntries() {
    if (!document || !document.documentElement) return [];
    const entries = [];
    const docs = accessibleDocuments();
    for (let d = 0; d < docs.length; d++) {
      const doc = docs[d];
      let inputs;
      try {
        inputs = doc.querySelectorAll("input");
      } catch (e) {
        continue;
      }
      const visiblePasswords = [];
      for (let i = 0; i < inputs.length; i++) {
        if (inputType(inputs[i]) === "password" && isUsableInput(inputs[i])) visiblePasswords.push(inputs[i]);
      }
      if (visiblePasswords.length) continue;
      const seenScopes = [];
      for (let i = 0; i < inputs.length; i++) {
        const input = inputs[i];
        if (!looksLikeUsernameField(input)) continue;
        const form = input.form || null;
        const scope = form || doc;
        if (seenScopes.indexOf(scope) >= 0) continue;
        if (formLooksLikeSignup(input, form)) continue;
        let button = null;
        let buttons = [];
        try {
          buttons = scope.querySelectorAll(
            'button, input[type="submit"], input[type="image"], input[type="button"], [role="button"], a, [onclick]',
          );
        } catch (e) {
          buttons = [];
        }
        for (let j = 0; j < buttons.length; j++) {
          const b = buttons[j];
          if (!b || b.disabled) continue;
          const inForm = !!(form && (form.contains(b) || b.form === form));
          if (!inForm && !closestCommonBlock(input, b)) continue;
          if (submitLikeButton(b, { usernameInput: input, passwordInput: null }, inForm)) {
            button = b;
            break;
          }
        }
        if (!button) continue;
        seenScopes.push(scope);
        entries.push({ form: form, passwordInput: null, usernameInput: input, usernameOnly: true });
      }
    }
    return entries;
  }

  function pickPrimaryLoginForm() {
    const entries = findLoginEntries();
    if (entries.length) {
      for (let i = 0; i < entries.length; i++) {
        if (entries[i].usernameInput) return entries[i];
      }
      return entries[0];
    }
    const usernameOnly = findUsernameOnlyEntries();
    return usernameOnly[0] || null;
  }

  function isLoginFieldTarget(target) {
    if (!target) return null;
    let entry = null;
    try {
      entry = pickPrimaryLoginForm();
    } catch (e) {
      entry = null;
    }
    if (!entry) return null;
    if (
      target === entry.usernameInput ||
      target === entry.passwordInput ||
      target === entry.usernameProxy ||
      target === entry.passwordProxy
    ) return entry;
    return null;
  }

  function loginEntryForButton(btn) {
    let entries;
    try {
      entries = findLoginEntries();
    } catch (e) {
      return null;
    }
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const inForm = !!(entry.form && (entry.form.contains(btn) || btn.form === entry.form));
      if ((inForm || closestCommonBlock(entry.passwordInput, btn)) && submitLikeButton(btn, entry, inForm)) {
        return entry;
      }
    }
    return null;
  }

  function entryKey(entry) {
    const form = entry && entry.form;
    const formSig = form ? [form.id, form.name, form.getAttribute("action") || ""].join(",") : "doc";
    const u = entry && entry.usernameInput
      ? [entry.usernameInput.id, entry.usernameInput.name, entry.usernameInput.getAttribute("autocomplete") || ""].join(",")
      : "";
    const p = entry && entry.passwordInput;
    return [
      entryPathname(entry),
      formSig,
      p ? p.id || p.name || "" : "",
      p ? p.getAttribute("autocomplete") || "" : "",
      u,
      entry && entry.usernameOnly ? "username-only" : "password",
    ].join("|");
  }

  function currentOfferKey(entry) {
    return entryKey(entry) + "#" + state.entries.map((e) => e.id).join(",");
  }

  /* ───────────── 主进程通道 ───────────── */

  function refreshEntries() {
    if (!canUseHere()) return Promise.resolve([]);
    return ipcRenderer
      .invoke(CRED.list, { url: location.href })
      .then((res) => {
        if (res && res.ok) {
          state.entries = Array.isArray(res.entries) ? res.entries : [];
          state.available = res.available !== false;
          state.listLoaded = true;
          if (state.lastFilled && !state.entries.some((e) => e.username === state.lastFilled.username)) {
            state.lastFilled = null;
          }
        }
        return state.entries;
      })
      .catch(() => state.entries);
  }

  function clearPendingMemory() {
    ipcRenderer.invoke(CRED.clear, {}).catch(() => {});
  }

  function captureAndArm(entry) {
    if (!canUseHere()) return;
    if (!entry || !entry.passwordInput || !entry.passwordInput.isConnected) return;
    const password = String(entry.passwordInput.value != null ? entry.passwordInput.value : "");
    if (!password || password.length > 4096) return;
    let username = entry.usernameInput
      ? String(entry.usernameInput.value != null ? entry.usernameInput.value : "").trim()
      : "";
    if (username.length > 320) username = username.slice(0, 320);
    // 刚用已保存的密码填入（或刚保存过）→ 同值再次登录无需重复询问
    if (state.lastFilled && state.lastFilled.username === username && state.lastFilled.password === password) return;
    const now = Date.now();
    const sig = username + "\u0000" + password;
    if (state.armed && state.armed.sig === sig && now - state.lastPutAt < 400) {
      state.armed.passwordInput = entry.passwordInput;
      state.armed.passwordProxy = entry.passwordProxy || null;
      return;
    }
    state.armed = {
      passwordInput: entry.passwordInput,
      passwordProxy: entry.passwordProxy || null,
      at: now,
      sig: sig,
      done: false,
      missingSince: 0,
    };
    state.lastPutAt = now;
    ipcRenderer.invoke(CRED.put, { username: username, password: password, url: entryHref(entry) }).catch(() => {});
  }

  /* ───────────── 面板 UI ───────────── */

  function ensureHost() {
    if (ui.host && ui.host.isConnected) return ui;
    if (!document || !document.documentElement) return null;
    const old = ui.host;
    if (old && old.parentNode) {
      try {
        old.parentNode.removeChild(old);
      } catch (e) {
        // ignore
      }
    }
    const host = document.createElement("loopsoar-vault-ui");
    host.setAttribute("data-loopsoar-vault", "1");
    host.style.cssText = [
      "all: initial !important",
      "display: block !important",
      "position: fixed !important",
      "inset: 0 !important",
      "width: auto !important",
      "height: auto !important",
      "margin: 0 !important",
      "padding: 0 !important",
      "border: 0 !important",
      "background: transparent !important",
      "pointer-events: none !important",
      "z-index: 2147483647 !important",
      "overflow: visible !important",
      "visibility: visible !important",
      "opacity: 1 !important",
      "transform: none !important",
      "contain: none !important",
    ].join(";");
    let root = null;
    try {
      root = host.attachShadow({ mode: "closed" });
    } catch (e) {
      root = null;
    }
    if (!root) return null;
    try {
      const style = document.createElement("style");
      style.textContent =
        ".vault-list::-webkit-scrollbar{width:8px}" +
        ".vault-list::-webkit-scrollbar-track{background:transparent}" +
        ".vault-list::-webkit-scrollbar-thumb{background:#5f6368;border-radius:999px;border:2px solid transparent;background-clip:padding-box}" +
        ".vault-list::-webkit-scrollbar-thumb:hover{background:#80868b;border:2px solid transparent;background-clip:padding-box}";
      root.appendChild(style);
    } catch (e) {
      // 样式非必需，滚动仍可依靠原生滚动条
    }
    try {
      document.documentElement.appendChild(host);
    } catch (e) {
      return null;
    }
    ui.host = host;
    ui.root = root;
    ui.panel = null;
    ui.mode = "";
    ui.key = "";
    ui.form = null;
    // 面板内的交互事件不冒泡回页面（页面 document/window 冒泡监听器收不到；页面 document 捕获监听器在 isFromUi 中被忽略）
    const stopTypes = [
      "keydown", "keyup", "keypress", "beforeinput", "input", "paste", "copy", "cut", "contextmenu",
      "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "wheel", "touchstart", "touchend",
    ];
    for (const type of stopTypes) {
      root.addEventListener(
        type,
        (ev) => {
          try {
            ev.stopPropagation();
          } catch (e) {
            // ignore
          }
        },
        false,
      );
    }
    // 面板内按 Esc：关闭提示卡片（保存卡片不响应 Esc，需要明确选择「以后再说」或「保存」）
    root.addEventListener(
      "keydown",
      (ev) => {
        if (ev.key === "Escape" || ev.key === "Esc") {
          if (ui.panel && (ui.mode === "fill" || ui.mode === "manage")) {
            try {
              ev.stopPropagation();
            } catch (e) {
              // ignore
            }
            dismissAutofill(250);
          }
        }
      },
      true,
    );
    return ui;
  }

  function isFromUi(ev) {
    if (!ui.host) return false;
    try {
      if (typeof ev.composedPath === "function") {
        const path = ev.composedPath();
        for (let i = 0; i < path.length; i++) {
          if (path[i] === ui.host) return true;
        }
      }
    } catch (e) {
      // ignore
    }
    return ev.target === ui.host;
  }

  function destroyPanel() {
    if (ui.panel && ui.panel.parentNode) {
      try {
        ui.panel.parentNode.removeChild(ui.panel);
      } catch (e) {
        // ignore
      }
    }
    ui.panel = null;
    ui.mode = "";
    ui.key = "";
    ui.form = null;
  }

  function closeTransientPanel() {
    if (ui.mode === "fill" || ui.mode === "manage") destroyPanel();
  }

  function dismissAutofill(suppressMs) {
    if (ui.mode !== "fill" && ui.mode !== "manage") return;
    const key = ui.key || state.autoOfferedKey || "";
    state.dismissedKey = key;
    state.autoOfferedKey = key;
    if (typeof suppressMs === "number" && suppressMs > 0) state.suppressOfferUntil = Date.now() + suppressMs;
    destroyPanel();
  }

  /** 登录填入卡片最多露三行（行高约 48px、间距 2px）；多余记录仅在卡片内部滚动。 */
  function vaultListMaxHeight(maxRows, reservedHeight) {
    let vh = 600;
    try {
      vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 600;
    } catch (e) {
      // 使用默认视口高度
    }
    const rowCap = Math.max(1, maxRows) * 48 + (Math.max(1, maxRows) - 1) * 2;
    return Math.max(48, Math.min(rowCap, Math.round(vh - reservedHeight)));
  }

  function makePanel() {
    const panel = makeEl("div", PANEL_BASE);
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "false");
    return panel;
  }

  function makeButton(text, kind, onClick) {
    const primary = kind === "primary";
    const danger = kind === "danger";
    const baseBg = primary ? "#8ab4f8" : "transparent";
    const color = primary ? "#0b1d3a" : danger ? "#f28b82" : "#8ab4f8";
    const css =
      "box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;min-height:30px;padding:5px 14px;margin:0;" +
      "border-radius:16px;border:0;appearance:none;-webkit-appearance:none;font-family:inherit;font-size:12px;font-weight:600;line-height:1.2;" +
      "cursor:pointer;white-space:nowrap;text-align:center;background:" + baseBg + ";color:" + color + ";";
    const btn = makeEl("button", css, text);
    btn.type = "button";
    btn.addEventListener("click", (ev) => {
      try {
        ev.stopPropagation();
        ev.preventDefault();
      } catch (e) {
        // ignore
      }
      onClick(ev);
    });
    btn.addEventListener("pointerenter", () => {
      if (btn.disabled) return;
      btn.style.background = primary ? "#a5c6fb" : danger ? "rgba(242,139,130,0.10)" : "rgba(138,180,248,0.10)";
    });
    btn.addEventListener("pointerleave", () => {
      if (btn.disabled) return;
      btn.style.background = baseBg;
    });
    return btn;
  }

  function makeLinkButton(text, onClick) {
    const link = makeEl(
      "button",
      "box-sizing:border-box;appearance:none;-webkit-appearance:none;border:0;background:transparent;color:#8ab4f8;font-family:inherit;" +
        "font-size:12px;font-weight:500;line-height:1.2;cursor:pointer;padding:4px 6px;border-radius:8px;margin:0;white-space:nowrap;text-align:right;",
      text,
    );
    link.type = "button";
    link.addEventListener("click", (ev) => {
      try {
        ev.stopPropagation();
        ev.preventDefault();
      } catch (e) {
        // ignore
      }
      onClick(ev);
    });
    link.addEventListener("pointerenter", () => {
      link.style.background = "rgba(138,180,248,0.10)";
    });
    link.addEventListener("pointerleave", () => {
      link.style.background = "transparent";
    });
    return link;
  }

  function buildHeader(onClose) {
    const header = makeEl("div", "display:flex;align-items:center;gap:8px;margin-bottom:8px;");
    const badge = makeEl(
      "span",
      "flex:0 0 auto;width:18px;height:18px;border-radius:50%;background:linear-gradient(135deg,#8ab4f8,#1a73e8);color:#0b1d3a;" +
        "font-size:11px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;line-height:1;text-align:center;",
      "L",
    );
    header.appendChild(badge);
    header.appendChild(
      makeEl(
        "span",
        "flex:1 1 auto;min-width:0;color:#9aa0a6;font-size:12px;font-weight:600;letter-spacing:0.2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
        "Loopsoar 密码管理",
      ),
    );
    if (typeof onClose === "function") {
      const close = makeEl(
        "button",
        "flex:0 0 auto;box-sizing:border-box;width:24px;height:24px;border-radius:50%;border:0;appearance:none;-webkit-appearance:none;background:transparent;" +
          "color:#9aa0a6;cursor:pointer;font-family:inherit;font-size:16px;line-height:24px;padding:0;margin:0;text-align:center;",
        "×",
      );
      close.type = "button";
      close.setAttribute("aria-label", "关闭");
      close.setAttribute("title", "关闭");
      close.addEventListener("click", (ev) => {
        try {
          ev.stopPropagation();
          ev.preventDefault();
        } catch (e) {
          // ignore
        }
        onClose();
      });
      close.addEventListener("pointerenter", () => {
        close.style.background = "#3c4043";
        close.style.color = "#e8eaed";
      });
      close.addEventListener("pointerleave", () => {
        close.style.background = "transparent";
        close.style.color = "#9aa0a6";
      });
      header.appendChild(close);
    }
    return header;
  }

  function buildEntryRow(meta, opts) {
    opts = opts || {};
    const row = makeEl(
      "div",
      "box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:7px 8px;border-radius:8px;background:transparent;",
    );
    const avatar = makeEl(
      "span",
      "flex:0 0 auto;width:28px;height:28px;border-radius:50%;background:#3c4043;color:#e8eaed;font-size:12px;font-weight:600;" +
        "display:inline-flex;align-items:center;justify-content:center;line-height:1;text-align:center;overflow:hidden;",
      initialOf(meta.username),
    );
    row.appendChild(avatar);
    const main = makeEl("div", "flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:1px;");
    const name = makeEl(
      "div",
      "color:#e8eaed;font-size:13px;font-weight:500;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
      displayName(meta.username),
    );
    if (meta.username) name.setAttribute("title", String(meta.username));
    const sub = makeEl(
      "div",
      "color:#9aa0a6;font-size:11px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
      opts.subText || "已保存的密码 " + maskFor(),
    );
    main.appendChild(name);
    main.appendChild(sub);
    row.appendChild(main);
    if (typeof opts.onPick === "function") {
      const pick = makeEl(
        "button",
        "flex:0 0 auto;box-sizing:border-box;appearance:none;-webkit-appearance:none;border:0;background:transparent;color:#8ab4f8;" +
          "font-family:inherit;font-size:12px;font-weight:600;line-height:1.2;cursor:pointer;padding:4px 8px;border-radius:10px;margin:0;white-space:nowrap;",
        "填入",
      );
      pick.type = "button";
      pick.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        opts.onPick();
      });
      pick.addEventListener("pointerenter", () => {
        pick.style.background = "rgba(138,180,248,0.12)";
      });
      pick.addEventListener("pointerleave", () => {
        pick.style.background = "transparent";
      });
      row.appendChild(pick);
      row.style.cursor = "pointer";
      row.setAttribute("role", "button");
      row.setAttribute("tabindex", "0");
      row.setAttribute("aria-label", "填入账号 " + displayName(meta.username) + " 的已保存密码");
      row.addEventListener("pointerenter", () => {
        row.style.background = "#35373b";
      });
      row.addEventListener("pointerleave", () => {
        row.style.background = "transparent";
      });
      row.addEventListener("click", (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        opts.onPick();
      });
      row.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " " || ev.key === "Spacebar") {
          ev.stopPropagation();
          ev.preventDefault();
          opts.onPick();
        }
      });
    }
    return row;
  }

  function anchorRectOf(entry) {
    if (!entry) return null;
    const candidates = [
      entry.usernameInput,
      entry.passwordInput,
      entry.usernameProxy,
      entry.passwordProxy,
    ];
    for (let i = 0; i < candidates.length; i++) {
      const rect = rectInTopFrame(candidates[i]);
      if (rect) return rect;
    }
    return null;
  }

  function visibleRectOf(el) {
    return rectInTopFrame(el);
  }

  function findSubmitButtonForEntry(entry) {
    const anchor = entry && (
      entry.passwordInput || entry.usernameInput || entry.passwordProxy || entry.usernameProxy
    );
    if (!anchor) return null;
    const form = entry.form;
    const scope = form || nodeDocument(anchor) || document;
    let list;
    try {
      list = scope.querySelectorAll(
        'button, input[type="submit"], input[type="image"], input[type="button"], [role="button"], a, [onclick]',
      );
    } catch (e) {
      return null;
    }
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!b || b.disabled) continue;
      const inForm = !!(form && (form.contains(b) || b.form === form));
      if (!inForm && !closestCommonBlock(anchor, b)) continue;
      if (!submitLikeButton(b, entry, inForm)) continue;
      return b;
    }
    return null;
  }

  function revealPairedInput(real, proxy) {
    if (!real || isUsableInput(real)) return;
    if (!proxy || !isUsableInput(proxy)) return;
    state.suppressOfferUntil = Date.now() + 1500;
    try {
      proxy.focus();
    } catch (e) {
      // 页面可能拒绝程序聚焦；后续仍尝试写入真实字段
    }
  }

  /** 登录块占位（用户名 + 密码 + 登录按钮的并集）：提示卡片要避开它，不能盖住正在操作的输入框和提交按钮。 */
  function blockRectOf(entry) {
    if (!entry) return null;
    const rects = [];
    const u = visibleRectOf(entry.usernameInput);
    const p = visibleRectOf(entry.passwordInput);
    if (u) rects.push(u);
    if (p) rects.push(p);
    const b = visibleRectOf(findSubmitButtonForEntry(entry));
    if (b) rects.push(b);
    if (!rects.length) return null;
    let left = Infinity;
    let top = Infinity;
    let right = -Infinity;
    let bottom = -Infinity;
    for (let i = 0; i < rects.length; i++) {
      left = Math.min(left, rects[i].left);
      top = Math.min(top, rects[i].top);
      right = Math.max(right, rects[i].right);
      bottom = Math.max(bottom, rects[i].bottom);
    }
    return { left: left, top: top, right: right, bottom: bottom, width: right - left, height: bottom - top };
  }

  function placePanel(panel, opts) {
    opts = opts || {};
    const vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1024;
    const vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 768;
    let width = opts.width || 352;
    if (width > vw - 16) width = Math.max(220, vw - 16);
    panel.style.width = Math.round(width) + "px";
    panel.style.maxWidth = "calc(100vw - 16px)";
    panel.style.visibility = "hidden";
    panel.style.left = "8px";
    panel.style.top = "8px";
    const rect = panel.getBoundingClientRect();
    const w = Math.min(Math.ceil(rect.width) || width, Math.max(200, vw - 16));
    const h = Math.ceil(rect.height) || 200;
    let left = 8;
    let top = 16;
    const GAP = 8;
    const fits = (l, t) => l >= GAP && t >= GAP && l + w <= vw - GAP && t + h <= vh - GAP;
    const a = opts.anchorRect || null;
    const block = opts.blockRect || null;
    let placed = false;
    if (block) {
      const ax = a ? Math.min(Math.max(a.left, block.left), Math.max(block.left, block.right - w)) : block.left;
      const ay = a ? a.top : block.top;
      // 依次尝试：登录块下方 → 上方 → 右侧 → 左侧；完整放下才算可用（绝不压住输入框/提交按钮）
      const candidates = [
        { l: ax, t: block.bottom + GAP },
        { l: ax, t: block.top - h - GAP },
        { l: block.right + GAP, t: ay },
        { l: block.left - w - GAP, t: ay },
      ];
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (fits(c.l, c.t)) {
          left = c.l;
          top = c.t;
          placed = true;
          break;
        }
      }
    }
    if (!placed && a) {
      const spaceBelow = vh - a.bottom - 16;
      const spaceAbove = a.top - 16;
      top = a.bottom + 6;
      if (spaceBelow < h && spaceAbove > spaceBelow) top = a.top - h - 8;
      left = a.left;
    } else if (!placed) {
      left = vw - w - 20;
    }
    if (!placed) {
      if (left < 8) left = 8;
      if (left + w > vw - 8) left = vw - w - 8;
      if (left < 8) left = 8;
      if (top < 8) top = 8;
      if (top + h > vh - 8) top = Math.max(8, vh - h - 8);
    }
    panel.style.left = Math.round(left) + "px";
    panel.style.top = Math.round(top) + "px";
    panel.style.visibility = "visible";
  }

  function setInputValue(input, value) {
    if (!input) return;
    let proto = null;
    const view = nodeWindow(input);
    try {
      if (view && view.HTMLTextAreaElement && input instanceof view.HTMLTextAreaElement) {
        proto = view.HTMLTextAreaElement.prototype;
      } else if (view && view.HTMLInputElement && input instanceof view.HTMLInputElement) {
        proto = view.HTMLInputElement.prototype;
      } else {
        proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      }
    } catch (e) {
      proto = null;
    }
    try {
      const desc = proto ? Object.getOwnPropertyDescriptor(proto, "value") : null;
      if (desc && typeof desc.set === "function") desc.set.call(input, value);
      else input.value = value;
    } catch (e) {
      try {
        input.value = value;
      } catch (e2) {
        // ignore
      }
    }
    try {
      const InputEventCtor = (view && view.InputEvent) || InputEvent;
      const ev = new InputEventCtor("input", {
        bubbles: true,
        cancelable: false,
        composed: true,
        inputType: "insertReplacementText",
        data: null,
      });
      input.dispatchEvent(ev);
    } catch (e) {
      try {
        const EventCtor = (view && view.Event) || Event;
        input.dispatchEvent(new EventCtor("input", { bubbles: true, composed: true }));
      } catch (e2) {
        // ignore
      }
    }
    try {
      const EventCtor = (view && view.Event) || Event;
      input.dispatchEvent(new EventCtor("change", { bubbles: true }));
    } catch (e) {
      // ignore
    }
  }

  /* ───────────── 保存提示 ───────────── */

  function dismissSavePrompt() {
    if (ui.mode === "save") destroyPanel();
    clearPendingMemory();
  }

  function siteLabelOf(rawUrl) {
    try {
      return new URL(rawUrl).host || location.host;
    } catch (e) {
      return location.host;
    }
  }

  function renderSavePrompt(panel, pending) {
    let saving = false;
    let saveBtn = null;
    panel.appendChild(buildHeader(() => dismissSavePrompt()));
    panel.appendChild(
      makeEl("div", "color:#e8eaed;font-size:16px;font-weight:600;line-height:1.35;margin:2px 0 4px;", "保存密码？"),
    );
    panel.appendChild(
      makeEl(
        "div",
        "color:#9aa0a6;font-size:12px;line-height:1.55;margin:0 0 10px;word-break:break-word;",
        "将账号密码加密保存在本机，下次访问 " + siteLabelOf(pending.origin || pending.url) + " 的登录界面时会提示直接填入。",
      ),
    );
    panel.appendChild(
      buildEntryRow(
        { username: pending.username },
        { subText: "密码 " + maskFor() + " · 加密保存在本机" },
      ),
    );
    const errEl = makeEl(
      "div",
      "display:none;color:#f28b82;font-size:12px;line-height:1.5;margin:8px 2px 0;word-break:break-word;",
    );
    errEl.setAttribute("role", "alert");
    panel.appendChild(errEl);
    const actions = makeEl("div", "display:flex;justify-content:flex-end;align-items:center;gap:6px;margin-top:12px;");
    const laterBtn = makeButton("以后再说", "text", () => {
      if (saving) return;
      dismissSavePrompt();
    });
    saveBtn = makeButton("保存", "primary", () => {
      if (saving) return;
      saving = true;
      saveBtn.disabled = true;
      saveBtn.style.opacity = "0.6";
      saveBtn.style.cursor = "default";
      saveBtn.textContent = "保存中…";
      errEl.style.display = "none";
      ipcRenderer
        .invoke(CRED.save, { url: pending.url, username: pending.username, password: pending.password })
        .then((res) => {
          if (res && res.ok) {
            state.lastFilled = { username: pending.username, password: pending.password };
            if (ui.mode === "save") destroyPanel();
            toastSafe("已加密保存到本机，下次可直接填入", true);
            refreshEntries();
          } else {
            saving = false;
            saveBtn.disabled = false;
            saveBtn.style.opacity = "1";
            saveBtn.style.cursor = "pointer";
            saveBtn.textContent = "保存";
            errEl.textContent = "保存失败：" + ((res && res.error) || "未知错误");
            errEl.style.display = "block";
          }
        })
        .catch((err) => {
          saving = false;
          saveBtn.disabled = false;
          saveBtn.style.opacity = "1";
          saveBtn.style.cursor = "pointer";
          saveBtn.textContent = "保存";
          errEl.textContent = "保存失败：" + (err && err.message ? err.message : String(err));
          errEl.style.display = "block";
        });
    });
    actions.appendChild(laterBtn);
    actions.appendChild(saveBtn);
    panel.appendChild(actions);
  }

  function showSavePrompt(pending) {
    if (!canUseHere()) return;
    if (!pending || typeof pending.password !== "string" || !pending.password) return;
    if (ui.mode === "save" && ui.panel) return;
    const host = ensureHost();
    if (!host) return;
    if (ui.panel) destroyPanel();
    const panel = makePanel();
    ui.panel = panel;
    ui.mode = "save";
    ui.key = "save";
    ui.form = null;
    renderSavePrompt(panel, pending);
    host.root.appendChild(panel);
    placePanel(panel, { width: 368 });
  }

  /* ───────────── 自动填充提示 ───────────── */

  function fillEntry(meta) {
    const openedForm = ui.form;
    let current = null;
    try {
      current = pickPrimaryLoginForm();
    } catch (e) {
      current = null;
    }
    // 两步登录的用户名页只填账号，不解密密码；进入密码页后再按完整表单填入。
    if (current && current.usernameOnly && current.usernameInput) {
      revealPairedInput(current.usernameInput, current.usernameProxy);
      setInputValue(current.usernameInput, meta && meta.username ? String(meta.username) : "");
      state.suppressOfferUntil = Date.now() + 1500;
      const key = currentOfferKey(current);
      state.dismissedKey = key;
      state.autoOfferedKey = key;
      if (ui.mode === "fill" || ui.mode === "manage") destroyPanel();
      try {
        current.usernameInput.focus({ preventScroll: true });
      } catch (e) {
        try {
          current.usernameInput.focus();
        } catch (e2) {
          // ignore
        }
      }
      toastSafe("已填入已保存的账号", true);
      return;
    }
    ipcRenderer
      .invoke(CRED.fill, { url: location.href, id: meta.id })
      .then((res) => {
        if (!res || !res.ok) {
          toastSafe("读取已保存的密码失败：" + ((res && res.error) || "未知错误"), false);
          return;
        }
        let cur = null;
        try {
          cur = pickPrimaryLoginForm();
        } catch (e) {
          cur = null;
        }
        if (openedForm && openedForm.passwordInput && openedForm.passwordInput.isConnected &&
            (!cur || !cur.passwordInput)) {
          cur = openedForm;
        }
        if (!cur) cur = openedForm;
        if (cur && cur.usernameOnly && cur.usernameInput) {
          revealPairedInput(cur.usernameInput, cur.usernameProxy);
          setInputValue(cur.usernameInput, res.username || "");
          state.suppressOfferUntil = Date.now() + 1500;
          if (ui.mode === "fill" || ui.mode === "manage") destroyPanel();
          toastSafe("已填入已保存的账号", true);
          return;
        }
        if (!cur || !cur.passwordInput || !cur.passwordInput.isConnected) {
          toastSafe("未找到登录表单，请刷新页面后重试", false);
          return;
        }
        const savedName = res.username || "";
        revealPairedInput(cur.usernameInput, cur.usernameProxy);
        revealPairedInput(cur.passwordInput, cur.passwordProxy);
        if (cur.usernameInput && savedName !== "") setInputValue(cur.usernameInput, savedName);
        setInputValue(cur.passwordInput, res.password || "");
        state.lastFilled = { username: savedName, password: res.password || "" };
        state.suppressOfferUntil = Date.now() + 1500;
        const key = currentOfferKey(cur);
        state.dismissedKey = key;
        state.autoOfferedKey = key;
        if (ui.mode === "fill" || ui.mode === "manage") destroyPanel();
        try {
          cur.passwordInput.focus({ preventScroll: true });
        } catch (e) {
          try {
            cur.passwordInput.focus();
          } catch (e2) {
            // ignore
          }
        }
        toastSafe("已填入已保存的账号密码", true);
      })
      .catch((err) => {
        toastSafe("读取已保存的密码失败：" + (err && err.message ? err.message : String(err)), false);
      });
  }

  function renderAutofill(panel) {
    panel.textContent = "";
    const usernameOnly = !!(ui.form && ui.form.usernameOnly);
    panel.appendChild(buildHeader(() => dismissAutofill(300)));
    panel.appendChild(
      makeEl(
        "div",
        "color:#e8eaed;font-size:14px;font-weight:600;line-height:1.4;margin:0 2px 6px;",
        usernameOnly ? "是否填入已保存的账号？" : "是否填入已保存的账号密码？",
      ),
    );
    if (!state.entries.length) {
      panel.appendChild(
        makeEl("div", "padding:14px 6px;color:#9aa0a6;font-size:12px;text-align:center;", "本站暂无已保存的账号密码"),
      );
      const foot0 = makeEl(
        "div",
        "display:flex;justify-content:flex-end;border-top:1px solid rgba(255,255,255,0.08);padding-top:8px;margin-top:2px;",
      );
      foot0.appendChild(makeButton("关闭", "text", () => dismissAutofill(300)));
      panel.appendChild(foot0);
      return;
    }
    const listBox = makeEl(
      "div",
      "display:flex;flex-direction:column;gap:2px;max-height:" + vaultListMaxHeight(3, 170) +
        "px;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#5f6368 transparent;" +
        "scrollbar-gutter:stable;margin:0 0 6px;padding-right:2px;",
    );
    listBox.className = "vault-list";
    listBox.setAttribute("aria-label", "已保存的账号");
    state.entries.forEach((meta) => {
      listBox.appendChild(buildEntryRow(meta, {
        onPick: () => fillEntry(meta),
        ...(usernameOnly ? { subText: "已保存的账号 · 下一步再填密码" } : {}),
      }));
    });
    panel.appendChild(listBox);
    const footer = makeEl(
      "div",
      "display:flex;align-items:center;justify-content:space-between;gap:8px;border-top:1px solid rgba(255,255,255,0.08);padding-top:8px;margin-top:2px;",
    );
    footer.appendChild(
      makeEl(
        "span",
        "flex:1 1 auto;min-width:0;color:#9aa0a6;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;",
        location.host,
      ),
    );
    footer.appendChild(makeLinkButton("管理已保存的密码", () => {
      if (!ui.panel || ui.mode !== "fill") return;
      ipcRenderer.invoke(CRED.openManager).then((res) => {
        if (res && res.ok) {
          dismissAutofill(300);
        } else {
          toastSafe("打开密码管理失败：" + ((res && res.error) || "未知错误"), false);
        }
      }).catch((err) => {
        toastSafe("打开密码管理失败：" + (err && err.message ? err.message : String(err)), false);
      });
    }));
    panel.appendChild(footer);
  }

  function openAutofillPanel(entry, key) {
    if (ui.mode === "save" && ui.panel) return;
    const host = ensureHost();
    if (!host) return;
    if (ui.panel) destroyPanel();
    const panel = makePanel();
    ui.panel = panel;
    ui.mode = "fill";
    ui.key = key || currentOfferKey(entry);
    ui.form = entry;
    renderAutofill(panel);
    host.root.appendChild(panel);
    placePanel(panel, { width: 352, anchorRect: anchorRectOf(entry), blockRect: blockRectOf(entry) });
  }

  function maybeOfferAutofill(force) {
    if (!canUseHere()) return;
    if (!state.entries.length) return;
    if (ui.mode === "save" && ui.panel) return;
    let entry = null;
    try {
      entry = pickPrimaryLoginForm();
    } catch (e) {
      entry = null;
    }
    if (!entry) return;
    const key = currentOfferKey(entry);
    if (!force) {
      if (key === state.autoOfferedKey || key === state.dismissedKey) return;
    }
    if (ui.mode === "manage" && ui.panel) return;
    state.autoOfferedKey = key;
    if (ui.panel && ui.mode === "fill" && ui.key === key) {
      ui.form = entry;
      queueReposition();
      return;
    }
    openAutofillPanel(entry, key);
  }

  /* ───────────── 滚动 / 尺寸变化跟随 ───────────── */

  let repositionQueued = false;
  function queueReposition() {
    if (repositionQueued) return;
    repositionQueued = true;
    const run = () => {
      repositionQueued = false;
      try {
        if (!ui.panel) return;
        if (ui.mode === "save") {
          placePanel(ui.panel, { width: 368 });
          return;
        }
        if (ui.mode !== "fill" && ui.mode !== "manage") return;
        const rect = anchorRectOf(ui.form);
        if (!rect) {
          dismissAutofill(0);
          return;
        }
        const vw = window.innerWidth || 1024;
        const vh = window.innerHeight || 768;
        if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) {
          dismissAutofill(0);
          return;
        }
        placePanel(ui.panel, {
          width: ui.mode === "manage" ? 384 : 352,
          anchorRect: rect,
          blockRect: blockRectOf(ui.form),
        });
      } catch (e) {
        // ignore
      }
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 32);
  }

  /* ───────────── 提交捕获 / 路由变化 / 轮询 ───────────── */

  function scheduleAutoOffer(delay) {
    if (offerTimer) return;
    offerTimer = setTimeout(() => {
      offerTimer = null;
      try {
        maybeOfferAutofill(false);
      } catch (e) {
        // ignore
      }
    }, typeof delay === "number" ? delay : 350);
  }
  let offerTimer = null;

  function onPointerDown(ev) {
    if (!ui.panel) return;
    if (isFromUi(ev)) return;
    if (ui.mode !== "fill" && ui.mode !== "manage") return;
    const fieldEntry = isLoginFieldTarget(ev.target);
    if (fieldEntry) return;
    dismissAutofill(200);
  }

  function onFocusIn(ev) {
    if (!canUseHere() || !ev.isTrusted) return;
    if (isFromUi(ev)) return;
    if (ui.mode === "save" && ui.panel) return;
    if (Date.now() < state.suppressOfferUntil) return;
    const entry = isLoginFieldTarget(ev.target);
    if (!entry) return;
    if (!state.listLoaded) {
      refreshEntries().then(() => scheduleAutoOffer(0));
      return;
    }
    maybeOfferAutofill(true);
  }

  function onClick(ev) {
    if (!canUseHere()) return;
    if (isFromUi(ev)) return;
    const target = ev.target;
    // A) 点击登录输入框 → 主动弹出已保存账号提示（再次点击已聚焦的输入框也能弹）
    if (ev.isTrusted && Date.now() >= state.suppressOfferUntil) {
      const fieldEntry = isLoginFieldTarget(target);
      if (fieldEntry && !(ui.mode === "save" && ui.panel)) {
        if (!state.listLoaded) refreshEntries().then(() => scheduleAutoOffer(0));
        else if (state.entries.length) maybeOfferAutofill(true);
      }
    }
    // B) 登录提交按钮 → 截取本次输入的账号密码为待保存快照
    if (!ev.isTrusted) return;
    const btn =
      target && typeof target.closest === "function"
        ? target.closest(
            'button, input[type="submit"], input[type="image"], input[type="button"], [role="button"], a, [onclick]',
          )
        : null;
    if (!btn) return;
    const entry = loginEntryForButton(btn);
    if (entry) captureAndArm(entry);
  }

  function onKeyDown(ev) {
    if (isFromUi(ev)) return;
    if (!ev.isTrusted) return;
    if (ev.key === "Escape" || ev.key === "Esc") {
      if (ui.panel && (ui.mode === "fill" || ui.mode === "manage")) dismissAutofill(250);
      return;
    }
    if (ev.key === "Enter" || ev.keyCode === 13) {
      if (ev.isComposing || ev.keyCode === 229) return;
      const entry = isLoginFieldTarget(ev.target);
      if (entry) captureAndArm(entry);
    }
  }

  function onSubmit(ev) {
    if (isFromUi(ev) || !ev.isTrusted) return;
    const form = ev.target;
    if (!form || !form.tagName || form.tagName !== "FORM") return;
    let entries;
    try {
      entries = findLoginEntries();
    } catch (e) {
      return;
    }
    for (let i = 0; i < entries.length; i++) {
      if (entries[i].form === form) {
        captureAndArm(entries[i]);
        return;
      }
    }
  }

  const boundDocuments = new WeakSet();
  const observedDocuments = new WeakSet();
  const boundFrames = new WeakSet();

  function observeDocument(doc) {
    try {
      if (!doc || !doc.documentElement || observedDocuments.has(doc)) return;
      if (typeof MutationObserver !== "function") return;
      observedDocuments.add(doc);
      const obs = new MutationObserver(() => {
        syncCredentialSurfaces();
        if (ui.mode === "save" && ui.panel) return;
        scheduleAutoOffer(ui.mode === "fill" || ui.mode === "manage" ? 250 : 350);
      });
      obs.observe(doc.documentElement, { childList: true, subtree: true });
    } catch (e) {
      // 跨域或已销毁文档：跳过
    }
  }

  function bindFrameLoads(doc) {
    let frames;
    try {
      frames = doc.querySelectorAll("iframe, frame");
    } catch (e) {
      return;
    }
    for (let i = 0; i < frames.length; i++) {
      const frame = frames[i];
      if (!frame || boundFrames.has(frame)) continue;
      boundFrames.add(frame);
      frame.addEventListener("load", () => {
        syncCredentialSurfaces();
        if (!(ui.mode === "save" && ui.panel)) {
          state.autoOfferedKey = "";
          state.dismissedKey = "";
        }
        if (!state.listLoaded) refreshEntries().then(() => scheduleAutoOffer(50));
        else scheduleAutoOffer(50);
      });
    }
  }

  function bindDocument(doc) {
    if (!doc || boundDocuments.has(doc)) return;
    boundDocuments.add(doc);
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("focusin", onFocusIn, true);
    doc.addEventListener("click", onClick, true);
    doc.addEventListener("keydown", onKeyDown, true);
    doc.addEventListener("submit", onSubmit, true);
    doc.addEventListener("scroll", queueReposition, true);
    try {
      const view = doc.defaultView;
      if (view) view.addEventListener("resize", queueReposition, true);
    } catch (e) {
      // ignore
    }
    observeDocument(doc);
  }

  function syncCredentialSurfaces() {
    const docs = accessibleDocuments();
    for (let i = 0; i < docs.length; i++) {
      bindDocument(docs[i]);
      bindFrameLoads(docs[i]);
    }
    return docs;
  }

  function tick() {
    try {
      if (!canUseHere()) return;
      syncCredentialSurfaces();
      const now = Date.now();
      const a = state.armed;
      if (a && !a.done) {
        const elapsed = now - a.at;
        if (elapsed > 700) {
          const pwd = a.passwordInput;
          const pwdVisible = !!(pwd && pwd.isConnected && isUsableInput(pwd));
          if (pwdVisible) {
            a.missingSince = 0;
            if (elapsed > 60000) {
              a.done = true;
              state.armed = null;
              clearPendingMemory();
            }
          } else {
            let formStill = null;
            try {
              formStill = pickPrimaryLoginForm();
            } catch (e) {
              formStill = null;
            }
            if (!formStill && hasHiddenLegacyLoginForm()) formStill = true;
            if (formStill) {
              a.missingSince = 0;
              if (elapsed > 20000) {
                // 表单被重渲染后仍停留登录界面（多半是登录失败）→ 丢弃本次待保存，避免保存错误密码
                a.done = true;
                state.armed = null;
                clearPendingMemory();
              }
            } else if (!a.missingSince) {
              // 导航/重渲染存在空白窗口：等登录界面连续消失一段时间再确认成功。
              a.missingSince = now;
            } else if (now - a.missingSince >= 1500) {
              // SPA 登录成功：密码框与登录界面持续消失 → 取走待保存快照并询问
              a.done = true;
              state.armed = null;
              ipcRenderer
                .invoke(CRED.take, { url: location.href, referrer: document.referrer || "" })
                .then((res) => {
                  if (res && res.ok && res.pending) showSavePrompt(res.pending);
                })
                .catch(() => {});
            }
          }
        }
      }
      if (location.href !== state.lastHref) {
        state.lastHref = location.href;
        state.autoOfferedKey = "";
        state.dismissedKey = "";
        closeTransientPanel();
        scheduleAutoOffer(350);
      }
      if (ui.panel && (ui.mode === "fill" || ui.mode === "manage")) {
        if (!ui.form || !anchorRectOf(ui.form)) dismissAutofill(0);
      }
      if (ui.mode === "save" && ui.panel) {
        let loginReturned = false;
        try {
          loginReturned = Boolean(pickPrimaryLoginForm() || hasHiddenLegacyLoginForm());
        } catch (e) {
          loginReturned = false;
        }
        if (loginReturned) {
          destroyPanel();
          clearPendingMemory();
        }
      }
    } catch (e) {
      // 轮询异常不影响页面
    }
  }

  function startObserver() {
    syncCredentialSurfaces();
  }

  function waitForLoginForm(timeoutMs) {
    return new Promise((resolve) => {
      const started = Date.now();
      const check = () => {
        let entry = null;
        try {
          entry = pickPrimaryLoginForm();
        } catch (e) {
          entry = null;
        }
        if (entry) {
          resolve(entry);
          return;
        }
        if (Date.now() - started >= timeoutMs) {
          resolve(null);
          return;
        }
        setTimeout(check, 250);
      };
      check();
    });
  }

  function bootstrap() {
    if (!canUseHere()) return;
    syncCredentialSurfaces();
    state.lastHref = location.href;
    refreshEntries().then(() => {
      if (!canUseHere()) return;
      waitForLoginForm(1500).then((entry) => {
        if (entry) {
          // 新文档里仍有登录表单：上一次提交没有成功（或尚未完成）→ 丢弃残留的待保存快照，避免之后误弹
          clearPendingMemory();
          maybeOfferAutofill(false);
          return;
        }
        ipcRenderer
          .invoke(CRED.take, { url: location.href, referrer: document.referrer || "" })
          .then((res) => {
            if (res && res.ok && res.pending) showSavePrompt(res.pending);
            else maybeOfferAutofill(false);
          })
          .catch(() => {});
      });
    });
    startObserver();
    setInterval(tick, 600);
  }

  syncCredentialSurfaces();
  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        try {
          bootstrap();
        } catch (e) {
          // ignore
        }
      },
      { once: true },
    );
  } else {
    try {
      bootstrap();
    } catch (e) {
      // ignore
    }
  }
})();

/* ───────────────────────── 网页翻译页面桥 ─────────────────────────
 * 仅在隔离 preload 中运行，向页面主世界暴露无副作用的翻译适配器：
 *   detect() / prepare(mode) / apply(entries, mode) / restore()
 * 所有正文只在页面 DOM ↔ 主进程之间传递，不写入任何存储。 */
(function installPageTranslator() {
  const LETTER_RE = /\p{L}/u;
  const SKIP_SELECTOR = "script,style,noscript,textarea,input,select,option,code,pre,kbd,samp,svg,canvas,math,[contenteditable=''],[contenteditable='true'],[translate='no'],.notranslate";
  const STOPWORDS = {
    en: "the and is are to of in that for with this you on as be it or from at by not have was will can we your their has were but they which when what how more about".split(" "),
    es: "el la los las de que y en un una es por para con del se al lo como mas pero sus le ya o este esta entre cuando sin sobre tambien hay ser".split(" "),
    fr: "le la les de des du un une et est en que qui dans pour pas par plus au aux avec ce cette sur se ne ou comme mais nous vous ils leur sont".split(" "),
    de: "der die das und ist in den dem zu von mit sich nicht auf des fur im ein eine als auch es werden aus er sie wir bei einem einer noch nach wie uber wenn".split(" "),
    it: "il lo la di che e un una per non con del al come piu ma anche sei sono suo sua nel alla questo questa essere".split(" "),
    pt: "o a os as de que e do da em um uma para com nao por mais como mas foi ao seu sua sobre tambem quando esta entre sem ser".split(" "),
    nl: "de het een en van in is dat op te zijn voor met niet aan er ook als bij maar om door over tot uit naar dan".split(" "),
    id: "dan yang di ke dari untuk dengan pada ini itu tidak akan dalam adalah sebagai atau oleh karena sudah bisa ada dia mereka kami".split(" "),
    tr: "ve bir bu da de icin ile olarak daha cok gibi ne var yok olan ama her mi mu ya sonra kadar ise".split(" "),
    vi: "va la co khong duoc cho nhung nay trong voi de cac mot nguoi den tai the cua da dang".split(" "),
  };
  const WORD_SETS = {};
  for (const lang of Object.keys(STOPWORDS)) WORD_SETS[lang] = new Set(STOPWORDS[lang]);

  function countMatches(text, regex) {
    const found = text.match(regex);
    return found ? found.length : 0;
  }

  function normalizeText(raw) {
    const lead = (raw.match(/^\s*/) || [""])[0];
    const trail = (raw.match(/\s*$/) || [""])[0];
    const core = raw.slice(lead.length, raw.length - trail.length).replace(/\s+/g, " ").trim();
    return { lead, trail, core };
  }

  function meaningful(text) {
    return typeof text === "string" && text.length >= 1 && text.length <= 8000 && LETTER_RE.test(text) &&
      !/^(?:https?:\/\/|www\.)\S+$/i.test(text) && !/^[\w.+-]+@[\w.-]+$/.test(text);
  }

  /** 纯函数语言识别：按文字系统优先判中日韩/俄/阿等，拉丁语系用停用词评分。 */
  function detectLanguageFromText(input, targetLanguage) {
    const text = String(input || "").slice(0, 30000);
    const han = countMatches(text, /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g);
    const kana = countMatches(text, /[\u3040-\u30ff\u31f0-\u31ff]/g);
    const hangul = countMatches(text, /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/g);
    const cyrillic = countMatches(text, /[\u0400-\u04ff]/g);
    const arabic = countMatches(text, /[\u0600-\u06ff\u0750-\u077f]/g);
    const thai = countMatches(text, /[\u0e00-\u0e7f]/g);
    const devanagari = countMatches(text, /[\u0900-\u097f]/g);
    const greek = countMatches(text, /[\u0370-\u03ff]/g);
    const hebrew = countMatches(text, /[\u0590-\u05ff]/g);
    const allLetters = countMatches(text, /\p{L}/gu);
    if (allLetters < 8) return { language: "und", confidence: 0, isForeign: false, sampleLength: allLetters };
    const target = String(targetLanguage || "zh-CN").split("-")[0].toLowerCase();
    let language = "en";
    let confidence = 0.5;
    const cjk = han + kana;
    if (cjk / allLetters > 0.2) {
      if (kana > 0 && kana / cjk > 0.1) { language = "ja"; confidence = 0.72 + Math.min(0.25, kana / cjk); }
      else { language = "zh"; confidence = 0.72 + Math.min(0.25, cjk / allLetters); }
    } else if (hangul / allLetters > 0.12 || (hangul > 20 && hangul / (hangul + han || 1) > 0.25)) {
      language = "ko"; confidence = 0.8;
    } else if (cyrillic / allLetters > 0.3) { language = "ru"; confidence = 0.8; }
    else if (arabic / allLetters > 0.3) { language = "ar"; confidence = 0.8; }
    else if (thai / allLetters > 0.3) { language = "th"; confidence = 0.8; }
    else if (devanagari / allLetters > 0.3) { language = "hi"; confidence = 0.8; }
    else if (greek / allLetters > 0.3) { language = "el"; confidence = 0.8; }
    else if (hebrew / allLetters > 0.3) { language = "he"; confidence = 0.8; }
    else {
      const folded = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
      const tokens = folded.match(/[a-z]+/g) || [];
      if (tokens.length >= 4) {
        let best = 0;
        let total = 0;
        for (const lang of Object.keys(WORD_SETS)) {
          let hits = 0;
          for (const token of tokens) if (WORD_SETS[lang].has(token)) hits += 1;
          total += hits;
          if (hits > best) { best = hits; language = lang; }
        }
        confidence = Math.max(0.35, Math.min(0.96, best / Math.max(4, tokens.length * 0.55)));
        if (best < 3 && language !== "en") { language = "en"; confidence = 0.42; }
        if (total === 0) { language = "en"; confidence = 0.4; }
      }
    }
    const base = language === "zh" ? "zh" : language;
    return { language, confidence: Math.round(Math.min(1, Math.max(0, confidence)) * 100) / 100, isForeign: base !== target, sampleLength: allLetters };
  }

  function pageTextSample() {
    let sample = "";
    try { sample = document.body ? document.body.innerText || "" : ""; } catch { sample = ""; }
    if (sample.replace(/\s+/g, "").length < 30) {
      const extras = [];
      try {
        for (const el of document.querySelectorAll("[placeholder],[aria-label],[alt]")) {
          for (const attr of ["placeholder", "aria-label", "alt"]) {
            const value = el.getAttribute(attr);
            if (value) extras.push(value);
          }
        }
      } catch { /* ignore */ }
      sample += " " + extras.join(" ");
    }
    return sample.replace(/\s+/g, " ").trim();
  }

  const MAX_TRANSLATION_RECORDS = 1600;
  const MAX_TRANSLATION_NODES = 30000;
  const ATTR_NAMES = ["placeholder", "aria-label", "title", "alt"];
  // 每次文档加载生成新的标识；主进程用它拒绝来自已刷新旧文档的检测结果和译文。
  const translationDocumentId = (() => {
    try {
      if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    } catch { /* 无 Web Crypto 时退回本地随机标识 */ }
    return `doc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  })();
  let state = { records: [], mode: "bilingual", active: false, target: "zh-CN" };

  /**
   * 只生成文本值：仅译文直接替换；双语保留同一节点的原文并在其后追加译文。
   * 不改动节点结构、内联样式、类名或布局，原元素上的事件/框架引用保持原样。
   */
  function formatTranslatedText(raw, translation, mode) {
    const normalized = normalizeText(raw);
    const translated = String(translation || "").trim();
    if (!translated) return raw;
    if (mode === "translated") return `${normalized.lead}${translated}${normalized.trail}`;
    const original = raw.slice(normalized.lead.length, raw.length - normalized.trail.length);
    return `${normalized.lead}${original} · ${translated}${normalized.trail}`;
  }

  function restoreRecord(rec) {
    if (!rec || rec.rendered === undefined) return false;
    try {
      if (rec.kind === "text") {
        if (!rec.node || rec.node.nodeValue !== rec.rendered) return false;
        rec.node.nodeValue = rec.raw;
        rec.rendered = undefined;
        return true;
      }
      if (rec.kind === "attr") {
        if (!rec.el || rec.el.getAttribute(rec.attr) !== rec.rendered) return false;
        rec.el.setAttribute(rec.attr, rec.raw);
        rec.rendered = undefined;
        return true;
      }
      if (rec.kind === "title") {
        if (document.title !== rec.rendered) return false;
        document.title = rec.raw;
        rec.rendered = undefined;
        return true;
      }
    } catch { /* 页面节点可能已被 SPA 移除或改写 */ }
    return false;
  }

  function restoreAll() {
    let restored = 0;
    for (const rec of state.records) {
      if (restoreRecord(rec)) restored += 1;
    }
    state = { records: [], mode: state.mode, active: false, target: state.target };
    return restored;
  }

  function collectRecords() {
    const records = [];
    const addText = (node) => {
      if (records.length >= MAX_TRANSLATION_RECORDS) return;
      const raw = node.nodeValue || "";
      const normalized = normalizeText(raw);
      if (!meaningful(normalized.core)) return;
      const parent = node.parentElement;
      if (!parent || parent.isContentEditable) return;
      try {
        if (!node.isConnected || parent.closest(SKIP_SELECTOR)) return;
        if (parent.getClientRects().length === 0) return;
        records.push({
          kind: "text", node, raw, original: normalized.core,
          translation: null, rendered: undefined,
        });
      } catch { /* ignore */ }
    };
    try {
      const walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      let visited = 0;
      while (node && visited < MAX_TRANSLATION_NODES && records.length < MAX_TRANSLATION_RECORDS) {
        addText(node);
        visited += 1;
        node = walker.nextNode();
      }
    } catch { /* ignore */ }
    const attrEls = document.querySelectorAll("[placeholder],[aria-label],[title],[alt]");
    for (const el of attrEls) {
      if (records.length >= MAX_TRANSLATION_RECORDS) break;
      try {
        // 表单控件自身的文本不翻译，但 placeholder / aria-label 是用户可见的界面文案。
        // closest 会命中元素自身，因此只对表单控件的直接属性放行；其祖先仍受 notranslate 等约束。
        const excluded = el.closest(SKIP_SELECTOR);
        const formControl = el.matches("input,textarea,select,option");
        if ((excluded && !(formControl && excluded === el)) || el.getClientRects().length === 0) continue;
        for (const attr of ATTR_NAMES) {
          if (records.length >= MAX_TRANSLATION_RECORDS) break;
          if (!el.hasAttribute(attr)) continue;
          const raw = el.getAttribute(attr) || "";
          const normalized = normalizeText(raw);
          if (!meaningful(normalized.core) || normalized.core.length > 500) continue;
          records.push({
            kind: "attr", el, attr, raw, original: normalized.core,
            translation: null, rendered: undefined,
          });
        }
      } catch { /* ignore */ }
    }
    const rawTitle = document.title || "";
    const title = normalizeText(rawTitle);
    if (meaningful(title.core) && title.core.length <= 500 && records.length < MAX_TRANSLATION_RECORDS) {
      records.push({ kind: "title", raw: rawTitle, original: title.core, translation: null, rendered: undefined });
    }
    return records;
  }

  function detectionForSample(sample, target) {
    const result = detectLanguageFromText(sample, target);
    return { ...result, ...(document.title ? { title: document.title.slice(0, 300) } : {}) };
  }

  /** 原地改写文本值；不插入/移动/删除节点，也不触碰任何 style/class。 */
  function renderRecord(rec) {
    if (!rec || typeof rec.translation !== "string") return false;
    const translated = rec.translation.trim();
    if (!translated) return false;
    try {
      if (rec.kind === "text") {
        if (!rec.node || !rec.node.isConnected) return false;
        const current = rec.node.nodeValue || "";
        if (current !== rec.raw && current !== rec.rendered) return false;
        const next = formatTranslatedText(rec.raw, translated, state.mode);
        rec.node.nodeValue = next;
        rec.rendered = next;
        return true;
      }
      if (rec.kind === "attr") {
        if (!rec.el || !rec.el.isConnected) return false;
        const current = rec.el.getAttribute(rec.attr);
        if (current !== rec.raw && current !== rec.rendered) return false;
        rec.el.setAttribute(rec.attr, translated);
        rec.rendered = translated;
        return true;
      }
      if (rec.kind === "title") {
        const current = document.title;
        if (current !== rec.raw && current !== rec.rendered) return false;
        document.title = translated;
        rec.rendered = translated;
        return true;
      }
    } catch { /* 节点失效 */ }
    return false;
  }

  const emptyDetection = () => ({ language: "und", confidence: 0, isForeign: false, sampleLength: 0 });
  const runtime = {
    detect(targetLanguage) {
      try { return { ...detectionForSample(pageTextSample(), targetLanguage || "zh-CN"), documentId: translationDocumentId }; } catch { return { ...emptyDetection(), documentId: translationDocumentId }; }
    },
    prepare(displayMode, targetLanguage) {
      try {
        const mode = displayMode === "translated" ? "translated" : "bilingual";
        const target = targetLanguage || "zh-CN";
        const resume = state.active && state.target === target && state.records.length > 0;
        if (!resume) {
          restoreAll();
          state.mode = mode;
          state.target = target;
          const collected = collectRecords();
          state.records = collected;
          state.active = true;
          const detected = detectionForSample(collected.map((rec) => rec.original).join(" ").slice(0, 30000) || pageTextSample(), target);
          return {
            documentId: translationDocumentId,
            detection: detected,
            segments: collected.map((rec, id) => ({ id, text: rec.original })),
            total: collected.length,
            translated: 0,
          };
        }
        state.mode = mode;
        const segments = [];
        let translated = 0;
        state.records.forEach((rec, id) => {
          if (typeof rec.translation === "string" && renderRecord(rec)) {
            translated += 1;
          } else {
            rec.translation = null;
            segments.push({ id, text: rec.original });
          }
        });
        const sample = state.records.map((rec) => rec.original).join(" ").slice(0, 30000) || pageTextSample();
        return { documentId: translationDocumentId, detection: detectionForSample(sample, target), segments, total: state.records.length, translated };
      } catch (error) {
        return { __error: String((error && error.message) || error) };
      }
    },
    apply(entries, displayMode) {
      const nextMode = displayMode === "translated" || displayMode === "bilingual" ? displayMode : null;
      const modeChanged = Boolean(nextMode && nextMode !== state.mode);
      if (nextMode) state.mode = nextMode;
      let applied = 0;
      const updated = new Set();
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          if (!entry || !Number.isInteger(entry.id) || typeof entry.text !== "string" || !entry.text.trim()) continue;
          const rec = state.records[entry.id];
          if (!rec) continue;
          const previous = rec.translation;
          rec.translation = entry.text;
          if (renderRecord(rec)) {
            updated.add(rec);
            applied += 1;
          } else {
            rec.translation = previous;
          }
        }
      }
      // 切换双语/仅译文时原地重写已有译文，不重新请求模型、不丢失滚动位置。
      if (modeChanged) {
        for (const rec of state.records) {
          if (!updated.has(rec) && typeof rec.translation === "string") renderRecord(rec);
        }
      }
      return { documentId: translationDocumentId, applied, translated: state.records.filter((rec) => typeof rec.translation === "string").length };
    },
    restore() {
      return { documentId: translationDocumentId, restored: restoreAll() };
    },
    status() {
      return { documentId: translationDocumentId, active: state.active, mode: state.mode, total: state.records.length, translated: state.records.filter((rec) => typeof rec.translation === "string").length };
    },
  };
  try {
    const electron = require("electron");
    if (electron && electron.contextBridge && typeof electron.contextBridge.exposeInMainWorld === "function") {
      electron.contextBridge.exposeInMainWorld("__loopsoarTranslate", {
        detect: (targetLanguage) => runtime.detect(targetLanguage),
        prepare: (displayMode, targetLanguage) => runtime.prepare(displayMode, targetLanguage),
        apply: (entries, displayMode) => runtime.apply(entries, displayMode),
        restore: () => runtime.restore(),
        status: () => runtime.status(),
      });
    }
  } catch { /* 非 Electron 或页面禁止暴露时静默跳过 */ }

  if (typeof module !== "undefined" && module.exports) {
    Object.assign(module.exports, { detectLanguageFromText, normalizeText, meaningful, formatTranslatedText });
  }
})();
