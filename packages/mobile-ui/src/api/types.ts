/**
 * mobile-ui 的协议 / 视图类型镜像（唯一本地形状来源）。
 *
 * 为什么不 import 产地包：tsc 走 NodeNext + package exports，浏览器 bundle 也不应
 * 耦合宿主构建时序；形状漂移由 tests/mobile-ui 的帧解析测试兜住（解析器只接受
 * 宿主真实发出的字段，多/少/改名都会让用例先红）。
 *
 * 内核事件与消息结构直接引用 loopsoar-ui/kernelStreamState（已发布的子路径导出），
 * 保证移动端 reducer 与桌面 R3 的纯函数是同一套类型。
 */
import type { KernelProjectionSource, KernelWireEvent } from "loopsoar-ui/kernelStreamState";

export interface PairResponse {
  token: string;
}

/* ------------------------------ 内核 WS 帧 ------------------------------ */

/** 宿主 LLM 信息（hello 帧携带；仅用于状态展示与排障）。 */
export interface MobileLlmInfo {
  mode: "mock" | "demo" | "openai" | "anthropic";
  model?: string;
  baseUrl?: string;
  configured: boolean;
}

export interface HelloFrame {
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

export interface EventsFrame {
  type: "events";
  events: KernelWireEvent[];
  cursor: number;
  lastSeq: number;
}

/** 审批请求（PermissionRequestEvent 的移动端视图；没有 awaiting/settledBy——移动端恒有表决权）。 */
export interface ApprovalRequestView {
  requestId: string;
  sessionId?: string;
  toolName: string;
  target?: string;
  kind?: string;
  category?: string;
  reason?: string;
}

export interface ApprovalRequestFrame {
  type: "approval/request";
  request: ApprovalRequestView;
}

export interface ApprovalResolvedFrame {
  type: "approval/resolved";
  requestId: string;
}

export interface ApprovalResultFrame {
  type: "approval/result";
  requestId: string;
  resolved: boolean;
}

/* ---------------------------- v2：询问 / 待办 ---------------------------- */

/** 询问卡帧（宿主向用户提问：header 是短标签，options 是快捷答案）。 */
export interface AskRequestView {
  requestId: string;
  question: string;
  header?: string;
  options?: string[];
  sessionId: string;
}

export interface AskRequestFrame {
  type: "ask/request";
  request: AskRequestView;
}

export interface AskResolvedFrame {
  type: "ask/resolved";
  requestId: string;
}

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
  content: string;
  status: TodoStatus;
}

export interface TodosUpdatedFrame {
  type: "todos/updated";
  sessionId: string;
  todos: TodoItem[];
}

/** 会话列表需要刷新（新一轮开始/结束/删除）。 */
export interface SessionUpdatedFrame {
  type: "session/updated";
  sessionId: string;
}

export interface PongFrame {
  type: "pong";
  ts: number;
}

export interface ErrorFrame {
  type: "error";
  message: string;
}

export type HostServerFrame =
  | HelloFrame
  | EventsFrame
  | ApprovalRequestFrame
  | ApprovalResolvedFrame
  | ApprovalResultFrame
  | AskRequestFrame
  | AskResolvedFrame
  | TodosUpdatedFrame
  | SessionUpdatedFrame
  | PongFrame
  | ErrorFrame
  | TerminalServerFrame;

export type ApprovalChoice = "allow-once" | "allow-session" | "deny";

/* ------------------------------ HTTP 响应 ------------------------------ */

export interface SessionSummary {
  sessionId: string;
  turn: number;
  status: string;
  lastSeq: number;
  /** 本会话的模型覆盖（缺省 = 跟随全局设置）；旧宿主缺失。 */
  modelOverride?: { providerId?: string; model?: string; effort?: string };
  /** v2：宿主给的用户可见标题（旧宿主缺失）。 */
  title?: string;
  /** v2：最后活动时间（ms）。 */
  updatedAt?: number;
  /** v2：消息条数。 */
  messageCount?: number;
  /** v2：归属工作区（对话抽屉按它分组）；缺省视为 default。 */
  workspaceId?: string;
  /** 置顶时间（毫秒）；有值 = 置顶。 */
  pinnedAt?: number;
}

export interface SessionsResponse {
  sessions: SessionSummary[];
}

export interface EventsResponse {
  events: KernelWireEvent[];
  cursor: number;
  lastSeq: number;
  needsResync: boolean;
  retainedFrom: number;
  instanceId: string;
}

/** 宿主给的逐轮文本（历史轮在投影里是拿不到的，见 mobile-host protocol ViewTurn）。 */
export interface ViewTurn {
  turn: number;
  user: string;
  assistant: string;
  /** 该轮用户消息的墙钟时间（毫秒）；旧宿主没有。 */
  ts?: number;
}

export interface ViewResponse {
  ok: boolean;
  view: KernelProjectionSource | null;
  /** 逐轮历史：拼首屏时间线用；旧宿主没有这一项。 */
  turns?: ViewTurn[];
  reason?: string;
}

