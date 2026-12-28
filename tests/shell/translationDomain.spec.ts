/**
 * 网页翻译域：语言识别、模型返回解析、配置持久化与「检测 → 模型翻译 → 回填 → 恢复」链路。
 * 浏览器宿主与 LLM 用测试替身隔离 Electron 与网络。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __resetHandlerRegistryForTests, getHandlerRegistry } from "../../packages/shell/src/main/trustedIpc.ts";
import {
  DEFAULT_TRANSLATION_CONFIG,
  TRANSLATION_CONCURRENCY,
  batchTranslationSegments,
  parseTranslationReply,
  registerTranslationDomain,
  type TranslationRequestPolicy,
} from "../../packages/shell/src/main/domains/translation.ts";
import type { ProviderItem } from "../../packages/shell/src/main/providerStore.ts";
import type { LlmClient, LlmRequest } from "loopsoar-core/llm";

const require = createRequire(import.meta.url);
const preload = require("../../packages/shell/src/preload/browser.cjs") as {
  detectLanguageFromText(input: string, targetLanguage?: string): { language: string; confidence: number; isForeign: boolean; sampleLength: number };
  normalizeText(raw: string): { lead: string; trail: string; core: string };
  meaningful(text: unknown): boolean;
};

type Handler = (event: unknown, payload: unknown) => Promise<unknown> | unknown;
const FRAME = { senderFrame: { url: "loopsoar://app/index.html" } };
const TAB_URL = "https://example.test/article";

const provider: ProviderItem = {
  id: "prov-1",
  provider: "openai-compatible",
  baseUrl: "https://llm.invalid/v1",
  model: "chat-only-model",
  models: [{ id: "translate-mini" }, { id: "translate-pro" }],
};

interface Harness {
  dir: string;
  calls: string[];
  page: {
    documentId: string;
    preparedDocumentId?: string;
    mode: string;
    translated: Map<number, string>;
    restored: number;
    applyCalls: Array<{ entries: Array<{ id: number; text: string }>; mode: string }>;
  };
  segments: Array<{ id: number; text: string }>;
  models: string[];
  invokeModels: string[];
  sessions: string[];
  requests: LlmRequest[];
  delays: number[];
  timestamps: number[];
  buildOptions: Array<{ maxRetries?: number } | undefined>;
  failures: Array<string | Error | null>;
  replies: Array<string | null>;
  started: number;
  failureIndex: number;
  inFlight: number;
  maxInFlight: number;
  config: { dir: string };
  failLlm?: boolean;
  detectGate?: Promise<void>;
  policy: TranslationRequestPolicy;
}

let h: Harness;
let documentSequence = 0;

/** 模拟浏览器重新加载：旧文档的节点与进度都不复存在，新文档有独立标识。 */
function reloadPage(): void {
  h.page.documentId = `doc-${++documentSequence}`;
  h.page.preparedDocumentId = undefined;
  h.page.translated.clear();
  h.page.mode = "bilingual";
}

function call<T = unknown>(channel: string, payload?: unknown): Promise<T> {
  const entry = getHandlerRegistry().get(channel);
  if (!entry) throw new Error(`未注册：${channel}`);
  return Promise.resolve((entry.handler as unknown as Handler)(FRAME, payload)) as Promise<T>;
}

