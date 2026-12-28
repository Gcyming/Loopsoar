/**
 * 网页翻译页面端回归：只改文本值，不插入节点、不碰样式/类名，事件和恢复语义保持原样。
 * 这里用最小 DOM 替身执行真实 preload 运行时；真实 Chrome 中的布局与指针命中作端到端复核。
 */
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE_PATH = fileURLToPath(new URL("../../packages/shell/src/preload/browser.cjs", import.meta.url));
const SOURCE = fs.readFileSync(SOURCE_PATH, "utf8");
const require = createRequire(import.meta.url);
const preload = require(SOURCE_PATH) as {
  formatTranslatedText(raw: string, translation: string, mode: string): string;
};

type Attrs = Record<string, string>;

class FakeText {
  readonly nodeType = 3;
  parentElement: FakeElement | null;
  constructor(public nodeValue: string) {
    this.parentElement = null;
  }
  get isConnected(): boolean {
    return Boolean(this.parentElement && this.parentElement.isConnected);
  }
}

class FakeElement {
  readonly nodeType = 1;
  parentElement: FakeElement | null = null;
  readonly childNodes: Array<FakeElement | FakeText> = [];
  readonly isContentEditable: boolean;
  constructor(
    readonly tagName: string,
    private readonly doc: FakeDocument,
    readonly attrs: Attrs = {},
    private readonly visible = true,
    editable = false,
  ) {
    this.isContentEditable = editable;
  }
  add(child: FakeElement | FakeText): this {
    if (child instanceof FakeElement) child.parentElement = this;
    else child.parentElement = this;
    this.childNodes.push(child);
    return this;
  }
  text(value: string): this {
    return this.add(new FakeText(value));
  }
  get isConnected(): boolean {
    let node: FakeElement = this;
    while (node.parentElement) node = node.parentElement;
    return node === this.doc.documentElement;
  }
  getClientRects(): unknown[] {
    return this.isConnected && this.visible ? [{ width: 1, height: 1 }] : [];
  }
  get innerText(): string {
    return this.childNodes.map((node) => node instanceof FakeText ? node.nodeValue : node.innerText).join("");
  }
  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  hasAttribute(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = String(value);
  }
  matches(selector: string): boolean {
    const skipTags = new Set(["script", "style", "noscript", "textarea", "input", "select", "option", "code", "pre", "kbd", "samp", "svg", "canvas", "math"]);
    return selector.split(",").some((part) => {
      const token = part.trim();
      if (!token) return false;
      if (token.startsWith("[") && token.endsWith("]")) {
        const match = token.match(/^\[([\w-]+)(?:=['"]?([^'"\]]*)['"]?)?\]$/);
        if (!match) return false;
        if (!this.hasAttribute(match[1])) return false;
        return match[2] === undefined || this.attrs[match[1]] === match[2];
      }
      if (token.startsWith(".")) return (this.attrs.class || "").split(/\s+/).includes(token.slice(1));
      return this.tagName.toLowerCase() === token;
    }) || (this.isContentEditable && selector.includes("contenteditable"));
  }
  closest(selector: string): FakeElement | null {
    let node: FakeElement | null = this;
    while (node) {
      if (node.matches(selector) || (selector.includes("[contenteditable") && node.isContentEditable)) return node;
      node = node.parentElement;
    }
    return null;
  }
}

class FakeDocument {
  readonly documentElement: FakeElement;
  readonly body: FakeElement;
  private _title = "";
  constructor() {
    this.documentElement = new FakeElement("html", this);
    this.body = new FakeElement("body", this);
    this.documentElement.add(this.body);
  }
  get title(): string { return this._title; }
  set title(value: string) { this._title = value; }
  element(tag: string, attrs: Attrs = {}, visible = true, editable = false): FakeElement {
    return new FakeElement(tag, this, attrs, visible, editable);
  }
  createTreeWalker(root: FakeElement): { nextNode(): FakeText | null } {
    const nodes: FakeText[] = [];
    const visit = (element: FakeElement) => {
      for (const child of element.childNodes) {
        if (child instanceof FakeText) nodes.push(child);
        else visit(child);
      }
    };
    visit(root);
    let index = 0;
    return { nextNode: () => nodes[index++] || null };
  }
  allElements(): FakeElement[] {
    const nodes: FakeElement[] = [];
    const visit = (element: FakeElement) => {
      nodes.push(element);
      for (const child of element.childNodes) if (child instanceof FakeElement) visit(child);
    };
    visit(this.documentElement);
    return nodes;
  }
  querySelectorAll(selector: string): FakeElement[] {
    const names = selector.split(",").map((item) => item.trim()).filter((item) => item.startsWith("[") && item.endsWith("]")).map((item) => item.slice(1, -1));
    if (!names.length) throw new Error(`unsupported selector in translator test: ${selector}`);
    return this.allElements().filter((el) => names.some((name) => el.hasAttribute(name)));
  }
}

