/**
 * 网页翻译域：保存独立模型偏好、检测页面语言、用所选模型分批翻译并回填页面。
 * 页面侧桥由浏览器 preload 暴露为 window.__loopsoarTranslate；本域只执行受控脚本，
 * 不修改聊天当前模型，不把页面正文写入日志或配置。
 */
import fs from "node:fs";
import path from "node:path";
import {
  TranslationConfigSchema,
  type TranslationConfig,
  type TranslationDetection,
  type TranslationPageState,
  type TranslationPhase,
} from "loopsoar-contracts/schemas";
import type { LlmClient, LlmMessage } from "loopsoar-core/llm";
import { handleTrusted, type TrustedIpcDeps } from "../trustedIpc.js";
import type { ProviderItem } from "../providerStore.js";

interface BrowserLike {
  executeScript(script: string, sessionId?: string, tabId?: string): Promise<unknown>;
  currentSessionId(): string;
}
interface TranslationDeps extends TrustedIpcDeps {
  configDir: string;
  getBrowser: () => BrowserLike | undefined | null;
  providers: { list(): ProviderItem[] };
  buildLlmForProvider: (
    item: ProviderItem,
    sessionId?: string,
    options?: { maxRetries?: number },
  ) => LlmClient | undefined;
  /** 仅用于测试注入较短的节流/冷却时间；生产使用默认值。 */
  requestPolicy?: Partial<TranslationRequestPolicy>;
}

export interface PageSegment { id: number; text: string }
export interface TranslationGroup { id: number; ids: number[]; text: string }

export interface TranslationRequestPolicy {
  /** 同一供应商任意两次翻译请求的最小间隔（跨批次、跨标签页共享）。 */
  minIntervalMs: number;
  /** 上游限流、服务端故障、拒绝访问时的基础熔断时间；连续违规指数增长。 */
  rateLimitCooldownMs: number;
  serverCooldownMs: number;
  accessCooldownMs: number;
  /** 连续正常请求达到该时长后清除连续违规计数。 */
  recoveryMs: number;
}

export const DEFAULT_TRANSLATION_REQUEST_POLICY: TranslationRequestPolicy = {
  minIntervalMs: 2_000,
  rateLimitCooldownMs: 15_000,
  serverCooldownMs: 5_000,
  accessCooldownMs: 5 * 60_000,
  recoveryMs: 10 * 60_000,
};

interface PreparedPage {
  detection?: TranslationDetection;
  segments?: PageSegment[];
  total?: number;
  translated?: number;
}

export const DEFAULT_TRANSLATION_CONFIG: TranslationConfig = {
  enabled: true,
  showPrompt: true,
  silent: false,
  providerId: null,
  model: "",
  targetLanguage: "zh-CN",
  displayMode: "bilingual",
  reasoningEffort: "",
};

const LANGUAGE_NAMES: Record<string, string> = {
  "zh-CN": "Simplified Chinese (简体中文)", "zh-TW": "Traditional Chinese (繁體中文)",
  en: "English", ja: "Japanese (日本語)", ko: "Korean (한국어)", fr: "French (Français)",
  de: "German (Deutsch)", es: "Spanish (Español)", pt: "Portuguese (Português)",
  ru: "Russian (Русский)", ar: "Arabic (العربية)",
};
const CONFIG_FILE = "translation.json";
const MAX_TRANSLATE_SEGMENTS = 1600;
/** 每批字符/条数上限：减少模型往返，同时避免一次输出过长被截断。 */
const BATCH_CHARS = 4000;
const BATCH_SIZE = 48;
/**
 * 一次只发一个翻译请求。此前 4 路并发会在点一次翻译时瞬时打满上游，
 * AI 供应商容易将其识别为脚本滥用并对账号限流/风控。
 */
export const TRANSLATION_CONCURRENCY = 1;
const TRANSLATION_MAX_TOKENS = 6144;
/** 单个批次（含遗漏补译、失败拆分与纯文本兜底）最多发出的请求数，避免异常供应商放大请求。 */
const MAX_TRANSLATE_REQUESTS_PER_BATCH = 12;
/** 完全无法解析时最多向下拆分两层（48 → 24 → 12），仍失败就交给用户手动重试。 */
const MAX_TRANSLATE_SPLIT_DEPTH = 2;
const PHASE_KEEP: ReadonlySet<TranslationPhase> = new Set(["translating", "translated", "partial"]);
/** 页面文档在请求飞行中已被替换：旧译文不能回填到新文档。 */
class PageDocumentChanged extends Error {
  constructor() {
    super("page document changed");
    this.name = "PageDocumentChanged";
  }
}

function isHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function idleState(tabId: string, url = ""): TranslationPageState {
  return { tabId, url, phase: "idle", detection: null, progress: null, error: null, revision: 0 };
}

function normalizeDetection(raw: unknown): TranslationDetection | null {
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const language = typeof data.language === "string" && /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.test(data.language) ? data.language : "und";
  const rawConfidence = typeof data.confidence === "number" && Number.isFinite(data.confidence) ? data.confidence : 0;
  const sampleLength = typeof data.sampleLength === "number" && Number.isFinite(data.sampleLength) ? Math.max(0, Math.floor(data.sampleLength)) : 0;
  return {
    language, confidence: Math.max(0, Math.min(1, rawConfidence)), isForeign: data.isForeign === true,
    sampleLength, ...(typeof data.title === "string" && data.title ? { title: data.title.slice(0, 1000) } : {}),
  };
}