function setup(policy: TranslationRequestPolicy = h.policy): void {
  const { dir } = h;
  __resetHandlerRegistryForTests();
  const browser = {
    currentSessionId: () => "translation",
    async executeScript(script: string): Promise<unknown> {
      const method = /__loopsoarTranslate\.(\w+)\(/.exec(script)?.[1] ?? "";
      h.calls.push(`${method}:${script}`);
      if (method === "detect") {
        // 与浏览器一致：脚本在当下文档运行，返回的标识属于调用开始时的文档。
        const documentId = h.page.documentId;
        if (h.detectGate) await h.detectGate;
        return { documentId, language: "en", confidence: 0.9, isForeign: true, sampleLength: 200 };
      }
      if (method === "status") {
        return {
          documentId: h.page.documentId,
          active: h.page.preparedDocumentId === h.page.documentId,
          mode: h.page.mode,
          total: h.segments.length,
          translated: h.page.translated.size,
        };
      }
      if (method === "prepare") {
        const mode = /__loopsoarTranslate\.prepare\("(\w+)"/.exec(script)?.[1] ?? "bilingual";
        h.page.mode = mode;
        h.page.preparedDocumentId = h.page.documentId;
        const pending = h.segments.filter((segment) => !h.page.translated.has(segment.id));
        return {
          documentId: h.page.documentId,
          detection: { language: "en", confidence: 0.9, isForeign: true, sampleLength: 200 },
          segments: pending,
          total: h.segments.length,
          translated: h.page.translated.size,
        };
      }
      if (method === "apply") {
        const entries = /__loopsoarTranslate\.apply\((\[.*?\]),/.exec(script)?.[1] ?? "[]";
        const mode = /__loopsoarTranslate\.apply\(\[.*?\],\s*"(\w+)"\)/.exec(script)?.[1] ?? h.page.mode;
        const parsed = JSON.parse(entries) as Array<{ id: number; text: string }>;
        if (h.page.preparedDocumentId !== h.page.documentId) {
          return { documentId: h.page.documentId, applied: 0, translated: 0 };
        }
        h.page.mode = mode;
        h.page.applyCalls.push({ entries: parsed, mode });
        for (const entry of parsed) h.page.translated.set(entry.id, entry.text);
        return { documentId: h.page.documentId, applied: parsed.length, translated: h.page.translated.size };
      }
      if (method === "restore") {
        h.page.translated.clear();
        h.page.preparedDocumentId = undefined;
        h.page.restored += 1;
        return { documentId: h.page.documentId, restored: h.page.translated.size };
      }
      return null;
    },
  };
  const llm: LlmClient = {
    async *invoke(req: LlmRequest) {
      h.requests.push(req);
      const delay = h.delays[h.started] ?? 0;
      h.started += 1;
      h.timestamps.push(Date.now());
      h.inFlight += 1;
      h.maxInFlight = Math.max(h.maxInFlight, h.inFlight);
      try {
        if (delay > 0) {
          await new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, delay);
            const abort = (): void => {
              clearTimeout(timer);
              reject(new DOMException("Aborted", "AbortError"));
            };
            if (req.signal?.aborted) abort();
            else req.signal?.addEventListener("abort", abort, { once: true });
          });
        }
        const failure = h.failures[h.failureIndex];
        h.failureIndex += 1;
        if (failure) throw typeof failure === "string" ? new Error(failure) : failure;
        if (h.failLlm) throw new Error("upstream exploded");
        const reply = h.replies[h.started - 1];
        if (reply) {
          yield { kind: "text", text: reply };
          return;
        }
        const user = String(req.messages.at(-1)?.content ?? "");
        const arrText = user.slice(user.indexOf("["));
        const items = JSON.parse(arrText) as Array<{ i: number; text: string }>;
        const translations = items.map((item) => ({ i: item.i, t: `【译】${item.text}` }));
        yield { kind: "text", text: "```json\n" + JSON.stringify({ translations }) + "\n```" };
      } finally {
        h.inFlight -= 1;
      }
    },
  };
  registerTranslationDomain({
    ipc: { handle: () => undefined },
    audit: () => undefined,
    configDir: dir,
    getBrowser: () => browser,
    providers: { list: () => [provider] },
    requestPolicy: policy,
    buildLlmForProvider: (item, sessionId, options) => {
      h.models.push(item.model);
      if (sessionId) h.sessions.push(sessionId);
      h.buildOptions.push(options);
      return {
        async *invoke(req: LlmRequest) {
          h.invokeModels.push(item.model);
          yield* llm.invoke(req);
        },
      };
    },
  } as Parameters<typeof registerTranslationDomain>[0]);
}

async function waitFor(phase: string, tabId = "tab-1"): Promise<Record<string, unknown>> {
  for (let i = 0; i < 100; i += 1) {
    const state = await call<Record<string, unknown>>("translation:getState", { tabId });
    if (state.phase === phase) return state;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`等待状态 ${phase} 超时：` + JSON.stringify(await call("translation:getState", { tabId })));
}