interface TranslationApi {
  detect(target: string): { language: string; isForeign: boolean; documentId: string };
  prepare(mode: string, target: string): {
    documentId: string;
    detection: { language: string; isForeign: boolean };
    segments: Array<{ id: number; text: string }>;
    total: number;
    translated: number;
  };
  apply(entries: Array<{ id: number; text: string }>, mode?: string): { documentId: string; applied: number; translated: number };
  restore(): { documentId: string; restored: number };
  status(): { documentId: string; active: boolean; mode: string; total: number; translated: number };
}

const TRANSLATIONS: Record<string, string> = {
  "Sign in": "登录",
  "Read more": "阅读更多",
  "Remember me": "记住我",
  "Hello": "你好",
  "wonderful": "精彩",
  "world": "世界",
  "Get started": "开始使用",
  "Dynamic label": "动态标签",
  "Search docs": "搜索文档",
  "Translation Fixture": "翻译测试页",
};

function buildFixture() {
  const doc = new FakeDocument();
  doc.title = "Translation Fixture";
  const header = doc.element("header");
  const signin = doc.element("button", { title: "Sign in" });
  const icon = doc.element("svg").text("Icon");
  const signinLabel = doc.element("span").text("Sign in");
  signin.add(icon).add(signinLabel);
  const readMoreLabel = doc.element("span").text("Read more");
  const docs = doc.element("a").add(readMoreLabel).add(doc.element("span").text("→"));
  const search = doc.element("input", { placeholder: "Search docs", "aria-label": "Search docs" });
  const remember = doc.element("label").add(doc.element("input")).text(" Remember me");
  header.add(signin).add(docs).add(search).add(remember);
  const paragraph = doc.element("p").text("Hello ");
  const strong = doc.element("strong").text("wonderful");
  const worldTail = new FakeText(" world");
  paragraph.add(strong).add(worldTail);
  const cta = doc.element("button").add(doc.element("span").text("Get started"));
  const dynamic = doc.element("span").text("Dynamic label");
  const skipped = doc.element("pre").text("Do not translate");
  const hidden = doc.element("div", {}, false).text("Hidden text");
  const brand = doc.element("span", { class: "notranslate" }).text("Brand");
  const editable = doc.element("div", {}, true, true).text("Editable text");
  doc.body.add(header).add(paragraph).add(cta).add(doc.element("p").add(dynamic)).add(skipped).add(hidden).add(brand).add(editable);

  const exposed: Record<string, unknown> = {};
  const electron = {
    ipcRenderer: null,
    webUtils: null,
    contextBridge: { exposeInMainWorld: (name: string, api: unknown) => { exposed[name] = api; } },
  };
  const sandbox: Record<string, unknown> = {
    module: { exports: {} },
    exports: {},
    require: (name: string) => {
      if (name === "electron") return electron;
      throw new Error(`unexpected require: ${name}`);
    },
    document: doc,
    window: {},
    NodeFilter: { SHOW_TEXT: 4 },
    console,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SOURCE, sandbox, { filename: SOURCE_PATH });
  return {
    doc,
    api: exposed.__loopsoarTranslate as TranslationApi,
    signin, signinLabel, icon, readMoreLabel, docs, search, remember,
    paragraph, strong, worldTail, cta, dynamic, skipped, hidden, brand, editable,
  };
}

function skeleton(doc: FakeDocument): string {
  return JSON.stringify(doc.allElements().map((el) => ({
    tag: el.tagName,
    ownKeys: Object.keys(el).sort(),
    attrNames: Object.keys(el.attrs).sort(),
    children: el.childNodes.map((node) => node instanceof FakeText ? "#text" : node.tagName),
  })));
}

function textNodeValues(doc: FakeDocument): string[] {
  const values: string[] = [];
  for (const el of doc.allElements()) {
    for (const child of el.childNodes) if (child instanceof FakeText) values.push(child.nodeValue);
  }
  return values;
}