/** 把页面文本节点分批：同时限制条数与字符数，单条超长文本独占一批。 */
export function batchTranslationSegments(segments: PageSegment[]): PageSegment[][] {
  const batches: PageSegment[][] = [];
  let current: PageSegment[] = [];
  let chars = 0;
  for (const segment of segments) {
    const length = segment.text.length;
    if (current.length > 0 && (current.length >= BATCH_SIZE || chars + length > BATCH_CHARS)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(segment);
    chars += length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/**
 * 同一页里重复的文案（导航、页脚、重复卡片）只送译一次，完成后一次回填到所有对应节点。
 * id 仍取第一处出现的节点，便于模型返回按原 id 精确对应。
 */
export function groupTranslationSegments(segments: PageSegment[]): TranslationGroup[] {
  const groups: TranslationGroup[] = [];
  const byText = new Map<string, TranslationGroup>();
  for (const segment of segments) {
    const existing = byText.get(segment.text);
    if (existing) {
      existing.ids.push(segment.id);
      continue;
    }
    const group: TranslationGroup = { id: segment.id, ids: [segment.id], text: segment.text };
    byText.set(segment.text, group);
    groups.push(group);
  }
  return groups;
}

type ProviderStressKind = "rate" | "server" | "access";
interface GateWaiter {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  signal: AbortSignal;
  onAbort: () => void;
}
interface ProviderGate {
  busy: boolean;
  waiters: GateWaiter[];
  nextAllowedAt: number;
  blockedUntil: number;
  blockedCause: string;
  strikes: number;
  lastStressAt: number;
  timer: ReturnType<typeof setTimeout> | null;
}

function abortError(): Error {
  return new DOMException("Aborted", "AbortError");
}

function formatCooldown(ms: number): string {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  if (seconds >= 3600) return `${Math.ceil(seconds / 3600)} 小时`;
  if (seconds >= 60) return `${Math.ceil(seconds / 60)} 分钟`;
  return `${seconds} 秒`;
}

/** 只分类供应商/传输层失败；解析错误不会触发供应商熔断。 */
function providerStressKind(message: string): ProviderStressKind | null {
  if (/\bHTTP\s+(?:400|401|402|403|404|405|409|410|422)\b/i.test(message)) return "access";
  if (/异常活动|访问权限.*(?:受限|禁用)|(?:账号|账户).*(?:封禁|受限|风险)|suspicious (?:activity|traffic)|account.*(?:suspend|restrict)|risk.?control/i.test(message)) return "access";
  if (/\bHTTP\s+429\b/i.test(message) || /rate.?limit|too many requests|限流/i.test(message)) return "rate";
  if (/\bHTTP\s+(?:408|500|502|503|504|529)\b/i.test(message)
    || /timeout|timed out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|overload|socket hang up|connection (?:closed|reset)/i.test(message)) return "server";
  return null;
}

/**
 * 翻译请求的单飞队列 + 节流 + 熔断。
 * - 按供应商共享：多个批次、多个标签页不会同时请求同一个账号；
 * - 任意两次开始至少间隔 minIntervalMs；
 * - 上游限流/拒绝/故障后拒绝后续排队请求并进入指数退避，不自动重试。
 */
class ProviderRequestPacer {
  private readonly gates = new Map<string, ProviderGate>();
  private readonly policy: TranslationRequestPolicy;

  constructor(overrides?: Partial<TranslationRequestPolicy>) {
    this.policy = { ...DEFAULT_TRANSLATION_REQUEST_POLICY, ...(overrides ?? {}) };
  }

  private gate(providerId: string): ProviderGate {
    let gate = this.gates.get(providerId);
    if (!gate) {
      gate = {
        busy: false, waiters: [], nextAllowedAt: 0, blockedUntil: 0, blockedCause: "",
        strikes: 0, lastStressAt: 0, timer: null,
      };
      this.gates.set(providerId, gate);
    }
    return gate;
  }

  private blockedText(gate: ProviderGate, now: number): string {
    const wait = formatCooldown(gate.blockedUntil - now);
    const cause = gate.blockedCause.replace(/[。.！!？?\s]+$/u, "");
    return `${cause}。为避免继续触发供应商风控，已停止自动重试并暂停翻译请求；约 ${wait}后可手动重新翻译`;
  }

  /** 任务开始前检查熔断，冷却期间不创建请求。 */
  blockedReason(providerId: string): string | null {
    const gate = this.gates.get(providerId);
    if (!gate) return null;
    const now = Date.now();
    return now < gate.blockedUntil ? this.blockedText(gate, now) : null;
  }

  acquire(providerId: string, signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) return Promise.reject(abortError());
    const gate = this.gate(providerId);
    return new Promise<() => void>((resolve, reject) => {
      const waiter: GateWaiter = {
        resolve, reject, signal, onAbort: () => undefined,
      };
      waiter.onAbort = () => {
        const index = gate.waiters.indexOf(waiter);
        if (index < 0) return;
        gate.waiters.splice(index, 1);
        signal.removeEventListener("abort", waiter.onAbort);
        reject(abortError());
        this.pump(providerId, gate);
      };
      signal.addEventListener("abort", waiter.onAbort, { once: true });
      gate.waiters.push(waiter);
      this.pump(providerId, gate);
    });
  }

  private clearTimer(gate: ProviderGate): void {
    if (gate.timer === null) return;
    clearTimeout(gate.timer);
    gate.timer = null;
  }

  private detach(waiter: GateWaiter): void {
    waiter.signal.removeEventListener("abort", waiter.onAbort);
  }

  private pump(providerId: string, gate: ProviderGate): void {
    if (gate.busy) return;
    this.clearTimer(gate);
    if (gate.waiters.length === 0) return;
    const now = Date.now();
    if (now < gate.blockedUntil) {
      const waiters = gate.waiters.splice(0);
      for (const waiter of waiters) {
        this.detach(waiter);
        waiter.reject(new Error(this.blockedText(gate, now)));
      }
      return;
    }
    const wait = gate.nextAllowedAt - now;
    if (wait > 0) {
      gate.timer = setTimeout(() => {
        gate.timer = null;
        this.pump(providerId, gate);
      }, wait);
      return;
    }
    const waiter = gate.waiters.shift();
    if (!waiter) return;
    this.detach(waiter);
    gate.busy = true;
    gate.nextAllowedAt = now + Math.max(0, this.policy.minIntervalMs);
    let released = false;
    waiter.resolve(() => {
      if (released) return;
      released = true;
      gate.busy = false;
      this.pump(providerId, gate);
    });
  }

  /** 成功只记录健康信号；连续故障计数需经过 recoveryMs 的干净期才清零。 */
  noteSuccess(providerId: string): void {
    const gate = this.gates.get(providerId);
    if (!gate || gate.strikes === 0) return;
    if (Date.now() - gate.lastStressAt >= Math.max(0, this.policy.recoveryMs)) {
      gate.strikes = 0;
      gate.lastStressAt = 0;
    }
  }

  /** 标记供应商压力并延长熔断；返回带准确冷却时长的错误供当前任务展示。 */
  observeFailure(providerId: string, error: unknown): Error {
    const original = error instanceof Error ? error : new Error(String(error ?? "翻译请求失败"));
    if (original.name === "AbortError") return original;
    const kind = providerStressKind(original.message);
    if (!kind) return original;
    const gate = this.gate(providerId);
    const now = Date.now();
    if (gate.strikes > 0 && now - gate.lastStressAt >= Math.max(0, this.policy.recoveryMs)) gate.strikes = 0;
    gate.strikes += 1;
    gate.lastStressAt = now;
    const base = kind === "access"
      ? this.policy.accessCooldownMs
      : kind === "rate" ? this.policy.rateLimitCooldownMs : this.policy.serverCooldownMs;
    const cooldown = Math.max(0, base) * (2 ** Math.min(gate.strikes - 1, 5));
    gate.blockedUntil = Math.max(gate.blockedUntil, now + cooldown);
    const message = original.message.replace(/^(?:LLM 调用失败|上游错误)（重试 0 次后放弃）：/, "");
    gate.blockedCause = message.slice(0, 600) || (kind === "access" ? "供应商拒绝访问" : "供应商暂时不可用");
    return new Error(this.blockedText(gate, now));
  }
}

type TranslationRecord = { id: number; text: string };

function translationId(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isSafeInteger(raw) ? raw : null;
  if (typeof raw === "string" && /^\s*\d+\s*$/.test(raw)) {
    const id = Number(raw);
    return Number.isSafeInteger(id) ? id : null;
  }
  return null;
}

function recordText(rec: Record<string, unknown>): string | null {
  for (const key of ["t", "text", "translation", "translated", "value", "target", "result"]) {
    const value = rec[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

/** 从模型返回的任意 JSON 形状中收集「本批 id → 译文」，不信任未请求的 id。 */
function collectTranslations(
  value: unknown,
  allowed: Set<number>,
  expectedIds: number[],
  out: Map<number, string>,
  depth = 0,
): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        collectTranslations(JSON.parse(trimmed), allowed, expectedIds, out, depth + 1);
      } catch {
        // 普通译文恰好以括号开头时按文本处理，不在这里丢掉。
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === "string") && value.length > 0) {
      value.forEach((text, index) => {
        const id = expectedIds[index];
        if (id !== undefined && allowed.has(id) && text.trim() && !out.has(id)) out.set(id, text);
      });
      return;
    }
    for (const item of value) {
      if (Array.isArray(item) && item.length >= 2) {
        const id = translationId(item[0]);
        const text = typeof item[1] === "string" ? item[1] : null;
        if (id !== null && allowed.has(id) && text && text.trim() && !out.has(id)) out.set(id, text);
        continue;
      }
      collectTranslations(item, allowed, expectedIds, out, depth + 1);
    }
    return;
  }
  if (typeof value !== "object") return;
  const rec = value as Record<string, unknown>;
  const rawId = rec.i ?? rec.id ?? rec.index ?? rec.segment ?? rec.segmentId;
  const id = translationId(rawId);
  if (id !== null && allowed.has(id)) {
    const text = recordText(rec);
    if (text !== null && !out.has(id)) out.set(id, text);
  }
  for (const key of ["translations", "results", "items", "data", "segments", "output"]) {
    if (key in rec) collectTranslations(rec[key], allowed, expectedIds, out, depth + 1);
  }
  for (const [key, mapped] of Object.entries(rec)) {
    const mappedId = translationId(key);
    if (mappedId === null || !allowed.has(mappedId) || out.has(mappedId)) continue;
    if (typeof mapped === "string" && mapped.trim()) {
      if (!["i", "id", "index", "segment", "segmentId", "text", "translation"].includes(key)) out.set(mappedId, mapped);
    } else if (mapped && typeof mapped === "object" && !Array.isArray(mapped)) {
      const text = recordText(mapped as Record<string, unknown>);
      if (text !== null) out.set(mappedId, text);
    }
  }
}

/** 转义字符串字面量里未转义的换行/制表符；模型把译文多行直接塞进 JSON 时很常见。 */
function escapeControlCharsInStrings(text: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const char of text) {
    if (inString) {
      if (escaped) {
        escaped = false;
        out += char;
      } else if (char === "\\") {
        escaped = true;
        out += char;
      } else if (char === '"') {
        inString = false;
        out += char;
      } else if (char === "\n") out += "\\n";
      else if (char === "\r") out += "\\r";
      else if (char === "\t") out += "\\t";
      else out += char;
    } else {
      if (char === '"') inString = true;
      out += char;
    }
  }
  return out;
}

