/**
 * mobile-host 对外协议（HTTP + WS 共用）。
 *
 * 与 0.2.1 的差异（协议版本 2）：保留全部旧字段与旧路径，只做增量——
 * 设置页、工作区文件、工具/技能/记忆、待办、询问用户。
 * 为什么坚持「只增不改」：APK 里 WebView 的静态产物与宿主是同一次构建，
 * 但用户可能用旧版 PWA 连新版宿主（或反过来），字段级兼容比版本协商便宜。
 */
import type { KernelEvent } from "loopsoar-core/engine";
import type { PermissionRequestEvent } from "loopsoar-services";
import type { LanguageAvailability } from "loopsoar-mobile-terminal";

export const MOBILE_HOST_PROTOCOL_VERSION = 2;
export const MOBILE_HOST_SERVICE = "loopsoar-mobile-host";
export const MOBILE_HOST_DEFAULT_PORT = 8787;
export const MOBILE_HOST_DEFAULT_DATA_DIR = ".loopsoar/mobile-host";
export const MOBILE_HOST_EVENT_PAGE_DEFAULT = 500;
export const MOBILE_HOST_EVENT_PAGE_MAX = 2000;
export const MOBILE_HOST_WS_FLUSH_MS = 16;
export const MOBILE_HOST_WS_MAX_BATCH = 64;
export const MOBILE_HOST_BODY_LIMIT_BYTES = 1024 * 1024;
export const MOBILE_HOST_PAIRING_CODE_LENGTH = 6;
export const MOBILE_HOST_TOKEN_BYTES = 32;
export const MOBILE_HOST_TERMINAL_INPUT_CHUNK_BYTES = 16 * 1024;
export const MOBILE_HOST_APP_VERSION = "0.0.4-beta.1";
export const KERNEL_WS_PATH = "/ws";
export const TERMINAL_WS_PATH = "/ws/terminal";

export type MobileLlmFormat = "openai" | "anthropic";
/** demo = 内置假上游（APK 演示模式）；openai / anthropic = 真实端点。 */
export type MobileLlmMode = "demo" | "openai" | "anthropic";

export interface MobileLlmInfo {
  mode: "mock" | MobileLlmFormat;
  model?: string;
  baseUrl?: string;
  configured: boolean;
}

export interface HealthResponse {
  ok: true;
  service: typeof MOBILE_HOST_SERVICE;
  protocol: number;
  instanceId: string;
  bootedAt: number;
  /** 是否还允许配对（已经注入固定 token 时为 false）。 */
  pairRequired: boolean;
  paired: boolean;
  sessions: number;
  eventCapacity: number;
  llm: MobileLlmInfo;
  /** 小芽（器魂）状态：移动端默认开启，但账本是本机独立的一份。 */
  soul: { enabled: boolean; reason?: string };
  workspace: string;
  dataDir: string;
  tools: number;
  version: string;
  /** 只读摘要（绝不含 apiKey）。 */
  settings: { model?: string; baseUrl?: string; mode: MobileLlmMode };
}

/* ────────────────────────────── 设置 ────────────────────────────── */

export type PermissionDecision = "allow" | "confirm" | "deny";
export type PermissionMode = "full" | "auto" | "manual" | "custom";

export interface PublicPermissions {
  read: PermissionDecision;
  write: PermissionDecision;
  terminal: PermissionDecision;
  network: PermissionDecision;
  confirmDangerousAlways: boolean;
  mode?: PermissionMode;
}

export interface PublicModelProfile {
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  vision?: boolean;
  thinking?: boolean;
  thinkingEffort?: string | null;
}

export interface PublicLlmSettings {
  mode: MobileLlmMode;
  baseUrl: string;
  model: string;
  apiFormat: "auto" | "openai" | "anthropic";
  /** 自定义请求头（"Name: Value" 每行一条）；默认头不在这里出现。 */
  headers?: string;
  /** 按模型 id 的能力覆盖。 */
  modelProfiles?: Record<string, PublicModelProfile>;
  /** 用户自己添加的供应商。 */
  providers?: PublicProvider[];
  /** 当前选中的供应商 id。 */
  activeProviderId?: string;
}

export interface PublicProviderModel {
  id: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  vision?: boolean;
  thinking?: boolean;
  /** 支持哪些思考档位（多选语义）。 */
  thinkingEfforts?: string[];
}