export interface ChatSendResponse {
  accepted: boolean;
  sessionId: string;
  turn: number;
}

export interface ChatStopResponse {
  stopped: boolean;
}

export interface ApprovalRespondResponse {
  ok: boolean;
  resolved: boolean;
  requestId: string;
}

export interface RuntimesResponse {
  runtimes: ShellAvailability[];
}

/* ------------------- v2：设置 / 健康 / 工具 / 文件 / 请求 ------------------- */

export type PermissionDecision = "allow" | "confirm" | "deny";
export type PermissionKey = "read" | "write" | "terminal" | "network";
/** 权限模式（与 core/contracts 的 PERMISSION_MODES 保持一致）。 */
export type PermissionMode = "full" | "auto" | "manual" | "custom";

export interface PermissionSettings {
  read: PermissionDecision;
  write: PermissionDecision;
  terminal: PermissionDecision;
  network: PermissionDecision;
  confirmDangerousAlways: boolean;
  mode?: PermissionMode;
}

/** 单个模型的能力覆盖（对应宿主 ModelProfile）。 */
export interface ModelProfile {
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  vision?: boolean;
  thinking?: boolean;
  thinkingEffort?: string | null;
}

/** 供应商里的一个模型（能力由用户在该供应商下调整）。 */
export interface ProviderModel {
  id: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  vision?: boolean;
  thinking?: boolean;
  /** 支持哪些思考档位（多选：表达"支持范围"，不是"选一个"）。 */
  thinkingEfforts?: string[];
}

export interface ProviderConfig {
  id: string;
  name: string;
  baseUrl: string;
  apiFormat: "auto" | "openai" | "anthropic";
  /**
   * 手动限流：每分钟最多请求数。0/缺省 = 不限。
   *
   * 免费层与共享池的模型常有很小的 RPM（有的只有 3–5），客户端不知道就会连发到被 429 打断。
   * 填上真实值后宿主本地排队，宁可慢一点也不中途失败。
   */
  rpm?: number | null;
  /** 是否已保存 Key（宿主不回传明文）。 */
  hasKey: boolean;
  /**
   * 只写不读的 Key：保存时随供应商一起提交，读回来永远是 undefined。
   *
   * 为什么让 Key 跟着供应商走：换成"全局一份 Key"时，切供应商就得重新填；
   * 而现实中每家上游的 Key 都不同。宿主侧对空值做继承（见 settings.patch），
   * 所以"改个模型名"不会把 Key 抹掉。
   */
  apiKey?: string;
  models: ProviderModel[];
}

export interface LlmSettings {
  mode: "demo" | "openai" | "anthropic";
  baseUrl: string;
  model: string;
  apiFormat: "auto" | "openai" | "anthropic";
  /** 自定义请求头（"Name: Value" 每行一条）；空串 = 只用默认头。 */
  headers?: string;
  /** 按模型 id 的能力覆盖（旧字段，保留兼容）。 */
  modelProfiles?: Record<string, ModelProfile>;
  /** 用户添加的供应商。 */
  providers?: ProviderConfig[];
  /** 当前选中的供应商。 */
  activeProviderId?: string;
}

/** GET /api/settings 的可读摘要（不含 apiKey）。 */
export interface PublicSettings {
  llm: LlmSettings;
  secretSet: boolean;
  workspaceRoot: string;
  permissions: PermissionSettings;
  contextWindow: number | null;
  maxOutputTokens: number | null;
  compressRatio: number | null;
  /** 失败重连次数（模型调用层）；null = 默认 3。 */
  retryLimit: number | null;
  searchEngine: "bing" | "baidu" | "duckduckgo";
  soulEnabled: boolean;
}

/** PUT /api/settings 的增量体（apiKey 空串 = 保持不变）。 */
export interface SettingsPatch {
  llm?: Partial<LlmSettings>;
  apiKey?: string;
  clearApiKey?: boolean;
  permissions?: Partial<PermissionSettings>;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  compressRatio?: number | null;
  retryLimit?: number | null;
  searchEngine?: "bing" | "baidu" | "duckduckgo";
  soulEnabled?: boolean;
}

export interface SettingsTestPayload {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
  apiFormat?: "auto" | "openai" | "anthropic";
}

export interface SettingsTestResult {
  ok: boolean;
  model?: string;
  latencyMs?: number;
  error?: string;
}

/** GET /api/health（关于页与顶部模型 chip 的数据源）。 */
export interface HealthInfo {
  ok: boolean;
  service?: string;
  protocol?: number;
  instanceId?: string;
  sessions?: number;
  llm: MobileLlmInfo;
  soul?: { enabled: boolean; reason?: string };
  workspace?: string;
  dataDir?: string;
  tools?: number;
  version?: string;
}

export type ToolCategory = "read" | "write" | "terminal" | "network" | "memory" | "agent";