/** 外层数组被 max_tokens 截断时，逐个提取已闭合的对象，保留已完成译文。 */
function balancedObjects(text: string): string[] {
  const starts: number[] = [];
  const objects: string[] = [];
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") starts.push(index);
    else if (char === "}" && starts.length > 0) {
      const start = starts.pop() as number;
      objects.push(text.slice(start, index + 1));
    }
  }
  // 内层记录先于外层对象；短候选优先，解析成功的优先，避免大外层半截干扰。
  return objects.sort((a, b) => a.length - b.length);
}

function collectRawMapPairs(text: string, allowed: Set<number>, out: Map<number, string>): void {
  const pair = /"(\d+)"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  for (const match of text.matchAll(pair)) {
    const id = translationId(match[1]);
    if (id === null || !allowed.has(id) || out.has(id)) continue;
    try {
      const textValue = JSON.parse(`"${match[2]}"`) as unknown;
      if (typeof textValue === "string" && textValue.trim()) out.set(id, textValue);
    } catch {
      // 无效转义不接纳，等下一轮恢复请求重试。
    }
  }
}

/**
 * 宽松解析模型返回的 JSON，但只接纳本批明确要求的 id。
 * 支持：```json 代码块、前后夹杂解释文字、顶层数组/数字键映射/translations 对象、
 * 多段 JSON、未转义换行、以及被 max_tokens 截断但仍闭合的尾部记录。
 */