export interface PublicProvider {
  id: string;
  name: string;
  baseUrl: string;
  apiFormat: "auto" | "openai" | "anthropic";
  /** 是否已保存 Key（不回传密钥本身）。 */
  hasKey: boolean;
  models: PublicProviderModel[];
}

/** GET /api/models 的单项：上游 /models 的结果 + 本地推断的能力。 */
export interface ModelListEntry {
  id: string;
  /** 上游给的 owner/厂商（若有）。 */
  ownedBy?: string;
  /** 自动推断的上下文窗口（token）。 */
  contextWindow?: number;
  maxOutput?: number;
  vision?: boolean;
  thinking?: boolean;
  /** 是否有本地覆盖（说明用户在模型设置里改过）。 */
  overridden?: boolean;
}

export interface ModelsResponse {
  ok: boolean;
  /** 上游是否支持 /models（不是所有网关都实现）。 */
  supported: boolean;
  models: ModelListEntry[];
  /** supported=false 时的可读原因。 */
  reason?: string;
}

export interface PublicSettings {
  llm: PublicLlmSettings;
  /** 是否已保存 API Key（不返回密钥本身）。 */
  secretSet: boolean;
  workspaceRoot: string;
  permissions: PublicPermissions;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  compressRatio: number | null;
  searchEngine: "bing" | "baidu" | "duckduckgo";
  /** 失败重连次数（模型调用层）；null = 用默认 3。 */
  retryLimit: number | null;
  soulEnabled: boolean;
}

export interface SettingsPatch {
  llm?: Partial<PublicLlmSettings>;
  apiKey?: string;
  clearApiKey?: boolean;
  permissions?: Partial<PublicPermissions> & { workspaceRoots?: string[] };
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  compressRatio?: number | null;
  searchEngine?: "bing" | "baidu" | "duckduckgo";
  retryLimit?: number | null;
  soulEnabled?: boolean;
}

export interface SettingsResponse {
  settings: PublicSettings;
}

/** POST /api/models/fetch：用表单草稿里的连接信息拉模型列表（不落盘）。 */
export interface ModelFetchRequest {
  baseUrl: string;
  apiKey?: string;
  apiFormat?: "auto" | "openai" | "anthropic";
  headers?: string;
}

export interface SettingsTestRequest {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  apiFormat?: "auto" | "openai" | "anthropic";
  /** 尚未保存的自定义请求头（"Name: Value" 每行一条）；缺省用已保存的。 */
  headers?: string;
}

export interface SettingsTestResponse {
  ok: boolean;
  model?: string;
  latencyMs?: number;
  error?: string;
}

/* ────────────────────────── 工具 / 技能 / 记忆 ────────────────────────── */

export type MobileToolCategory = "read" | "write" | "terminal" | "network" | "memory" | "agent" | "other";

export interface MobileToolSummary {
  name: string;
  description: string;
  category: MobileToolCategory;
}

export interface ToolsResponse {
  tools: MobileToolSummary[];
}

export interface MobileSkillSummary {
  name: string;
  description: string;
  source: "data" | "workspace";
  path: string;
}

export interface SkillsResponse {
  skills: MobileSkillSummary[];
}

export interface SkillResponse {
  name: string;
  content: string;
}

export interface MobileMemoryItem {
  id: string;
  text: string;
  tags: string[];
  createdAt: number;
  category: string;
  score?: number;
}

export interface MemoryListResponse {
  items: MobileMemoryItem[];
}

/* ────────────────────────────── 工作区 ────────────────────────────── */

export interface FsEntry {
  name: string;
  path: string;
  kind: "file" | "dir";
  size: number;
  modified: number;
}

export interface FsListResponse {
  path: string;
  entries: FsEntry[];
}

export interface FsReadResponse {
  path: string;
  text: string;
  bytes: number;
  truncated: boolean;
}

/* ────────────────────────────── 会话 ────────────────────────────── */

export interface RuntimesResponse {
  runtimes: LanguageAvailability[];
}

export interface PairRequest { code: string }
export interface PairResponse { token: string }
export interface ApiError { error: string; code?: string }