describe("网页翻译页面运行时（真实文本节点）", () => {
  it("formatTranslatedText：双语追加译文，仅译文替换正文，两者保留首尾空白", () => {
    expect(preload.formatTranslatedText("  Hello  ", "你好", "bilingual")).toBe("  Hello · 你好  ");
    expect(preload.formatTranslatedText("  Hello  ", "你好", "translated")).toBe("  你好  ");
    expect(preload.formatTranslatedText(" Hello", "", "translated")).toBe(" Hello");
    expect(preload.formatTranslatedText("Hello", "你好", "unknown-mode")).toBe("Hello · 你好");
  });

  it("原地改写文本/属性，双语与仅译文切换不换节点、不动样式，页面新值不被恢复覆盖", () => {
    const f = buildFixture();
    let clicks = 0;
    const clickHandler = () => { clicks += 1; };
    (f.signin as unknown as { onclick: () => void }).onclick = clickHandler;
    const initialSkeleton = skeleton(f.doc);
    const initialTextNodes = textNodeValues(f.doc);
    const signinTextNode = f.signinLabel.childNodes[0];

    const prepared = f.api.prepare("bilingual", "zh-CN");
    const documentId = prepared.documentId;
    expect(documentId).toMatch(/^doc-/);
    expect(f.api.detect("zh-CN").documentId).toBe(documentId);
    expect(f.api.status().documentId).toBe(documentId);
    expect(prepared.detection.language).toBe("en");
    expect(prepared.detection.isForeign).toBe(true);
    expect(prepared.total).toBe(12);
    expect(prepared.translated).toBe(0);
    expect(prepared.segments.map((segment) => segment.text)).toEqual([
      "Sign in", "Read more", "Remember me", "Hello", "wonderful", "world",
      "Get started", "Dynamic label", "Sign in", "Search docs", "Search docs", "Translation Fixture",
    ]);
    // 只为中文页面准备，不能把不可见/跳过/可编辑内容纳入。
    const joined = prepared.segments.map((segment) => segment.text).join("|");
    expect(joined).not.toContain("Do not translate");
    expect(joined).not.toContain("Hidden text");
    expect(joined).not.toContain("Brand");
    expect(joined).not.toContain("Editable text");
    expect(joined).not.toContain("Icon");

    const entries = prepared.segments.map(({ id, text }) => ({ id, text: TRANSLATIONS[text] || `译:${text}` }));
    expect(f.api.apply(entries, "bilingual")).toEqual({ documentId, applied: 12, translated: 12 });
    expect([f.signinLabel.childNodes[0], f.readMoreLabel.childNodes[0], f.remember.childNodes[1], f.paragraph.childNodes[0], f.strong.childNodes[0], f.worldTail, f.dynamic.childNodes[0]].map((node) => (node as FakeText).nodeValue)).toEqual([
      "Sign in · 登录", "Read more · 阅读更多", " Remember me · 记住我", "Hello · 你好 ", "wonderful · 精彩", " world · 世界", "Dynamic label · 动态标签",
    ]);
    expect(f.cta.childNodes[0]).toBeInstanceOf(FakeElement);
    expect((f.cta.childNodes[0] as FakeElement).childNodes[0]).toBeInstanceOf(FakeText);
    expect(((f.cta.childNodes[0] as FakeElement).childNodes[0] as FakeText).nodeValue).toBe("Get started · 开始使用");
    expect(f.signin.attrs).toEqual({ title: "登录" });
    expect(f.search.attrs).toEqual({ placeholder: "搜索文档", "aria-label": "搜索文档" });
    expect(f.icon.childNodes[0]).toBeInstanceOf(FakeText);
    expect((f.icon.childNodes[0] as FakeText).nodeValue).toBe("Icon");
    expect(f.doc.allElements().length).toBe(22);
    expect(textNodeValues(f.doc)).toHaveLength(initialTextNodes.length);
    expect(skeleton(f.doc)).toBe(initialSkeleton);
    expect((f.signin as unknown as { onclick: () => void }).onclick).toBe(clickHandler);
    f.signin.onclick();
    expect(clicks).toBe(1);

    expect(f.api.apply([], "translated")).toEqual({ documentId, applied: 0, translated: 12 });
    expect([f.signinLabel.childNodes[0], f.readMoreLabel.childNodes[0], f.remember.childNodes[1], f.paragraph.childNodes[0], f.strong.childNodes[0], f.worldTail, f.dynamic.childNodes[0]].map((node) => (node as FakeText).nodeValue)).toEqual([
      "登录", "阅读更多", " 记住我", "你好 ", "精彩", " 世界", "动态标签",
    ]);
    expect(((f.cta.childNodes[0] as FakeElement).childNodes[0] as FakeText).nodeValue).toBe("开始使用");
    expect(f.signin.attrs).toEqual({ title: "登录" });
    expect(f.search.attrs).toEqual({ placeholder: "搜索文档", "aria-label": "搜索文档" });
    expect(f.doc.title).toBe("翻译测试页");
    expect(skeleton(f.doc)).toBe(initialSkeleton);

    const dynamicNode = f.dynamic.childNodes[0] as FakeText;
    dynamicNode.nodeValue = "Updated by page";
    expect(f.api.apply([], "bilingual")).toEqual({ documentId, applied: 0, translated: 12 });
    expect(dynamicNode.nodeValue).toBe("Updated by page");
    expect((f.signinLabel.childNodes[0] as FakeText).nodeValue).toBe("Sign in · 登录");

    expect(f.api.restore()).toEqual({ documentId, restored: 11 });
    expect(f.signinLabel.childNodes[0]).toBe(signinTextNode);
    expect((f.signinLabel.childNodes[0] as FakeText).nodeValue).toBe("Sign in");
    expect((f.readMoreLabel.childNodes[0] as FakeText).nodeValue).toBe("Read more");
    expect((f.remember.childNodes[1] as FakeText).nodeValue).toBe(" Remember me");
    expect((f.paragraph.childNodes[0] as FakeText).nodeValue).toBe("Hello ");
    expect((f.strong.childNodes[0] as FakeText).nodeValue).toBe("wonderful");
    expect(f.worldTail.nodeValue).toBe(" world");
    expect(dynamicNode.nodeValue).toBe("Updated by page");
    expect(f.signin.attrs).toEqual({ title: "Sign in" });
    expect(f.search.attrs).toEqual({ placeholder: "Search docs", "aria-label": "Search docs" });
    expect(f.doc.title).toBe("Translation Fixture");
    expect(f.api.status()).toEqual({ documentId, active: false, mode: "bilingual", total: 0, translated: 0 });
    expect(skeleton(f.doc)).toBe(initialSkeleton);
  });

  it("每次文档加载都有独立标识，刷新后的空译文不会沿用旧文档进度", () => {
    const first = buildFixture();
    const second = buildFixture();
    expect(first.api.status().documentId).not.toBe(second.api.status().documentId);
    expect(second.api.status()).toMatchObject({ active: false, total: 0, translated: 0 });
    expect(second.api.prepare("bilingual", "zh-CN").documentId).toBe(second.api.status().documentId);
  });

  it("运行时源码守卫：不创建/移动/删除 DOM，不写样式、类名或 HTML 字符串", () => {
    const start = SOURCE.indexOf("(function installPageTranslator() {");
    expect(start).toBeGreaterThan(0);
    const runtime = SOURCE.slice(start);
    expect(runtime).toContain("rec.node.nodeValue = next;");
    expect(runtime).toContain("rec.el.setAttribute(rec.attr, translated);");
    expect(runtime).toContain("document.title = translated;");
    const forbidden = [
      /\.appendChild\s*\(/, /\.insertBefore\s*\(/, /\.insertAdjacent/, /\.append\s*\(/, /\.prepend\s*\(/,
      /\.replaceChildren\s*\(/, /\.replaceWith\s*\(/, /\.replaceChild\s*\(/, /\.removeChild\s*\(/, /\.remove\s*\(/,
      /\.innerHTML\s*=/, /\.outerHTML\s*=/, /\.textContent\s*=/, /createElement\s*\(/, /createTextNode\s*\(/,
      /\.style(?:\.|\[)/, /\.classList/, /\.className\s*=/, /setAttribute\(\s*["']style/, /\.setProperty\s*\(/,
      /attachShadow\s*\(/, /data-loopsoar-ui/, /data-loopsoar-translation/, /translationEl/, /wrapperStyle/,
    ];
    for (const pattern of forbidden) expect(runtime, String(pattern)).not.toMatch(pattern);
  });
});