export function parseTranslationReply(raw: string, expectedIds: number[]): Map<number, string> {
  const out = new Map<number, string>();
  const allowed = new Set(expectedIds);
  if (!raw || allowed.size === 0) return out;
  const clean = raw.replace(/^\uFEFF/, "").trim();
  const candidates: string[] = [];
  const push = (candidate: string | undefined): void => {
    const trimmed = candidate?.trim() ?? "";
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };
  for (const match of clean.matchAll(/```(?:json|JSON)?\s*([\s\S]*?)(?:```|$)/g)) push(match[1]);
  push(clean);
  const objStart = clean.indexOf("{");
  const objEnd = clean.lastIndexOf("}");
  if (objStart >= 0 && objEnd > objStart) push(clean.slice(objStart, objEnd + 1));
  const arrStart = clean.indexOf("[");
  const arrEnd = clean.lastIndexOf("]");
  if (arrStart >= 0 && arrEnd > arrStart) push(clean.slice(arrStart, arrEnd + 1));

  for (const candidate of candidates) {
    if (out.size === expectedIds.length) return out;
    const variants = [candidate];
    const escaped = escapeControlCharsInStrings(candidate);
    if (escaped !== candidate) variants.push(escaped);
    for (const variant of variants) {
      try {
        collectTranslations(JSON.parse(variant), allowed, expectedIds, out);
      } catch {
        // 继续尝试截断恢复与映射提取
      }
    }
    if (out.size === expectedIds.length) return out;
    for (const objectText of balancedObjects(candidate)) {
      if (out.size === expectedIds.length) return out;
      for (const variant of [objectText, escapeControlCharsInStrings(objectText)]) {
        try {
          collectTranslations(JSON.parse(variant), allowed, expectedIds, out);
        } catch {
          // 这段对象自身仍然破损；外层扫描继续找已闭合的内层记录。
        }
      }
    }
    collectRawMapPairs(candidate, allowed, out);
  }
  return out;
}

