import type { BrowserSnapshot } from "../../browserAdapter/types.js";
import type { MaskRect } from "./mask.js";

export interface SafeFocusInfo {
  readonly tag: string;
  readonly type: string;
  readonly role: string;
  readonly label: string;
  readonly editable: boolean;
  readonly multiline: boolean;
}

export interface ScreenSemanticsInfo {
  readonly rects: readonly MaskRect[];
  readonly selectValues: readonly string[];
  readonly focus?: SafeFocusInfo;
  readonly complete: boolean;
}

const MAX_RECTS = 200;
const MAX_SELECT_VALUES = 200;

/**
 * 页面语义探针只返回脱敏区域与显式标签，不读取/不回传输入框 value。
 * 任何不确定结果都会由宿主升级成整帧实色遮罩。
 */
export function buildScreenSemanticsScript(): string {
  return `/* loopsoar:screen-semantics */
(() => {
  const viewport = { width: Math.max(1, window.innerWidth || 1), height: Math.max(1, window.innerHeight || 1) };
  const sensitiveRe = /(?:password|passwd|passcode|one[-_ ]?time|otp|2fa|verification[-_ ]?code|security[-_ ]?code|cvv|cvc|credit[-_ ]?card|card[-_ ]?number|银行卡|信用卡|身份证|验证码|密码|密钥|secret|api[-_ ]?key|access[-_ ]?token)/i;
  const rects = [];
  const seen = new Set();
  const pushRect = (el) => {
    if (!el || rects.length >= ${MAX_RECTS}) return;
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0)) return;
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const left = Math.max(0, Math.floor(rect.left));
    const top = Math.max(0, Math.floor(rect.top));
    const right = Math.min(viewport.width, Math.ceil(rect.right));
    const bottom = Math.min(viewport.height, Math.ceil(rect.bottom));
    if (right <= left || bottom <= top) return;
    const key = [left, top, right - left, bottom - top].join(',');
    if (seen.has(key)) return;
    seen.add(key);
    rects.push({ x: left, y: top, w: right - left, h: bottom - top });
  };
  const fields = document.querySelectorAll('input,textarea,select,[contenteditable="true"],[role="textbox"],[data-loopsoar-sensitive]');
  for (const el of fields) {
    const tag = String(el.tagName || '').toLowerCase();
    const type = tag === 'input' ? String(el.getAttribute('type') || 'text').toLowerCase() : '';
    const auto = String(el.getAttribute('autocomplete') || '').toLowerCase();
    const descriptor = [
      el.getAttribute('name'),
      el.getAttribute('id'),
      el.getAttribute('aria-label'),
      el.getAttribute('placeholder'),
      el.getAttribute('data-sensitive'),
    ].filter(Boolean).join(' ');
    const sensitive =
      type === 'password' ||
      auto.includes('cc-') ||
      auto.includes('one-time-code') ||
      auto.includes('password') ||
      sensitiveRe.test(descriptor) ||
      el.hasAttribute('data-loopsoar-sensitive');
    if (sensitive) pushRect(el);
  }
  const norm = (value, max) => String(value === undefined || value === null ? '' : value)
    .replace(/[\\u0000-\\u001f\\u007f]+/g, ' ')
    .replace(/\\s+/g, ' ')
    .trim()
    .slice(0, max);
  const active = document.activeElement;
  let focus;
  if (active && active !== document.body && active !== document.documentElement) {
    const tag = String(active.tagName || '').toLowerCase();
    const type = tag === 'input' ? String(active.getAttribute('type') || 'text').toLowerCase() : '';
    const role = String(active.getAttribute('role') || '').trim().toLowerCase() || (tag === 'input' ? 'textbox' : tag);
    const editable = tag === 'textarea' || (tag === 'input' && ['text','search','url','tel','email','password','number'].includes(type)) || Boolean(active.isContentEditable);
    const label = norm(
      active.getAttribute('aria-label') ||
      active.getAttribute('title') ||
      (editable ? '' : (active.innerText || active.textContent)) ||
      active.getAttribute('placeholder') ||
      active.getAttribute('name') ||
      '',
      80
    );
    focus = { tag, type, role, label, editable, multiline: tag === 'textarea' || Boolean(active.isContentEditable) };
    if (type === 'password') pushRect(active);
  }
  const selectValues = [];
  const seenValues = new Set();
  for (const select of document.querySelectorAll('select')) {
    for (const option of Array.from(select.options || [])) {
      const raw = option.value !== undefined ? option.value : option.textContent;
      const value = norm(raw, 200);
      if (!value || seenValues.has(value)) continue;
      seenValues.add(value);
      selectValues.push(value);
      if (selectValues.length >= ${MAX_SELECT_VALUES}) break;
    }
    if (selectValues.length >= ${MAX_SELECT_VALUES}) break;
  }
  return { ok: true, rects, selectValues, ...(focus ? { focus } : {}), viewport };
})()`;
}

function safeText(value: unknown, max: number): string {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
    : "";
}