export interface MobileSessionSummary {
  sessionId: string;
  turn: number;
  status: string;
  lastSeq: number;
  /** 首轮用户文本生成的标题（未收束时为「新会话」）。 */
  title: string;
  updatedAt: number;
  messageCount: number;
  /** 归属工作区 id；"default" 或缺失都表示根目录。 */
  workspaceId?: string;
  /** 置顶时间（毫秒）；有值 = 置顶。列表按它排在组内最前。 */
  pinnedAt?: number;
  /** 本会话的模型覆盖（缺省 = 跟随全局）。 */
  modelOverride?: { providerId?: string; model?: string; effort?: string };
}

export interface SessionsResponse { sessions: MobileSessionSummary[] }

export interface WorkspaceSummary {
  id: string;
  name: string;
  /** 绝对路径（只读展示用）。 */
  path: string;
  exists: boolean;
  sessionCount: number;
}

export interface WorkspacesResponse { workspaces: WorkspaceSummary[] }

export interface EventsResponse {
  events: KernelEvent[];
  cursor: number;
  lastSeq: number;
  needsResync: boolean;
  retainedFrom: number;
  instanceId: string;
}

export interface ViewTurn {
  turn: number;
  /** 该轮用户原文。 */
  user: string;
  /** 该轮助手最终文本；被中止时为空串。 */
  assistant: string;
  /** 该轮用户消息的墙钟时间（毫秒）；旧数据没有。 */
  ts?: number;
}

export interface ViewResponse {
  ok: boolean;
  view: import("loopsoar-core/engine").KernelProjection | null;
  /**
   * 逐轮文本（历史 + 当前轮）。
   *
   * 为什么投影不够：KernelProjection 只描述"最终状态"，长对话里早先的
   * 用户提问与助手回复都不在其中。移动端首屏只渲染投影会退化成"只剩最后一轮"，
   * 所以宿主把这个数组一并给出，前端据此拼完整时间线。
   */
  turns?: ViewTurn[];
  reason?: string;
}

export interface ChatSendRequest {
  sessionId?: string;
  message: string;
  mode?: "build" | "plan";
}

export interface ChatSendResponse {
  accepted: true;
  sessionId: string;
  turn: number;
}

export interface ChatStopRequest { sessionId: string }
export interface ChatStopResponse { stopped: boolean }

export type ApprovalChoice = "allow-once" | "allow-session" | "deny";

export interface ApprovalRespondRequest {
  requestId: string;
  choice: ApprovalChoice;
  customReason?: string;
}

export interface ApprovalRespondResponse {
  ok: boolean;
  resolved: boolean;
  requestId: string;
}

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
  content: string;
  status: TodoStatus;
}

export interface TodosResponse { todos: TodoItem[] }

export interface AskRequest {
  requestId: string;
  sessionId?: string;
  question: string;
  header?: string;
  options?: string[];
  createdAt: number;
}

export interface AskRespondRequest {
  requestId: string;
  answer?: string;
  skipped?: boolean;
}

export interface AskRespondResponse {
  ok: boolean;
  resolved: boolean;
  requestId: string;
}

/* ────────────────────────────── WS ────────────────────────────── */

export type WsKernelClientMessage =
  | { type: "ping" }
  | { type: "approval/respond"; requestId: string; choice: ApprovalChoice; customReason?: string }
  | { type: "ask/respond"; requestId: string; answer?: string; skipped?: boolean }
  | { type: "subscribe"; sessionId?: string; cursor?: number };

export type WsKernelServerMessage =
  | {
      type: "hello";
      protocol: number;
      instanceId: string;
      sessionId: string | null;
      cursor: number;
      lastSeq: number;
      retainedFrom: number;
      needsResync: boolean;
      llm: MobileLlmInfo;
    }
  | { type: "events"; events: KernelEvent[]; cursor: number; lastSeq: number }
  | { type: "approval/request"; request: PermissionRequestEvent }
  | { type: "approval/resolved"; requestId: string }
  | { type: "approval/result"; requestId: string; resolved: boolean }
  | { type: "ask/request"; request: AskRequest }
  | { type: "ask/resolved"; requestId: string }
  | { type: "todos/updated"; sessionId: string; todos: TodoItem[] }
  | { type: "session/updated"; sessionId: string }
  | { type: "settings/updated" }
  /** MCP 服务器状态变化（连接/断开/工具集刷新）。 */
  | { type: "mcp/updated" }
  | { type: "pong"; ts: number }
  | { type: "error"; message: string };