async function waitUntil(predicate: (state: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  for (let i = 0; i < 200; i += 1) {
    const state = await call<Record<string, unknown>>("translation:getState", { tabId: "tab-1" });
    if (predicate(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("等待状态条件超时：" + JSON.stringify(await call("translation:getState", { tabId: "tab-1" })));
}

async function waitForCall(method: string): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (h.calls.some((entry) => entry.startsWith(`${method}:`))) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`等待页面调用 ${method} 超时`);
}

beforeEach(() => {
  __resetHandlerRegistryForTests();
  documentSequence += 1;
  h = {
    dir: fs.mkdtempSync(path.join(os.tmpdir(), "loopsoar-translation-test-")),
    calls: [],
    page: { documentId: `doc-${documentSequence}`, mode: "bilingual", translated: new Map(), restored: 0, applyCalls: [] },
    segments: [{ id: 0, text: "Hello world" }, { id: 1, text: "Good morning" }],
    models: [],
    invokeModels: [],
    sessions: [],
    requests: [],
    delays: [],
    timestamps: [],
    buildOptions: [],
    failures: [],
    replies: [],
    started: 0,
    failureIndex: 0,
    inFlight: 0,
    maxInFlight: 0,
    config: { dir: "" },
    failLlm: false,
    policy: {
      minIntervalMs: 0,
      rateLimitCooldownMs: 30,
      serverCooldownMs: 20,
      accessCooldownMs: 50,
      recoveryMs: 10_000,
    },
  };
  setup();
});

afterEach(() => {
  __resetHandlerRegistryForTests();
  fs.rmSync(h.dir, { recursive: true, force: true });
});

describe("页面语言检测（preload 纯函数）", () => {
  it("英文页面相对中文是外语，中文页面不是", () => {
    const en = "The quick brown fox is looking at the river and this is a long article about it.";
    expect(preload.detectLanguageFromText(en, "zh-CN")).toMatchObject({ language: "en", isForeign: true });
    expect(preload.detectLanguageFromText(en, "en")).toMatchObject({ language: "en", isForeign: false });
    const zh = "这是一个关于浏览器自动翻译功能的中文页面，它能够识别页面的主要语言并给出提示。";
    expect(preload.detectLanguageFromText(zh, "zh-CN")).toMatchObject({ language: "zh", isForeign: false });
    expect(preload.detectLanguageFromText(zh, "en")).toMatchObject({ language: "zh", isForeign: true });
  });

  it("能区分日语假名、韩语、俄语与拉丁语系", () => {
    expect(preload.detectLanguageFromText("これは日本語の記事です。ブラウザの自動翻訳機能について説明します。", "zh-CN").language).toBe("ja");
    expect(preload.detectLanguageFromText("이것은 한국어로 작성된 웹 페이지의 기사입니다. 자동 번역 기능을 설명합니다.", "zh-CN").language).toBe("ko");
    expect(preload.detectLanguageFromText("Это статья на русском языке о функции автоматического перевода страниц в браузере.", "zh-CN").language).toBe("ru");
    const es = preload.detectLanguageFromText("El navegador puede traducir la página y los artículos del sitio para que las personas puedan leer el contenido en su idioma.", "zh-CN");
    expect(es).toMatchObject({ language: "es", isForeign: true });
  });

  it("零星外文不会把主要语言判成外语", () => {
    const zh = "这是一个中文网页，主要介绍浏览器功能。这里提到 API、JavaScript、HTML 和 CSS 等术语，也有几句 Hello world。".repeat(4);
    expect(preload.detectLanguageFromText(zh, "zh-CN")).toMatchObject({ language: "zh", isForeign: false });
  });

  it("过短或非字母文本不判定语言", () => {
    expect(preload.detectLanguageFromText("Hi", "zh-CN")).toMatchObject({ language: "und", isForeign: false });
    expect(preload.detectLanguageFromText("12345 !!! ---", "zh-CN")).toMatchObject({ language: "und", isForeign: false });
  });

  it("normalizeText 保留首尾空白，meaningful 过滤空白", () => {
    expect(preload.normalizeText("  Hello   world \n")).toEqual({ lead: "  ", trail: " \n", core: "Hello world" });
    expect(preload.meaningful("")).toBe(false);
    expect(preload.meaningful("   ")).toBe(false);
    expect(preload.meaningful("Hello")).toBe(true);
  });
});

describe("分段与模型返回解析", () => {
  it("按数量与字符上限分批，且不丢段", () => {
    const segments = Array.from({ length: 61 }, (_, id) => ({ id, text: "x".repeat(id === 10 ? 5000 : 20) }));
    const batches = batchTranslationSegments(segments);
    expect(batches.flat().map((s) => s.id)).toEqual(segments.map((s) => s.id));
    expect(batches.every((b) => b.length <= 48)).toBe(true);
    expect(batches.every((b) => b.length === 1 || b.reduce((n, s) => n + s.text.length, 0) <= 4000)).toBe(true);
    expect(batches[0]).toHaveLength(10);
    expect(batches[1].some((s) => s.id === 10)).toBe(true);
  });

  it("解析 markdown 代码块、字段缩写与字典形式，只接收本批 id", () => {
    const raw = "```json\n{\"translations\":[{\"i\":1,\"t\":\"你好\"},{\"id\":2,\"text\":\"世界\"},{\"index\":99,\"translation\":\"多出来\"}]}\n```";
    expect([...parseTranslationReply(raw, [1, 2])]).toEqual([[1, "你好"], [2, "世界"]]);
    expect([...parseTranslationReply("{\"1\":\"一\",\"2\":\"二\"}", [1, 2])]).toEqual([[1, "一"], [2, "二"]]);
    expect([...parseTranslationReply("[\"甲\",\"乙\"]", [5, 6])]).toEqual([[5, "甲"], [6, "乙"]]);
    expect(parseTranslationReply("not json", [1]).size).toBe(0);
  });

  it("解析器容忍前后说明、未转义换行、多段对象与截断尾部，仍只接收请求的 id", () => {
    const fenced = "好的，以下是翻译：\n```JSON\n{\"translations\":[{\"i\":3,\"t\":\"他说：\\\"欢迎\\\"\"},{\"i\":4,\"t\":\"你好\"}]}\n```\n完成。";
    expect([...parseTranslationReply(fenced, [3, 4])]).toEqual([[3, "他说：\"欢迎\""], [4, "你好"]]);
    const unescapedNewline = "{\"translations\":[{\"i\":4,\"t\":\"第一行\n第二行\"}]}";
    expect(parseTranslationReply(unescapedNewline, [4]).get(4)).toBe("第一行\n第二行");
    const ndjson = "{\"i\":7,\"t\":\"七\"}\n{\"i\":8,\"t\":\"八\"}";
    expect([...parseTranslationReply(ndjson, [7, 8])]).toEqual([[7, "七"], [8, "八"]]);
    const truncated = "{\"translations\":[{\"i\":0,\"t\":\"零\"},{\"i\":1,\"t\":\"一\"},{\"i\":2,\"t\":\"写到一半";
    expect([...parseTranslationReply(truncated, [0, 1, 2])]).toEqual([[0, "零"], [1, "一"]]);
    const proseMap = "说明文字 {\"translations\":{\"9\":\"九\",\"10\":\"十\",\"99\":\"多余\"}} 结束";
    expect([...parseTranslationReply(proseMap, [9, 10])]).toEqual([[9, "九"], [10, "十"]]);
  });
});

describe("翻译域配置与任务", () => {
  it("默认配置面向中文双语显示，未选模型可先保存", async () => {
    expect(await call("translation:getConfig")).toEqual(DEFAULT_TRANSLATION_CONFIG);
    const saved = await call("translation:saveConfig", { ...DEFAULT_TRANSLATION_CONFIG, enabled: true, model: "  translate-mini  " });
    expect(saved).toMatchObject({ enabled: true, providerId: null, model: "translate-mini" });
    expect(JSON.parse(fs.readFileSync(path.join(h.dir, "translation.json"), "utf8")).model).toBe("translate-mini");
    expect(await call("translation:getConfig")).toMatchObject({ model: "translate-mini" });
  });

  it("未选供应商时启动返回可操作的错误状态", async () => {
    const state = await call<Record<string, unknown>>("translation:start", { tabId: "tab-1", url: TAB_URL });
    expect(state.phase).toBe("error");
    expect(String(state.error)).toContain("供应商");
  });

  it("检测外语 → 用独立选择的模型翻译 → 回填双语 → 恢复原文", async () => {
    await call("translation:saveConfig", {
      enabled: true, showPrompt: true, providerId: "prov-1", model: "translate-mini",
      targetLanguage: "zh-CN", displayMode: "bilingual",
    });
    const inspected = await call<Record<string, unknown>>("translation:inspect", { tabId: "tab-1", url: TAB_URL });
    expect(inspected).toMatchObject({ phase: "available", detection: { language: "en", isForeign: true } });
    const started = await call<Record<string, unknown>>("translation:start", { tabId: "tab-1", url: TAB_URL });
    expect(started.phase).toBe("translating");
    const done = await waitFor("translated");
    expect(done.progress).toEqual({ done: 2, total: 2, batchesDone: 1, batchesTotal: 1 });
    expect(h.models).toEqual(["translate-mini"]);
    expect(h.sessions).toEqual(["translation"]);
    expect(h.page.mode).toBe("bilingual");
    expect([...h.page.translated.entries()]).toEqual([[0, "【译】Hello world"], [1, "【译】Good morning"]]);
    expect(h.calls.some((c) => c.startsWith('prepare:(async()=>{try{if(!window.__loopsoarTranslate)return {__missing:true};return await window.__loopsoarTranslate.prepare("bilingual","zh-CN")'))).toBe(true);
    const requestText = String(h.requests[0].messages[0].content);
    expect(requestText).toContain("Simplified Chinese");
    expect(h.requests[0].maxTokens).toBe(6144);
    expect(h.requests[0].reasoningEffort).toBeUndefined();
    const restored = await call<Record<string, unknown>>("translation:restore", { tabId: "tab-1" });
    expect(restored.phase).toBe("available");
    expect(h.page.translated.size).toBe(0);
    expect(h.page.restored).toBe(1);
  });

  it("模型异常时任务进入 error 并带出错误信息", async () => {
    h.failLlm = true;
    await call("translation:saveConfig", {
      enabled: true, showPrompt: true, providerId: "prov-1", model: "translate-mini",
      targetLanguage: "en", displayMode: "translated",
    });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    const failed = await waitFor("error");
    expect(String(failed.error)).toContain("upstream exploded");
  });

  it("相同文案只送译一次，译文一次回填到全部对应节点", async () => {
    h.segments = [
      { id: 0, text: "Same copy" },
      { id: 1, text: "Unique copy" },
      { id: 2, text: "Same copy" },
    ];
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini",
    });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    const done = await waitFor("translated");
    expect(h.started).toBe(1);
    const user = String(h.requests[0].messages.at(-1)?.content ?? "");
    expect(JSON.parse(user.slice(user.indexOf("[")))).toEqual([
      { i: 0, text: "Same copy" },
      { i: 1, text: "Unique copy" },
    ]);
    expect(h.page.translated.size).toBe(3);
    expect(h.page.translated.get(0)).toBe("【译】Same copy");
    expect(h.page.translated.get(2)).toBe("【译】Same copy");
    expect(done.progress).toEqual({ done: 3, total: 3, batchesDone: 1, batchesTotal: 1 });
  });

  it("多批翻译一次只发一路，禁用客户端内置重试，全部回填后才完成", async () => {
    h.segments = Array.from({ length: 180 }, (_, id) => ({ id, text: `Sentence ${id}` }));
    h.delays = [20, 20, 20, 20];
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini",
    });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    const done = await waitFor("translated");
    expect(TRANSLATION_CONCURRENCY).toBe(1);
    expect(h.maxInFlight).toBe(1);
    expect(h.started).toBe(4);
    expect(h.requests).toHaveLength(4);
    expect(h.buildOptions).toEqual([{ maxRetries: 0 }]);
    expect(done.progress).toEqual({ done: 180, total: 180, batchesDone: 4, batchesTotal: 4 });
    expect(h.page.translated.size).toBe(180);
    expect(h.page.translated.get(179)).toBe("【译】Sentence 179");
  });

  it("所选推理档位随翻译请求发送", async () => {
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini", reasoningEffort: "low",
    });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    await waitFor("translated");
    expect(h.requests[0].reasoningEffort).toBe("low");
    expect(h.requests[0].maxTokens).toBe(6144);
  });

  it("翻译中切换双语/仅译文只改页面排版，不重新请求模型也不丢进度", async () => {
    h.segments = Array.from({ length: 60 }, (_, id) => ({ id, text: `Sentence ${id}` }));
    h.delays = [0, 180];
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini", displayMode: "bilingual",
    });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    const midway = await waitUntil((state) => (state.progress as { done?: number } | null)?.done === 48 && state.phase === "translating");
    expect(midway.progress).toEqual({ done: 48, total: 60, batchesDone: 1, batchesTotal: 2 });
    const saved = await call<Record<string, unknown>>("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini", displayMode: "translated",
    });
    expect(saved.displayMode).toBe("translated");
    expect(h.page.mode).toBe("translated");
    expect(h.page.applyCalls.some((item) => item.entries.length === 0 && item.mode === "translated")).toBe(true);
    const done = await waitFor("translated");
    expect(h.started).toBe(2);
    expect(h.requests).toHaveLength(2);
    expect(done.progress).toEqual({ done: 60, total: 60, batchesDone: 2, batchesTotal: 2 });
    expect(h.page.translated.size).toBe(60);
    expect(h.page.applyCalls.at(-1)?.mode).toBe("translated");
  });

  it("翻译中换模型或推理档位会中止旧请求，从剩余段落用新设置续译", async () => {
    h.segments = Array.from({ length: 60 }, (_, id) => ({ id, text: `Sentence ${id}` }));
    h.delays = [0, 500, 10];
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini",
    });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    await waitUntil((state) => (state.progress as { done?: number } | null)?.done === 48 && state.phase === "translating");
    const saved = await call<Record<string, unknown>>("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-pro", reasoningEffort: "high",
    });
    expect(saved).toMatchObject({ model: "translate-pro", reasoningEffort: "high" });
    const done = await waitFor("translated");
    expect(h.models).toEqual(["translate-mini", "translate-pro"]);
    expect(h.invokeModels).toEqual(["translate-mini", "translate-mini", "translate-pro"]);
    const resumed = h.requests.find((request) => request.reasoningEffort === "high");
    expect(resumed).toBeDefined();
    const user = String(resumed?.messages.at(-1)?.content ?? "");
    expect(user).toContain("Sentence 48");
    expect(user).not.toContain("Sentence 0\"");
    expect(h.requests.slice(0, 2).every((request) => request.reasoningEffort === undefined)).toBe(true);
    expect(done.progress).toEqual({ done: 60, total: 60, batchesDone: 1, batchesTotal: 1 });
    expect(h.page.translated.size).toBe(60);
    expect(h.page.translated.get(48)).toBe("【译】Sentence 48");
    expect(h.page.translated.get(59)).toBe("【译】Sentence 59");
  });

  it("非 http(s) 页面不检测，不报错", async () => {
    const state = await call<Record<string, unknown>>("translation:inspect", { tabId: "tab-1", url: "loopsoar://app/start" });
    expect(state).toMatchObject({ phase: "unsupported", detection: null });
  });

  it("停用网页翻译后直接拒绝启动，不调用模型也不读取页面", async () => {
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, enabled: false, providerId: "prov-1", model: "translate-mini",
    });
    const state = await call<Record<string, unknown>>("translation:start", { tabId: "tab-1", url: TAB_URL });
    expect(state.phase).toBe("error");
    expect(String(state.error)).toContain("已停用");
    expect(h.calls).toEqual([]);
    expect(h.started).toBe(0);
  });

  it("相同网址刷新后重新识别新文档，不复用旧译文进度", async () => {
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, enabled: true, providerId: "prov-1", model: "translate-mini",
    });
    await call("translation:inspect", { tabId: "tab-1", url: TAB_URL });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    await waitFor("translated");
    expect(h.page.translated.size).toBe(2);
    const oldDocumentId = h.page.documentId;
    reloadPage();
    expect(h.page.documentId).not.toBe(oldDocumentId);
    const inspected = await call<Record<string, unknown>>("translation:inspect", { tabId: "tab-1", url: TAB_URL });
    expect(inspected).toMatchObject({ phase: "available", progress: null, detection: { language: "en", isForeign: true } });
    expect(h.page.translated.size).toBe(0);
    expect(h.started).toBe(1);
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    await waitFor("translated");
    expect(h.started).toBe(2);
    expect(h.page.translated.size).toBe(2);
  });

  it("刷新期间返回的旧检测结果作废，不把旧文档识别成新页面状态", async () => {
    let releaseDetect!: () => void;
    h.detectGate = new Promise<void>((resolve) => { releaseDetect = resolve; });
    const staleInspection = call<Record<string, unknown>>("translation:inspect", { tabId: "tab-1", url: TAB_URL });
    await waitForCall("detect");
    reloadPage();
    h.detectGate = undefined;
    releaseDetect();
    const stale = await staleInspection;
    expect(stale).toMatchObject({ phase: "idle", detection: null, progress: null });
    const fresh = await call<Record<string, unknown>>("translation:inspect", { tabId: "tab-1", url: TAB_URL });
    expect(fresh).toMatchObject({ phase: "available", detection: { language: "en", isForeign: true } });
    expect(h.calls.filter((entry) => entry.startsWith("detect:"))).toHaveLength(2);
  });

  it("模型请求尚未返回时刷新，旧译文不落到新文档", async () => {
    h.delays = [90];
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, enabled: true, providerId: "prov-1", model: "translate-mini",
    });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    await waitForCall("prepare");
    for (let i = 0; i < 100 && h.requests.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
    expect(h.requests).toHaveLength(1);
    reloadPage();
    const cancelled = await waitFor("cancelled");
    expect(cancelled.progress).toBeNull();
    expect(h.page.translated.size).toBe(0);
    expect(h.page.applyCalls).toHaveLength(0);
  });

  it("翻译途中刷新并重新检测，旧任务停止且不会继续回填", async () => {
    h.segments = Array.from({ length: 60 }, (_, id) => ({ id, text: `Sentence ${id}` }));
    h.delays = [0, 300];
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, enabled: true, providerId: "prov-1", model: "translate-mini",
    });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    await waitUntil((state) => state.phase === "translating" && (state.progress as { done?: number } | null)?.done === 48);
    expect(h.page.applyCalls).toHaveLength(1);
    reloadPage();
    const inspected = await call<Record<string, unknown>>("translation:inspect", { tabId: "tab-1", url: TAB_URL });
    expect(inspected).toMatchObject({ phase: "available", progress: null, detection: { language: "en", isForeign: true } });
    expect(h.page.translated.size).toBe(0);
    expect(h.page.applyCalls).toHaveLength(1);
    expect(h.started).toBe(2);
  });

  it("跨批次、跨标签页共享一路节流，请求按最小间隔依次发出", async () => {
    h.policy = { ...h.policy, minIntervalMs: 30 };
    setup();
    h.segments = Array.from({ length: 60 }, (_, id) => ({ id, text: `Sentence ${id}` }));
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini",
    });
    await Promise.all([
      call("translation:start", { tabId: "tab-1", url: TAB_URL }),
      call("translation:start", { tabId: "tab-2", url: TAB_URL }),
    ]);
    await Promise.all([waitFor("translated", "tab-1"), waitFor("translated", "tab-2")]);
    expect(h.started).toBe(4);
    expect(h.maxInFlight).toBe(1);
    const gaps = h.timestamps.slice(1).map((time, index) => time - h.timestamps[index]);
    expect(gaps.every((gap) => gap >= 25)).toBe(true);
  });

  it("上游 403 只请求一次，停止其余批次和标签页，冷却期内不自动重试", async () => {
    setup({ ...h.policy, accessCooldownMs: 55 });
    h.segments = Array.from({ length: 60 }, (_, id) => ({ id, text: `Sentence ${id}` }));
    h.failures = [new Error("LLM 调用失败（重试 0 次后放弃）：HTTP 403: 该账号存在异常活动，访问权限已被暂时限制。")];
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini",
    });
    await Promise.all([
      call("translation:start", { tabId: "tab-1", url: TAB_URL }),
      call("translation:start", { tabId: "tab-2", url: TAB_URL }),
    ]);
    const failed = await waitFor("error", "tab-1");
    const failedOther = await waitFor("error", "tab-2");
    expect(h.started).toBe(1);
    expect(String(failed.error)).toContain("异常活动");
    expect(String(failed.error)).toContain("暂停翻译请求");
    expect(String(failedOther.error)).toMatch(/暂停翻译请求|HTTP 403/);
    const blocked = await call<Record<string, unknown>>("translation:start", { tabId: "tab-1", url: TAB_URL });
    expect(blocked.phase).toBe("error");
    expect(h.started).toBe(1);
    // 冷却结束只允许用户再次手动触发，不产生后台自动重试。
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(h.started).toBe(1);
    const again = await call<Record<string, unknown>>("translation:start", { tabId: "tab-1", url: TAB_URL });
    expect(again.phase).toBe("translating");
    await waitFor("translated", "tab-1");
    expect(h.started).toBe(3);
  });

  it("上游 429/5xx 不自动重试且冷却递增，不无限刷新供应商额度", async () => {
    setup({ ...h.policy, rateLimitCooldownMs: 120, serverCooldownMs: 120 });
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini",
    });
    h.failures = [
      new Error("LLM 调用失败（重试 0 次后放弃）：HTTP 429: rate limit exceeded"),
      new Error("LLM 调用失败（重试 0 次后放弃）：HTTP 503: upstream overloaded"),
    ];
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    const first = await waitFor("error");
    expect(h.started).toBe(1);
    expect(String(first.error)).toContain("rate limit exceeded");
    await new Promise((resolve) => setTimeout(resolve, 140));
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    const second = await waitFor("error");
    expect(h.started).toBe(2);
    expect(String(second.error)).toContain("upstream overloaded");
    // 第二次按连续故障把冷却翻倍（120ms → 240ms），立即重开不会发出第三个请求。
    h.failures.push(null);
    h.delays = [0, 0, 0];
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    expect(await call<Record<string, unknown>>("translation:getState", { tabId: "tab-1" })).toMatchObject({ phase: "error" });
    expect(h.started).toBe(2);
  });

  it("模型回复解析失败时只在有界深度内拆分，不把坏回复放大成请求风暴", async () => {
    h.segments = Array.from({ length: 60 }, (_, id) => ({ id, text: `Sentence ${id}` }));
    h.replies = ["not json", "not json", "not json", "not json", "not json", "not json"];
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini",
    });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    const failed = await waitFor("error");
    expect(String(failed.error)).toContain("格式无法解析");
    // 60 → 30 → 15：两层拆分后停止；第一支失败即整体中止，不请求另一支。
    expect(h.started).toBe(3);
    expect(h.maxInFlight).toBe(1);
  });

  it("遗漏补译仍缺一段时用纯文本协议兜底，不丢整批进度", async () => {
    h.segments = [{ id: 0, text: "One" }, { id: 1, text: "Two" }, { id: 2, text: "Three" }];
    h.replies = [
      JSON.stringify({ translations: [{ i: 0, t: "一" }] }),
      JSON.stringify({ translations: [{ i: 2, t: "三" }] }),
      "二",
    ];
    await call("translation:saveConfig", {
      ...DEFAULT_TRANSLATION_CONFIG, providerId: "prov-1", model: "translate-mini",
    });
    await call("translation:start", { tabId: "tab-1", url: TAB_URL });
    const done = await waitFor("translated");
    expect(done.phase).toBe("translated");
    expect(h.started).toBe(3);
    expect([...h.page.translated.entries()].sort(([a], [b]) => a - b)).toEqual([[0, "一"], [1, "二"], [2, "三"]]);
    expect(String(h.requests[2].messages[0].content)).toContain("do not return JSON");
  });
});