function validRect(raw: unknown, viewport: { width: number; height: number }): MaskRect | null {
  const value = raw as Partial<MaskRect> | null;
  if (
    !value ||
    ![value.x, value.y, value.w, value.h].every(Number.isSafeInteger) ||
    value.x! < 0 ||
    value.y! < 0 ||
    value.w! <= 0 ||
    value.h! <= 0 ||
    value.x! + value.w! > viewport.width ||
    value.y! + value.h! > viewport.height
  ) {
    return null;
  }
  return { x: value.x!, y: value.y!, w: value.w!, h: value.h! };
}

export function parseScreenSemantics(
  raw: unknown,
  viewport: { width: number; height: number },
): ScreenSemanticsInfo {
  const invalid: ScreenSemanticsInfo = {
    rects: [{ x: 0, y: 0, w: Math.max(1, Math.ceil(viewport.width)), h: Math.max(1, Math.ceil(viewport.height)) }],
    selectValues: [],
    complete: false,
  };
  const value = raw as {
    ok?: unknown;
    rects?: unknown;
    selectValues?: unknown;
    focus?: Record<string, unknown>;
  } | null;
  if (!value || value.ok !== true || !Array.isArray(value.rects)) return invalid;
  const rects: MaskRect[] = [];
  for (const item of value.rects) {
    const rect = validRect(item, viewport);
    // 只要一个区域错位，整帧转全遮罩：不能赌其余区域仍然可信。
    if (!rect) return invalid;
    rects.push(rect);
  }
  const selectValues = Array.isArray(value.selectValues)
    ? value.selectValues.map((item) => safeText(item, 200)).filter(Boolean).slice(0, MAX_SELECT_VALUES)
    : [];
  const focusRaw = value.focus;
  const focus: SafeFocusInfo | undefined =
    focusRaw && typeof focusRaw === "object" && typeof focusRaw.tag === "string" && focusRaw.tag.trim()
      ? {
          tag: safeText(focusRaw.tag, 24).toLowerCase(),
          type: safeText(focusRaw.type, 32).toLowerCase(),
          role: safeText(focusRaw.role, 32).toLowerCase(),
          label: safeText(focusRaw.label, 80),
          editable: focusRaw.editable === true,
          multiline: focusRaw.multiline === true,
        }
      : undefined;
  return {
    rects,
    selectValues,
    ...(focus ? { focus } : {}),
    complete: true,
  };
}

export function fullFrameMask(viewport: { width: number; height: number }): MaskRect[] {
  return [{ x: 0, y: 0, w: Math.max(1, Math.ceil(viewport.width)), h: Math.max(1, Math.ceil(viewport.height)) }];
}

export function describeScreenSnapshot(
  snapshot: BrowserSnapshot,
  semantics: ScreenSemanticsInfo,
): { summary: string; refs: string[] } {
  const refs = snapshot.elements.map((element) => `#${element.ref}`);
  let pageUrl = "";
  try {
    const url = new URL(snapshot.url);
    pageUrl = `${url.origin}${url.pathname}`.slice(0, 180);
  } catch {
    pageUrl = "";
  }
  const lines = [
    `页面：${safeText(snapshot.title, 100) || "（无标题）"}${pageUrl ? ` ${pageUrl}` : ""}`,
    `遮罩区域：${semantics.rects.length}${semantics.complete ? "" : "（整帧）"}`,
  ];
  if (semantics.focus) {
    lines.push(
      `焦点：${semantics.focus.tag}${semantics.focus.type ? `[${semantics.focus.type}]` : ""}${semantics.focus.label ? ` ${semantics.focus.label}` : ""}${semantics.focus.editable ? "（可编辑）" : ""}`,
    );
  }
  if (semantics.selectValues.length > 0) {
    lines.push(`当前选项：${semantics.selectValues.slice(0, 40).map((item) => JSON.stringify(item)).join("、")}`);
  }
  const byRef = new Map(snapshot.elements.map((element) => [element.ref.replace(/^#/, ""), element]));
  lines.push("可交互元素：");
  for (const element of snapshot.elements.slice(0, 60)) {
    if (element.type === "password") {
      lines.push(`#${element.ref} ${element.role} "密码字段（已遮罩）"`);
      continue;
    }
    const name = safeText(element.name, 60);
    const parent = element.parent ? byRef.get(element.parent.replace(/^#/, "")) : undefined;
    const parentName = parent ? safeText(parent.name, 48) : "";
    const parentHint = parent && parentName
      ? `（上级 ${safeText(parent.role || parent.tag, 18)} ${JSON.stringify(parentName)}）`
      : "";
    lines.push(
      `#${element.ref} ${safeText(element.role || element.tag, 24)}${name ? ` ${JSON.stringify(name)}` : ""}${parentHint}`,
    );
  }
  if ((snapshot.elementTotal ?? snapshot.elements.length) > 60) {
    lines.push(`其余 ${(snapshot.elementTotal ?? snapshot.elements.length) - 60} 个元素未展开`);
  }
  return {
    summary: lines.join("\n").slice(0, 6_000),
    refs,
  };
}