export interface ToolInfo {
  name: string;
  description: string;
  category: ToolCategory;
}

export interface MemoryItem {
  id: string;
  text: string;
  tags: string[];
  createdAt: number;
  /** 分类（fact / preference / lesson …）。 */
  category?: string;
  /** 召回分数（仅搜索时）。 */
  score?: number;
  /** 召回理由（仅搜索时）：词面/精确/常用/关联/冷启动/标签。 */
  reasons?: string[];
}

export interface FsEntry {
  name: string;
  path: string;
  kind: "file" | "dir";
  size: number;
  modified: number;
}

export interface FsListResult {
  path: string;
  entries: FsEntry[];
}

export interface FsReadResult {
  path: string;
  text: string;
  bytes: number;
  truncated: boolean;
}

/* ------------------------------- 终端 ------------------------------- */

export interface TerminalInfo {
  terminalId: string;
  sessionId: string;
  profile: string;
  label: string;
  cwd: string;
  state: "starting" | "ready" | "exited" | "error";
  startedAt: number;
  pid?: number;
  reason?: string;
}

/** Shell 档位 / 语言运行时的公共可用性形状（逻辑同 mobile-terminal LanguageAvailability）。 */
export interface ShellAvailability {
  key: string;
  label: string;
  command: string;
  available: boolean;
  reason?: string;
  suggestion?: string;
}

/** 语义别名：/api/runtimes 的 node/python3 探测项。 */
export type LanguageAvailability = ShellAvailability;

export interface TerminalProfilesFrame {
  type: "terminal.profiles";
  requestId?: string;
  profiles: ShellAvailability[];
}

export interface TerminalOpenedFrame {
  type: "terminal.opened";
  requestId?: string;
  terminal: TerminalInfo;
}

export interface TerminalDataFrame {
  type: "terminal.data";
  terminalId: string;
  data: string;
}

export interface TerminalStateFrame {
  type: "terminal.state";
  terminal: TerminalInfo;
}

export interface TerminalExitFrame {
  type: "terminal.exit";
  terminalId: string;
  code: number | null;
  signal?: string | null;
}

export interface TerminalResizeAckFrame {
  type: "terminal.resize_ack";
  terminalId: string;
  applied: boolean;
  cols: number;
  rows: number;
}

export interface TerminalHistoryFrame {
  type: "terminal.history";
  terminalId: string;
  data: string;
}

export interface TerminalErrorFrame {
  type: "terminal.error";
  requestId?: string;
  code: string;
  message: string;
}

export type TerminalServerFrame =
  | TerminalProfilesFrame
  | TerminalOpenedFrame
  | TerminalDataFrame
  | TerminalStateFrame
  | TerminalExitFrame
  | TerminalResizeAckFrame
  | TerminalHistoryFrame
  | TerminalErrorFrame;

export type TerminalSink = (raw: string) => boolean;

/* --------------------- 渲染消息（与 ui ChatMessage 结构兼容） --------------------- */

export type MobileTimelineStep =
  | { kind: "think"; text: string }
  | { kind: "body"; text: string }
  | {
      kind: "tool";
      id: string;
      name: string;
      label?: string;
      detail?: string;
      result?: string;
      ok?: boolean;
      state?: "running" | "done";
    }
  | { kind: "plan"; items: unknown[] }
  | { kind: "todo"; text: string; state: "start" | "done" }
  | { kind: "steer"; text: string }
  /**
   * 上下文压缩（开始 / 完成）。
   *
   * 与 PC 的 TimelineView 同构：长任务里"上下文被折叠"是影响结论质量的事件，
   * 必须在过程里看到它发生在第几步，而不是只在消息顶部留一句提示。
   */
  | {
      kind: "compress";
      phase: "start" | "end";
      text: string;
      beforeTokens?: number;
      afterTokens?: number;
      dropped?: number;
    };

export interface MobileChatMessage {
  id: string;
  role: "user" | "assistant" | "reasoning" | "tool" | "system";
  text: string;
  tail?: string;
  tailSeq?: number;
  status?: "streaming" | "done" | "error";
  interrupted?: { status: string; reason: string };
  createdAt?: number;
  errorText?: string;
  compressNote?: string;
  compressStats?: { dropped: number; beforeChars: number; afterChars: number };
  timeline?: MobileTimelineStep[];
}

/** 会话抽屉的视图行（由 SessionSummary 映射，不参与协议）。 */
export interface SessionView {
  id: string;
  title: string;
  turn: number;
  status: string;
  statusLabel: string;
  lastSeq: number;
  /** v2：宿主更新时间（相对时间展示用）。 */
  updatedAt?: number;
  /** v2：消息条数。 */
  messageCount?: number;
  /** v2：归属工作区（对话抽屉按它分组）；缺省视为 default。 */
  workspaceId?: string;
  /** 置顶时间（毫秒）；有值 = 置顶。 */
  pinnedAt?: number;
}