export function registerTranslationDomain(deps: TranslationDeps): void {
  const file = path.join(deps.configDir, CONFIG_FILE);
  const states = new Map<string, TranslationPageState>();
  const jobs = new Map<string, AbortController>();
  const inspecting = new Map<string, { url: string; promise: Promise<TranslationPageState> }>();
  /** 每个标签最近一次已确认的页面文档标识；与 URL 一起区分同址刷新与 SPA 路由。 */
  const documents = new Map<string, string>();
  /** 每次独立检测的代次：较早发起的检测即使在网络/IPC 上晚返回，也不能覆盖新导航的结果。 */
  const inspectionEpochs = new Map<string, number>();
  let inspectionSequence = 0;
  // 整个域共用一个调度器：同供应商的所有标签页、重试/续译共用串行节流与熔断状态。
  const requestPacer = new ProviderRequestPacer(deps.requestPolicy);
  let revision = 0;
  const nextInspection = (tabId: string): number => {
    const epoch = ++inspectionSequence;
    inspectionEpochs.set(tabId, epoch);
    return epoch;
  };

  const readConfig = (): TranslationConfig => {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      if (parsed && typeof parsed === "object") {
        const checked = TranslationConfigSchema.safeParse({ ...DEFAULT_TRANSLATION_CONFIG, ...(parsed as object) });
        if (checked.success) return checked.data;
      }
    } catch {
      // 首次使用或损坏的配置按默认值处理
    }
    return { ...DEFAULT_TRANSLATION_CONFIG };
  };

  const writeConfig = (config: TranslationConfig): void => {
    fs.mkdirSync(deps.configDir, { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, "utf8");
    fs.renameSync(tmp, file);
  };

  const putState = (tabId: string, url: string, patch: Partial<Omit<TranslationPageState, "tabId" | "url" | "revision">>): TranslationPageState => {
    const previous = states.get(tabId);
    const base = previous && previous.url === url ? previous : idleState(tabId, url);
    const next: TranslationPageState = { ...base, ...patch, tabId, url, revision: ++revision };
    states.set(tabId, next);
    if (states.size > 100) {
      const oldest = states.keys().next().value as string | undefined;
      if (oldest && oldest !== tabId) states.delete(oldest);
    }
    return next;
  };

  const stopJob = (tabId: string): boolean => {
    const controller = jobs.get(tabId);
    if (!controller) return false;
    jobs.delete(tabId);
    controller.abort();
    return true;
  };

  const runPage = async (tabId: string, script: string): Promise<Record<string, unknown> | null> => {
    const browser = deps.getBrowser();
    if (!browser) return { __error: "浏览器宿主尚未就绪" };
    try {
      // 不传当前聊天会话：用户标签属于独立的 USER_TABS_SESSION。省略会话、只给全局唯一 tabId，让宿主按标签查找。
      const result = await browser.executeScript(script, undefined, tabId);
      return result && typeof result === "object" ? (result as Record<string, unknown>) : null;
    } catch (error) {
      return { __error: error instanceof Error ? error.message : String(error) };
    }
  };

  const pageCall = (method: string, ...args: unknown[]): string => {
    const encoded = args.map((arg) => JSON.stringify(arg)).join(",");
    return `(async()=>{try{if(!window.__loopsoarTranslate)return {__missing:true};return await window.__loopsoarTranslate.${method}(${encoded});}catch(e){return {__error:String(e&&e.message||e)};}})()`;
  };

  const failureOf = (result: Record<string, unknown> | null): string | null => {
    if (!result) return "页面没有返回翻译数据";
    if (result.__missing === true) return "当前页面尚未就绪，请稍后再试";
    if (typeof result.__error === "string") return result.__error;
    return null;
  };

  const inspect = (tabId: string, url: string): Promise<TranslationPageState> => {
    const active = inspecting.get(tabId);
    if (active && active.url === url) return active.promise;
    const previous = states.get(tabId);
    const epoch = nextInspection(tabId);
    const promise = (async (): Promise<TranslationPageState> => {
      const current = (): TranslationPageState | undefined => {
        const latest = states.get(tabId);
        return inspectionEpochs.get(tabId) === epoch ? latest : undefined;
      };
      if (previous && previous.url === url && PHASE_KEEP.has(previous.phase)) {
        const expectedDocument = documents.get(tabId);
        // start() 已排入队列、prepare 尚未回报文档标识：保留进行中的任务。
        if (previous.phase === "translating" && jobs.has(tabId) && !expectedDocument) return previous;
        if (!expectedDocument) return previous;
        // URL 相同不代表还是同一份文档（刷新/重新打开）。只有运行时确认文档标识未变才复用进度。
        const live = await runPage(tabId, pageCall("status"));
        if (inspectionEpochs.get(tabId) !== epoch) return states.get(tabId) ?? idleState(tabId, url);
        if (!failureOf(live) && live && live.documentId === expectedDocument) return previous;
        // 当前活跃检测可能已被刷新后的新调用取代；旧调用不再动任务或状态。
        if (states.get(tabId) !== previous) return states.get(tabId) ?? idleState(tabId, url);
      }
      let restoring: Promise<unknown> | null = null;
      if (previous) {
        // 同 URL 的旧文档已失效，或 SPA 换了路由：两种情况下旧任务都不能继续回填。
        stopJob(tabId);
        documents.delete(tabId);
        // SPA 路由切换沿用同一文档：先恢复旧页面的原文，再把新路由当原文检测。
        if (previous.url !== url && isHttpUrl(previous.url) && (
          previous.phase === "translating" || previous.phase === "translated" || previous.phase === "partial" || previous.phase === "cancelled" || previous.phase === "error"
        )) {
          restoring = runPage(tabId, pageCall("restore"));
        }
      }
      if (!isHttpUrl(url)) return putState(tabId, url, { phase: "unsupported", detection: null, progress: null, error: null });
      putState(tabId, url, { phase: "detecting", detection: previous?.url === url ? previous.detection : null, progress: null, error: null });
      if (restoring) await restoring;
      if (inspectionEpochs.get(tabId) !== epoch) return states.get(tabId) ?? idleState(tabId, url);
      const raw = await runPage(tabId, pageCall("detect", readConfig().targetLanguage));
      if (!current()) return states.get(tabId) ?? idleState(tabId, url);
      const latest = states.get(tabId);
      if (!latest || latest.url !== url || latest.phase !== "detecting") return latest ?? idleState(tabId, url);
      const documentId = raw && typeof raw.documentId === "string" ? raw.documentId : null;
      if (documentId) {
        // 检测期间如果又发生同址刷新，旧文档的结果不能挂到新页上；回到 idle 让界面按退避节奏再检一次。
        const confirmed = await runPage(tabId, pageCall("status"));
        if (inspectionEpochs.get(tabId) !== epoch) return states.get(tabId) ?? idleState(tabId, url);
        if (failureOf(confirmed) || confirmed?.documentId !== documentId) {
          documents.delete(tabId);
          return putState(tabId, url, { phase: "idle", detection: null, progress: null, error: null });
        }
        documents.set(tabId, documentId);
      }
      const error = failureOf(raw);
      if (error) return putState(tabId, url, { phase: "unsupported", detection: null, error: null });
      const detection = normalizeDetection(raw);
      if (!detection || detection.sampleLength < 20) return putState(tabId, url, { phase: "unsupported", detection, error: null });
      return putState(tabId, url, { phase: detection.isForeign ? "available" : "same", detection, error: null });
    })();
    inspecting.set(tabId, { url, promise });
    void promise.finally(() => {
      if (inspecting.get(tabId)?.promise === promise) inspecting.delete(tabId);
    }).catch(() => undefined);
    return promise;
  };

  const readResult = (raw: unknown): PreparedPage => {
    if (!raw || typeof raw !== "object") return {};
    const rec = raw as Record<string, unknown>;
    const segments: PageSegment[] = [];
    if (Array.isArray(rec.segments)) {
      for (const item of rec.segments.slice(0, MAX_TRANSLATE_SEGMENTS)) {
        if (!item || typeof item !== "object") continue;
        const row = item as Record<string, unknown>;
        if (typeof row.id === "number" && Number.isInteger(row.id) && typeof row.text === "string" && row.text.trim()) {
          segments.push({ id: row.id, text: row.text });
        }
      }
    }
    const total = typeof rec.total === "number" && Number.isFinite(rec.total)
      ? Math.min(MAX_TRANSLATE_SEGMENTS, Math.max(segments.length, Math.floor(rec.total)))
      : segments.length;
    const translated = typeof rec.translated === "number" && Number.isFinite(rec.translated)
      ? Math.min(total, Math.max(0, Math.floor(rec.translated)))
      : undefined;
    return {
      detection: normalizeDetection(rec.detection) ?? undefined,
      segments,
      total,
      ...(translated === undefined ? {} : { translated }),
    };
  };

  const invokeTextOnce = async (client: LlmClient, messages: LlmMessage[], signal: AbortSignal, effort: string): Promise<string> => {
    let text = "";
    // 只在用户选择了档位时发送；空串沿用供应商默认，不改变聊天模型与偏好。
    const request = { messages, maxTokens: TRANSLATION_MAX_TOKENS, signal, ...(effort ? { reasoningEffort: effort } : {}) };
    for await (const chunk of client.invoke(request)) {
      if (chunk.kind === "text") text += chunk.text;
      else if (chunk.kind === "error") throw new Error(chunk.message || "翻译模型调用失败");
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    }
    return text;
  };

  const translateText = async (
    client: LlmClient,
    messages: LlmMessage[],
    signal: AbortSignal,
    effort: string,
    providerId: string,
  ): Promise<string> => {
    // 客户端以 maxRetries: 0 构建；翻译层也不再自动重试，避免两层重试叠乘。
    const release = await requestPacer.acquire(providerId, signal);
    try {
      const text = await invokeTextOnce(client, messages, signal, effort);
      requestPacer.noteSuccess(providerId);
      return text;
    } catch (error) {
      if (signal.aborted) throw error;
      throw requestPacer.observeFailure(providerId, error);
    } finally {
      release();
    }
  };

  const promptFor = (
    items: PageSegment[],
    target: TranslationConfig["targetLanguage"],
    repair = false,
  ): LlmMessage[] => {
    const language = LANGUAGE_NAMES[target] ?? target;
    const system = [
      `You are Loopsoar's in-page translation engine. Translate each input segment into ${language}.`,
      "Return ONLY valid JSON, with no markdown fences or commentary.",
      'Schema: {"translations":[{"i":<integer id>,"t":"<translation>"}]}. Include every input id exactly once.',
      "Translate the complete meaning naturally and concisely. Preserve names, numbers, URLs, code tokens, placeholders and HTML entities.",
      "If a segment is already in the target language, return it unchanged. Never merge, omit, summarize or explain segments.",
      "JSON strings must be valid: escape every double quote as \\\" and every line break as \\n.",
      ...(repair
        ? ["IMPORTANT: The previous reply was invalid JSON or omitted some requested ids. Return ONLY the requested items, each id exactly once, with no extra text."]
        : []),
    ].join("\n");
    const input = JSON.stringify(items.map((item) => ({ i: item.id, text: item.text })));
    return [{ role: "system", content: system }, { role: "user", content: `Translate this JSON array:\n${input}` }];
  };

  const promptForPlain = (item: PageSegment, target: TranslationConfig["targetLanguage"]): LlmMessage[] => {
    const language = LANGUAGE_NAMES[target] ?? target;
    return [
      {
        role: "system",
        content: [
          `Translate one web page segment into ${language}.`,
          "Return ONLY the translated text; do not return JSON, labels, quotes, markdown fences or commentary.",
          "Preserve names, numbers, URLs, code tokens, placeholders and HTML entities. If already in the target language, return it unchanged.",
        ].join("\n"),
      },
      { role: "user", content: item.text },
    ];
  };

  const translateGroup = async (
    client: LlmClient,
    items: PageSegment[],
    target: TranslationConfig["targetLanguage"],
    signal: AbortSignal,
    effort: string,
    providerId: string,
    depth = 0,
    budget: { remaining: number } = { remaining: MAX_TRANSLATE_REQUESTS_PER_BATCH },
  ): Promise<Map<number, string>> => {
    if (items.length === 0) return new Map();
    const merged = new Map<number, string>();
    const takeRequest = (): void => {
      if (budget.remaining <= 0) {
        throw new Error("翻译模型多次未能返回完整译文，已停止自动重试，请稍后手动重新翻译");
      }
      budget.remaining -= 1;
    };
    const askJson = async (batch: PageSegment[], repair: boolean): Promise<Map<number, string>> => {
      takeRequest();
      const raw = await translateText(client, promptFor(batch, target, repair), signal, effort, providerId);
      return parseTranslationReply(raw, batch.map((item) => item.id));
    };
    const absorb = (part: Map<number, string>): void => {
      for (const [id, text] of part) merged.set(id, text);
    };
    const stillMissing = (): PageSegment[] => items.filter((item) => !merged.has(item.id));

    const first = await askJson(items, false);
    absorb(first);
    let missing = stillMissing();
    if (missing.length === 0) return merged;

    // 单段请求没有拆分空间：先再给 JSON 一次机会，再用纯文本协议兜底（不再要求模型输出 JSON）。
    if (items.length === 1) {
      const retried = await askJson(items, true);
      absorb(retried);
      missing = stillMissing();
      if (missing.length > 0) {
        takeRequest();
        const rawPlain = await translateText(client, promptForPlain(items[0], target), signal, effort, providerId);
        let plain = rawPlain.trim();
        const fenced = /^```(?:text|txt)?\s*\n?([\s\S]*?)\n?```$/i.exec(plain);
        if (fenced) plain = fenced[1].trim();
        if (!plain) throw new Error("翻译模型返回的格式无法解析");
        if ((plain.startsWith("{") && plain.endsWith("}")) || (plain.startsWith("[") && plain.endsWith("]"))) {
          const salvaged = parseTranslationReply(plain, items.map((item) => item.id));
          const text = salvaged.get(items[0].id);
          if (!text) throw new Error("翻译模型返回的格式无法解析");
          plain = text;
        }
        merged.set(items[0].id, plain);
      }
      return merged;
    }

    // 部分成功：只补译遗漏的 id；已经拿到的译文直接保留，不让整批重来。
    if (first.size > 0) {
      const repaired = await askJson(missing, true);
      absorb(repaired);
      missing = stillMissing();
      if (missing.length === 0) return merged;
    }

    if (missing.length === 1) {
      // 该段已经历整批 + 遗漏补译两次 JSON 尝试，直接走纯文本兜底。
      const item = missing[0];
      takeRequest();
      const rawPlain = await translateText(client, promptForPlain(item, target), signal, effort, providerId);
      let plain = rawPlain.trim();
      const fenced = /^```(?:text|txt)?\s*\n?([\s\S]*?)\n?```$/i.exec(plain);
      if (fenced) plain = fenced[1].trim();
      if (!plain) throw new Error("翻译模型返回的格式无法解析");
      if ((plain.startsWith("{") && plain.endsWith("}")) || (plain.startsWith("[") && plain.endsWith("]"))) {
        const salvaged = parseTranslationReply(plain, [item.id]);
        const text = salvaged.get(item.id);
        if (!text) throw new Error("翻译模型返回的格式无法解析");
        plain = text;
      }
      merged.set(item.id, plain);
      return merged;
    }

    // 整批输出损坏（例如被 max_tokens 截断）时向下拆分；有层级与请求数双重上限，不会无限重试。
    if (depth >= MAX_TRANSLATE_SPLIT_DEPTH) {
      if (first.size === 0) throw new Error("翻译模型返回的格式无法解析");
      throw new Error("翻译模型遗漏了部分段落");
    }
    const mid = Math.ceil(missing.length / 2);
    for (const part of [missing.slice(0, mid), missing.slice(mid)]) {
      const translated = await translateGroup(client, part, target, signal, effort, providerId, depth + 1, budget);
      absorb(translated);
    }
    return merged;
  };

  handleTrusted(deps, "translation:getConfig", () => readConfig());

  handleTrusted(deps, "translation:saveConfig", async (payload) => {
    const config = TranslationConfigSchema.parse(payload);
    const normalized: TranslationConfig = { ...config, model: config.model.trim() };
    const previous = readConfig();
    const targetChanged = previous.targetLanguage !== normalized.targetLanguage;
    const modeChanged = previous.displayMode !== normalized.displayMode;
    const engineChanged = previous.providerId !== normalized.providerId
      || previous.model !== normalized.model
      || (previous.reasoningEffort ?? "") !== (normalized.reasoningEffort ?? "");
    writeConfig(normalized);

    if (targetChanged) {
      for (const tabId of new Set([...states.keys(), ...inspecting.keys()])) nextInspection(tabId);
      for (const controller of jobs.values()) controller.abort();
      jobs.clear();
      // 目标语言变化：先恢复已翻译页面的原文，清掉旧检测，再让 UI 检测并翻译到新目标语言。
      const active: Array<[string, TranslationPageState]> = [];
      for (const [tabId, state] of states) {
        if (state.phase === "translating" || state.phase === "translated" || state.phase === "partial" || state.phase === "cancelled" || state.phase === "error") active.push([tabId, state]);
      }
      for (const [tabId, state] of active) {
        if (isHttpUrl(state.url)) await runPage(tabId, pageCall("restore"));
      }
      documents.clear();
      states.clear();
      inspecting.clear();
      return normalized;
    }

    if (modeChanged) {
      // 双语对照 / 仅译文只改变已有译文的排版：不取消任务、不重新请求模型、不丢滚动位置。
      for (const [tabId, state] of [...states]) {
        if (!isHttpUrl(state.url) || (state.progress?.done ?? 0) <= 0) continue;
        if (state.phase === "translating" || state.phase === "translated" || state.phase === "partial" || state.phase === "cancelled" || state.phase === "error") {
          const result = await runPage(tabId, pageCall("apply", [], normalized.displayMode));
          if (failureOf(result)) continue;
        }
      }
    }

    if (!normalized.enabled) {
      for (const [tabId, controller] of jobs) {
        controller.abort();
        const state = states.get(tabId);
        if (state?.phase === "translating") putState(tabId, state.url, { phase: "cancelled", error: null });
      }
      jobs.clear();
      return normalized;
    }

    if (engineChanged) {
      // 换模型/供应商/推理档位后旧请求继续跑只会占额度并延迟新译文：停旧任务，已译文保留，用新模型续译剩余段落。
      const restarts: Array<[string, string]> = [];
      for (const [tabId, state] of [...states]) {
        if (state.phase === "translating" && jobs.has(tabId) && isHttpUrl(state.url)) restarts.push([tabId, state.url]);
      }
      for (const [tabId] of restarts) stopJob(tabId);
      for (const [tabId, url] of restarts) startJob(tabId, url);
    }
    return normalized;
  });

  handleTrusted(deps, "translation:inspect", (payload) => {
    const { tabId, url } = payload as { tabId: string; url: string };
    return inspect(tabId, url);
  });

  handleTrusted(deps, "translation:start", async (payload) => {
    const { tabId, url } = payload as { tabId: string; url: string };
    return startJob(tabId, url);
  });

  function startJob(tabId: string, url: string): TranslationPageState {
    if (!isHttpUrl(url)) return putState(tabId, url, { phase: "unsupported", error: null });
    const config = readConfig();
    if (!config.enabled) {
      stopJob(tabId);
      return putState(tabId, url, { phase: "error", error: "网页翻译已停用，请到 设置 → 网页翻译 开启后再试", progress: null });
    }
    const current = states.get(tabId);
    if (current && current.url === url && current.phase === "translating" && jobs.has(tabId)) return current;
    const provider = config.providerId ? deps.providers.list().find((item) => item.id === config.providerId) : undefined;
    if (!provider) return putState(tabId, url, { phase: "error", error: "还没有选择翻译供应商，请到 设置 → 网页翻译 配置", progress: null });
    if (!config.model.trim()) return putState(tabId, url, { phase: "error", error: "还没有选择翻译模型，请到 设置 → 网页翻译 配置", progress: null });
    const blocked = requestPacer.blockedReason(provider.id);
    if (blocked) {
      return putState(tabId, url, {
        phase: "error",
        error: blocked,
        progress: current && current.url === url ? current.progress : null,
      });
    }
    const client = deps.buildLlmForProvider({ ...provider, model: config.model.trim() }, "translation", { maxRetries: 0 });
    if (!client) return putState(tabId, url, { phase: "error", error: "所选供应商没有可用的 API 密钥，请先在供应商设置中配置", progress: null });

    stopJob(tabId);
    // 手工点翻译时，不能让一个更早发起、尚未返回的语言检测稍后把任务改回 available。
    nextInspection(tabId);
    inspecting.delete(tabId);
    documents.delete(tabId);
    const controller = new AbortController();
    jobs.set(tabId, controller);
    const alive = (): boolean => !controller.signal.aborted && jobs.get(tabId) === controller;
    const target = config.targetLanguage;
    const effort = config.reasoningEffort ?? "";
    putState(tabId, url, { phase: "translating", progress: { done: 0, total: 0, batchesDone: 0, batchesTotal: 0 }, error: null });

    void (async () => {
      try {
        const raw = await runPage(tabId, pageCall("prepare", config.displayMode, target));
        if (!alive()) return;
        const failure = failureOf(raw);
        if (failure) throw new Error(failure);
        const preparedDocument = raw && typeof raw.documentId === "string" ? raw.documentId : null;
        if (preparedDocument) documents.set(tabId, preparedDocument);
        const prepared = readResult(raw);
        const pending = prepared.segments ?? [];
        const total = Math.max(prepared.total ?? pending.length, pending.length);
        if (pending.length === 0 && total === 0) throw new Error("当前页面没有找到可翻译的正文");
        const already = prepared.translated !== undefined
          ? Math.min(total, prepared.translated)
          : Math.max(0, total - pending.length);
        if (pending.length === 0) {
          putState(tabId, url, {
            detection: prepared.detection ?? states.get(tabId)?.detection ?? null,
            phase: "translated",
            progress: { done: total, total, batchesDone: 0, batchesTotal: 0 },
            error: null,
          });
          return;
        }

        const groups = groupTranslationSegments(pending);
        const groupsById = new Map(groups.map((group) => [group.id, group] as const));
        const batches = batchTranslationSegments(groups.map((group) => ({ id: group.id, text: group.text })));
        let done = Math.min(total, already);
        let batchesDone = 0;
        let nextBatch = 0;
        let firstFailure: unknown = null;
        putState(tabId, url, {
          detection: prepared.detection ?? states.get(tabId)?.detection ?? null,
          progress: { done, total, batchesDone, batchesTotal: batches.length },
          error: null,
        });

        // apply 串行执行，避免多个批次互相覆盖；模型请求也由 ProviderRequestPacer 全局串行节流。
        let applyTail: Promise<void> = Promise.resolve();
        const serializeApply = <T>(task: () => Promise<T>): Promise<T> => {
          const next = applyTail.then(task, task);
          applyTail = next.then(() => undefined, () => undefined);
          return next;
        };

        const worker = async (): Promise<void> => {
          while (alive() && firstFailure === null) {
            const index = nextBatch;
            nextBatch += 1;
            if (index >= batches.length) return;
            try {
              const translated = await translateGroup(client, batches[index], target, controller.signal, effort, provider.id);
              if (!alive()) return;
              const entries: Array<{ id: number; text: string }> = [];
              for (const [groupId, text] of translated) {
                const group = groupsById.get(groupId);
                if (!group) continue;
                for (const id of group.ids) entries.push({ id, text });
              }
              if (entries.length === 0) throw new Error("翻译模型没有返回可用译文");
              const applied = await serializeApply(async () => {
                if (!alive() || firstFailure !== null) return null;
                if (preparedDocument && documents.get(tabId) !== preparedDocument) throw new PageDocumentChanged();
                return runPage(tabId, pageCall("apply", entries, readConfig().displayMode));
              });
              if (!alive() || applied === null) return;
              // 旧文档的 prepare 译完了，但页面已换成新文档：丢弃结果，不能把旧进度记到新页上。
              if (preparedDocument && typeof applied.documentId === "string" && applied.documentId !== preparedDocument) {
                throw new PageDocumentChanged();
              }
              const applyError = failureOf(applied);
              if (applyError) throw new Error(applyError);
              done = Math.min(total, done + entries.length);
              batchesDone += 1;
              putState(tabId, url, {
                progress: { done, total, batchesDone, batchesTotal: batches.length },
                error: null,
              });
            } catch (error) {
              if (alive() && firstFailure === null) firstFailure = error;
              return;
            }
          }
        };

        const workerCount = Math.min(TRANSLATION_CONCURRENCY, batches.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
        if (!alive()) return;
        if (firstFailure !== null) throw firstFailure;
        putState(tabId, url, {
          phase: "translated",
          progress: { done: total, total, batchesDone: batches.length, batchesTotal: batches.length },
          error: null,
        });
      } catch (error) {
        if (!alive()) return;
        const documentChanged = error instanceof PageDocumentChanged;
        const aborted = documentChanged || controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError");
        putState(tabId, url, {
          phase: aborted ? "cancelled" : "error",
          error: aborted ? null : error instanceof Error ? error.message : String(error),
          // 旧文档被刷新替换时，它的进度不属于新页面；不显示一个无法继续的旧进度条。
          ...(documentChanged ? { progress: null } : {}),
        });
      } finally {
        if (jobs.get(tabId) === controller) jobs.delete(tabId);
      }
    })();
    return states.get(tabId) ?? idleState(tabId, url);
  }

  handleTrusted(deps, "translation:cancel", async (payload) => {
    const { tabId } = payload as { tabId: string };
    const state = states.get(tabId) ?? idleState(tabId);
    stopJob(tabId);
    if (state.phase === "translating") return putState(tabId, state.url, { phase: "cancelled", error: null });
    return state;
  });

  handleTrusted(deps, "translation:restore", async (payload) => {
    const { tabId } = payload as { tabId: string };
    const state = states.get(tabId) ?? idleState(tabId);
    stopJob(tabId);
    nextInspection(tabId);
    inspecting.delete(tabId);
    documents.delete(tabId);
    if (isHttpUrl(state.url)) {
      const raw = await runPage(tabId, pageCall("restore"));
      const failure = failureOf(raw);
      if (failure) return putState(tabId, state.url, { phase: "error", error: failure });
    }
    const detection = state.detection;
    const phase: TranslationPhase = !detection || detection.sampleLength < 20 ? "idle" : detection.isForeign ? "available" : "same";
    return putState(tabId, state.url, { phase, progress: null, error: null });
  });

  handleTrusted(deps, "translation:getState", (payload) => {
    const { tabId } = payload as { tabId: string };
    return states.get(tabId) ?? idleState(tabId);
  });
}
