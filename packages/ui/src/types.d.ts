// window.loopsoarAPI 声明文件（与 shell preload 白名单对齐）。
// 只声明 UI 真正消费的域方法；事件白名单与 contracts 的 EVENTS 保持一致。
//
// 偏好类型直接消费契约推断类型（唯一产地 packages/contracts/src/schemas.ts）：
// 不再手写第二份 interface —— 契约新增字段而 UI 类型不更新时，设置页读不到该字段，
// 而壳层 zod safeParse 会 strip 未知键、静默落回默认值，这类漂移必须由编译期消灭。
import type { EventName, Permissions as PermissionsData, PreferencesData } from "loopsoar-contracts/schemas";
import type {
  ScreenActionResult,
  ScreenAnswerInput,
  ScreenControlInput,
  ScreenPickInput,
  ScreenReviseInput,
  ScreenStartInput,
} from "loopsoar-contracts";
import type { ExternalCliKind, ExternalCliProbe } from "./externalCliTypes.js";
export type { ExternalCliKind, ExternalCliProbe };
import type { ScheduleInput, ScheduleListResult, ScheduleRunResult, ScheduleSaveResult, ScheduledTask } from "./scheduleTypes.js";
import type { KernelDomain } from "./kernelTypes.js";
import type { BrowserGrantEntryView, BrowserGrantsView } from "./browserGrantTypes.js";
import type { UpdateInfoView } from "./updateTypes.js";
export type { UpdateInfoView } from "./updateTypes.js";

export interface LoopsoarDomain {
  [method: string]: (...args: unknown[]) => Promise<unknown>;
}

export interface ProviderStatus {
  id?: string;
  configured: boolean;
  provider: string | null;
  baseUrl: string | null;
  model: string | null;
  hasApiKey: boolean;
  usable: boolean;
  reason: string | null;
  keyHint?: string | null;
  keySource?: "stored" | "env" | null;
  storageMode?: "os" | "degraded" | "unavailable";
  apiFormat?: "auto" | "openai" | "anthropic";
  rpm?: number | null;
  models?: ProviderModel[];
}

export interface TestProviderResult {
  ok: boolean;
  status?: number;
  latencyMs?: number;
  message: string;
}

export type { AgentSummary, AgentProfileInput } from "./agentTypes.js";
export type { CliEffortsResult, CliModelOption, ExternalCliKind, ExternalCliProbe, PrewarmResult } from "./externalCliTypes.js";


export interface BootStatus {
  status: string;
  version?: string;
}

/**
 * 通用偏好：契约 schema 的推断类型（单源）。
 * 字段增删只改 packages/contracts/src/schemas.ts 的 PreferencesSchema，UI 自动跟随；
 * 本文件不再保留手写字段表，避免「契约有、UI 没有」导致设置页静默丢字段。
 */
export type Preferences = PreferencesData;

export interface PermissionCategory {
  key: "read" | "write" | "terminal" | "network" | "browser";
  label: string;
  description: string;
}

export interface PermissionsState {
  permissions: PermissionsData;
  categories: PermissionCategory[];
  workspaceRoot: string;
  /** L0–L5 形式化分级（core PERMISSION_LEVELS 的只读投影；设置页展示与审计共用）。 */
  levels?: Array<{
    level: number;
    name: string;
    zh: string;
    en: string;
    description: string;
  }>;
}

export interface RuleEntry {
  id: string;
  name: string;
  scope: "global" | "workspace";
  enabled: boolean;
  path: string;
  bytes: number;
  content: string;
  workspaceId?: string;
  workspaceRoot?: string;
}

export interface RuleCandidateView {
  id: string;
  key: string;
  text: string;
  quote: string;
  strength: "hard" | "should" | "prefer";
  scopeHint: "workspace" | "global";
  confidence: number;
  tags: string[];
  status: "pending" | "accepted" | "dismissed";
  workspaceId?: string;
  sessionId?: string;
  seenCount: number;
  createdAt: number;
  lastSeenAt: number;
  acceptedAt?: number;
  promotedTo?: string;
  evidence?: { toolName: string; error: string; at: number }[];
}

export interface RuleRevisionView {
  id: string;
  at: number;
  action: "save" | "accept" | "rollback";
  summary: string;
  files: { path: string; before: string; after: string }[];
}

export interface RulesSnapshot {
  maxFileBytes: number;
  maxTotalBytes: number;
  entries: RuleEntry[];
  workspaces: { id: string; name: string; root: string }[];
  activeWorkspaceId: string | null;
  merged: {
    text: string;
    included: { scope: string; path: string; bytes: number }[];
    skipped: { path: string; reason: string }[];
    totalBytes: number;
  };
  claudeCompat: boolean;
  guardrail: string;
  guards: { id: string; rule: string; path: string; actions: ("read" | "write")[] }[];
  commandGuards: { id: string; rule: string; managers: string[] }[];
  conflicts: {
    type: "conflict" | "duplicate";
    a: { text: string; scope: "global" | "workspace"; name: string };
    b: { text: string; scope: "global" | "workspace"; name: string };
    reason: string;
  }[];
  stats: { text: string; count: number; injected: number; firstAt: number; lastAt: number; lastTool?: string; lastTarget?: string }[];
  checklist: { items: string[]; text: string };
}

export interface MemoryFactView {
  id: string;
  content: string;
  category: string;
  tags: string[];
  importance: number;
  source: string;
  layer: string;
  repeated: number;
  confidence: number;
  links: string[];
  updatedAt: number;
  /** 归属工作区（D1）。 */
  workspaceId?: string;
  /** 信任级别：user / agent / tool / web。 */
  trust?: string;
  /** 来源会话（provenance）。 */
  sessionId?: string;
}

export interface MemoryStats {
  total: number;
  active: number;
  archived: number;
  links: number;
  totalAccess: number;
  byCategory: Record<string, number>;
  /** 按工作区分布（D1）。 */
  byWorkspace?: Record<string, number>;
  /** D2：已失效（被取代）的条目数。 */
  invalidated?: number;
}

export interface MemoryGraphNodeView {
  id: string;
  kind: "origin" | "session" | "fact";
  label: string;
  workspaceId: string;
  band: "L1" | "L2" | "L3";
  factId?: string;
  sessionId?: string;
  importance: number;
  activation: number;
  createdAt: number;
  lastUsedAt: number;
  /** M4 回放：该时刻已失效（被取代），渲染成空心节点。 */
  superseded?: boolean;
  size: number;
}

export interface MemoryGraphEdgeView {
  id: string;
  kind: "owns" | "contains" | "semantic";
  from: string;
  to: string;
  strength: number;
}

export interface MemoryGraphPointView {
  id: string;
  x: number;
  y: number;
  radius: number;
}

export interface MemoryGraphResult {
  nodes: MemoryGraphNodeView[];
  edges: MemoryGraphEdgeView[];
  points: MemoryGraphPointView[];
  stats: {
    sessions: number;
    facts: number;
    orphanFacts: number;
    semanticLinks: number;
    workspaces: string[];
  };
}

export interface MemoryListResult {
  facts: MemoryFactView[];
  archivedCount: number;
  stats: MemoryStats;
  filePath: string;
  /** 后台是否仍在按内容哈希核对磁盘（启动后的最终一致窗口）。 */
  reconciling: boolean;
  /** 最近一次自动召回的理由（fact id → reason codes）；null = 还没有召回发生过。 */
  lastRecall?: { at: number; reasons: Record<string, string[]> } | null;
}

export interface LocationsInfo {
  dataDir: string;
  configDir: string;
  rulesDir: string;
  sessionsFile: string;
  defaultMemoryFile: string;
  workspaceRoot: string;
}

export interface DiagnosticsInfo {
  paths: Record<string, string>;
  versions: Record<string, string>;
  extra?: Record<string, unknown>;
}

export interface TraceRecordView {
  at: number;
  sessionId: string;
  kind: "tool" | "turn" | "error";
  tool?: string;
  ok?: boolean;
  ms?: number;
  error?: string;
  args?: string;
  rounds?: number;
  toolCalls?: number;
  tokens?: number;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  note?: string;
}

export interface TraceReportView {
  sessionId: string;
  generatedAt: number;
  summary: {
    turns: number;
    toolCalls: number;
    failures: number;
    tokens: number;
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    model?: string;
    byTool: Array<{ tool: string; calls: number; failures: number; avgMs: number; maxMs: number }>;
    lastError?: string;
  };
  records: TraceRecordView[];
  pricingNote: string;
}

/** 数据导出（设置 → 关于）返回；canceled 表示用户取消选择目录。 */
export interface ExportResultView {
  canceled: boolean;
  path?: string;
  files?: number;
  bytes?: number;
  skipped?: string[];
  error?: string;
}

export interface AboutInfo {
  name: string;
  version: string;
  appId: string;
  protocol: string;
  electron: string;
  node: string;
  brandAssetSource: string;
  license: string;
}

export interface TabState {
  id: string;
  url: string;
  title: string;
  active: boolean;
  canBack: boolean;
  canForward: boolean;
  /** 主框架加载中：原生视图隐藏，BrowserSurface 显示加载页。 */
  loading?: boolean;
  /** 站点图标（data: URL；来自主进程 page-favicon-updated）。 */
  favicon?: string;
  /** Agent 打开或导航过：UI 把它折叠进「Agent 工作区」而不是普通标签条。 */
  agentBound?: boolean;
  /** 页面是否在出声 / 是否被静音（主进程音频事件同步）。 */
  audible?: boolean;
  muted?: boolean;
  /** 固定标签：排在最左侧，关闭其他标签时保留。 */
  pinned?: boolean;
  /** 标签归属的聊天会话；由主进程持久化，切标签/重启都按它恢复对话。 */
  sessionId?: string;
  /** UI 侧管理页标签（历史/下载/收藏/设置）：该标签没有 URL，标签条按它显示页面名。 */
  pageKind?: ChromePageKind;
  /** vibecoding 空白会话标签的显示名（UI 派生自 SessionMeta.title，仅展示、不入契约）。 */
  sessionTitle?: string;
  /** 最近一次主框架加载失败（已过滤 ERR_ABORTED）。 */
  loadFailure?: {
    code: number;
    description: string;
    url: string;
    isMainFrame?: boolean;
  } | null;
}

/** 全局历史条目（所有标签/会话共享；旧字段 index/current 仅向后兼容保留）。 */
export interface HistoryEntry {
  url: string;
  title?: string;
  /** 站点图标（data: URL；来自主进程抓取）。 */
  favicon?: string;
  visitedAt?: number;
  visitCount?: number;
  index?: number;
  current?: boolean;
}

/** 本机密码库的账号元数据；主进程不通过桥接返回已保存的密码。 */
export interface PasswordVaultEntry {
  id: string;
  origin: string;
  username: string;
  url?: string;
  createdAt?: number;
  updatedAt?: number;
}

/** 浏览器扩展（Chrome/Edge 系，Electron 支持子集）。 */
export interface BrowserExtensionInfo {
  id: string;
  name: string;
  version: string;
  manifestVersion: number;
  description?: string;
  source: "store" | "folder" | "bundled";
  dir: string;
  enabled: boolean;
  error?: string;
}

/** 终端环境自检里的单项 CLI 依赖。 */
export interface TerminalToolCheck {
  key: string;
  label: string;
  category: "shell" | "runtime" | "tool" | "vcs";
  command: string;
  available: boolean;
  version?: string;
  path?: string;
  detail?: string;
  installHint?: string;
}

/** 设置页「终端环境」自检结果。 */
export interface TerminalDiagnostics {
  platform: string;
  arch: string;
  release: string;
  defaultShell: string;
  profiles: TerminalProfileInfo[];
  tools: TerminalToolCheck[];
  ready: boolean;
  checkedAt: number;
}

export interface DownloadItem {
  id: string;
  filename: string;
  savePath: string;
  /** 原始下载地址（右键菜单「复制下载链接」用）。 */
  url: string;
  state: "progressing" | "completed" | "cancelled" | "interrupted"; missing?: boolean; reason?: "cancelled" | "interrupted" | "permission" | "app-closed" | "stale";
  /** 排队中（已暂停，等待前面的下载完成或用户点「开始」插队）。 */
  queued?: boolean;
  received: number;
  total: number;
  startedAt: number;
}

export interface SessionMeta {
  id: string;
  title: string;
  updatedAt: number;
  preview: string;
  messageCount: number;
  /** 会话归属的工作区（旧会话可能没有）。 */
  workspaceId?: string | null;
  /** 会话级「浏览器控制」开关（缺省 = 关闭）；消息列表/当前会话查询据此水合。 */
  browserControl?: boolean;
  /** 浏览器任务会话（Agent 工作区）：列表专属标记。 */
  task?: boolean;
  /** 分支来源（列表「分支」标记）。 */
  forkedFrom?: { sessionId: string; keepCount: number; at: number };
}

export interface WorkspaceRecord {
  id: string;
  name: string;
  root: string;
  createdAt: number;
  lastUsedAt: number;
}

export interface WorkspaceGitStatus {
  isRepo: boolean;
  root: string | null;
  branch: string | null;
  head: string | null;
  dirty: boolean;
  changedFiles: number;
}

export interface SessionWorktree {
  path: string;
  branch: string;
  baseBranch: string;
  repoRoot: string;
  createdAt: number;
}

export interface WorktreeFileChange {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed" | "untracked" | "unknown";
  additions: number;
  deletions: number;
}

export interface WorktreeDiff {
  branch: string;
  baseBranch: string;
  files: WorktreeFileChange[];
  commits: { hash: string; subject: string }[];
  dirty: boolean;
  ahead: number;
}

export interface WorkspaceStatusResult {
  ok: boolean;
  workspace?: WorkspaceRecord;
  git?: WorkspaceGitStatus;
  sessions?: { id: string; title: string; updatedAt: number }[];
  worktrees?: { sessionId: string; title: string; worktree: SessionWorktree | null }[];
  activeId?: string | null;
  error?: string;
}

export interface ProviderModel {
  id: string;
  selected?: boolean;
  contextWindow?: number;
  maxOutput?: number;
  vision?: boolean;
  thinking?: boolean;
  thinkingEfforts?: string[];
  /** 输入模态（模型卡/上游元数据）：text/image/audio/video。 */
  inputModalities?: Array<"text" | "image" | "audio" | "video">;
  /** 是否支持函数/工具调用。 */
  functionCalling?: boolean;
  /** 是否支持结构化输出（JSON Schema / response_format）。 */
  structuredOutput?: boolean;
}

export interface ProviderItem {
  id: string;
  provider: string;
  baseUrl: string;
  model: string;
  apiFormat?: "auto" | "openai" | "anthropic";
  rpm?: number;
  /** 自定义请求头（随供应商配置持久化）。 */
  headers?: Record<string, string>;
  models?: ProviderModel[];
  hasKey?: boolean;
  keyHint?: string | null;
  keySource?: "stored" | "env" | null;
}

export interface SkillRecord {
  id: string;
  path: string;
  frontmatter: { name: string; description: string; whenToUse?: string; version?: string; tags?: string[] };
  body: string;
  bytes: number;
  enabled: boolean;
  warnings?: string[];
}

export interface ExtensionRuntimeStatus {
  state: "idle" | "starting" | "ready" | "error";
  tools: string[];
  error?: string;
  declarative?: boolean;
  events?: string[];
  protocol?: number;
}

export interface McpServerInfo {
  id: string;
  name: string;
  transport?: "stdio" | "http";
  command: string;
  args: string[];
  url?: string;
  enabled: boolean;
  state: "idle" | "connecting" | "ready" | "error";
  tools: string[];
  capabilities: string[];
  stderr: string[];
  error?: string;
}

import type { ExtensionManifest } from "loopsoar-contracts/extension";

export interface InstalledExtension {
  manifest: ExtensionManifest;
  dir: string;
  enabled: boolean;
  installedAt: number;
  /** 壳层每次 scan 重算：兼容性 / 信任 / 认证 / 依赖。 */
  info?: ExtensionRuntimeInfo;
}

export type ExtensionCatalogView = import("loopsoar-contracts/extensionRegistry").ExtensionCatalogView;

export interface ExtensionCompatibilityIssueView {
  code: string;
  level: "error" | "warning" | "info";
  message: string;
}

export interface ExtensionCompatibilityView {
  status: "compatible" | "compatible-with-warnings" | "blocked";
  hostApiVersion: string;
  hostVersion: string;
  apiVersion: string;
  engineRange: string | null;
  legacyApi: boolean;
  issues: ExtensionCompatibilityIssueView[];
  errors: number;
  warnings: number;
}

export interface ExtensionTrustView {
  status: "trusted" | "unsigned" | "untrusted" | "invalid";
  fingerprint?: string;
  publisher?: string;
  signedAt?: number;
  message?: string;
}

export type ExtensionCertificationView = "certified" | "compatible" | "unverified" | "blocked";

export interface ExtensionRuntimeInfo {
  compatibility: ExtensionCompatibilityView;
  trust: ExtensionTrustView;
  certification: ExtensionCertificationView;
  dependencies: { ok: boolean; issues: string[]; dependents: string[] };
  version?: { active: string; previous?: string };
  revocation?: { reason: string; revokedAt: number; version?: string };
}

export interface ExtensionTrustKeyView {
  fingerprint: string;
  publicKey: string;
  publisher?: string;
  trustedAt: number;
  notBefore?: number;
  notAfter?: number;
  revokedAt?: number;
  revokeReason?: string;
}

export interface ExtensionTrustStateView {
  policy: "warn" | "strict";
  keys: ExtensionTrustKeyView[];
}

export interface ExtensionInstallResultView {
  ok: boolean;
  error?: string;
  canceled?: boolean;
  id?: string;
  version?: string;
  certification?: ExtensionCertificationView;
  compatibility?: ExtensionCompatibilityView;
  trust?: ExtensionTrustView;
  warnings: string[];
  requiresTrust?: { fingerprint: string; publicKey: string; publisher?: string; message: string };
  sourcePath?: string;
}

/** 扩展贡献点快照（shell ExtensionContributions.state()）：loop 已进 LoopRegistry，theme 由 UI 应用。 */
export interface ExtensionContributionsState {
  loops: { id: string; name: string; description?: string; extensionId: string; extensionName: string }[];
  themes: {
    id: string;
    name: string;
    description?: string;
    extensionId: string;
    extensionName: string;
    tokens: Record<string, string>;
  }[];
  conflicts: string[];
  registeredLoopIds: string[];
}

export interface ChatHistoryMessage {
  role: "user" | "assistant";
  text: string;
  ts: number;
  /** 思考时间线（持久化恢复用） */
  timeline?: unknown[];
  /** 生成本条回复的供应商/模型（历史消息按各自记录展示）。 */
  provider?: string;
  model?: string;
}

/* 终端类型已拆到 terminalTypes.ts（types.d.ts 受 1400 行预算约束）。 */
export type {
  TerminalProfileKey,
  TerminalProfileKind,
  TerminalProfileInfo,
  TerminalSessionState,
  TerminalSessionInfo,
  TerminalHistoryResult,
  TerminalActionResult,
  TerminalDataPayload,
  TerminalExitPayload,
  TerminalStatePayload,
} from "./terminalTypes.js";
/* ── 询问用户（ask_user 工具弹窗）：类型已拆到 askTypes.ts（本文件受 1400 行预算约束） ── */
export type { AskUserOption, AskUserReply, AskUserRequest } from "./askTypes.js";

/** ask:respond 返回：是否命中等待中的问题（重复/过期 = false）。 */
export interface AskRespondResult {
  received: boolean;
}

/* Agent-Loop 类型已拆到 loopTypes.ts（types.d.ts 只做 re-export，避免声明文件超 1400 行）。 */
export type {
  LoopInfo,
  LoopStageId,
  LoopStageConfig,
  LoopEditorConfig,
  LoopGetResult,
  LoopSaveResult,
  LoopDeleteResult,
  LoopFallbackRecord,
  CompactResult,
  LoopListResult,
  LoopSetActiveResult,
  LoopChangedPayload,
  LoopFallbackPayload
} from "./loopTypes.js";

/* ── 书签（浏览器功能面） ── */

/** 一条书签（URL 已由主进程规范化并去重）。 */
export interface BookmarkItem {
  id: string;
  url: string;
  title: string;
  createdAt: number;
}

export type { ShortcutWriteResult } from "./shortcutTypes.js";

/** 新标签页「快捷方式」（用户主动添加；与历史记录无关）。 */
export interface ShortcutItem {
  id: string;
  url: string;
  title: string;
  /** 页面图标（data URL）；缺省时 UI 用首字母块。 */
  icon?: string;
  createdAt: number;
}

/** bookmarks:add 返回：duplicate=true 表示该 URL 已存在（返回已有项）。 */
export interface BookmarkAddResult {
  ok: boolean;
  bookmark?: BookmarkItem;
  error?: string;
  duplicate?: boolean;
}

/* ── 页面快照（可读正文 + 可交互元素） ── */

/** 快照里的一个可交互元素（来自注入脚本的 DOM 扫描）。 */
export interface BrowserSnapshotElement {
  /** 元素编号（点击/输入工具的目标）。 */
  id?: string;
  tag?: string;
  type?: string;
  text?: string;
  href?: string;
}

/** browser:snapshot 返回（ok=false 时为 error）。 */
export interface BrowserSnapshotResult {
  ok: boolean;
  url?: string;
  title?: string;
  text?: string;
  /** 可交互元素列表（WebContentsView 后端返回 elements）。 */
  elements?: BrowserSnapshotElement[];
  /** 兼容可能的新字段名（与 elements 同构）。 */
  interactive?: BrowserSnapshotElement[];
  error?: string;
}

/** browser:savePage 返回：保存到下载目录 saved-pages/ 的 HTML 全页。 */
export interface SavePageResult {
  ok: boolean;
  path?: string;
  title?: string;
  bytes?: number;
  error?: string;
}

/** 事件名唯一产地：contracts/src/events.ts 的 EVENTS（禁止在 UI 再维护一份）。 */
export type LoopsoarEvent = EventName;

/** 浏览器工具栏浮层种类（与契约 PopoverKindSchema 对齐）。 */
export type ChromePopoverKind = "more" | "bookmarks" | "history" | "downloads" | "workspaces" | "workspace" | "tabmenu" | "translation";

/** 浏览器管理整页种类（更多菜单「查看更多」/设置打开）。 */
export type ChromePageKind = "history" | "downloads" | "bookmarks" | "settings" | "passwords" | "artifacts";

/** 界面主题。 */
export type ThemeMode = "soft" | "classic";

/** 右侧会话栏模式：常驻 / 收起 / 小窗浮动。 */
/** 持久化的侧栏模式（只有两种稳定布局）。 */
export type SidebarMode = "docked" | "collapsed";
/** 侧栏按钮可触发的动作：float 不是持久化状态，而是「打开独立 Agent 窗口」的命令。 */
export type SidebarModeAction = SidebarMode | "float";

export interface LoopsoarAPI {
  chat: LoopsoarDomain & {
    stream(payload: {
      message: string;
      sessionId?: string;
      mode?: "build" | "plan";
      reasoningEffort?: string;
    }): Promise<{ accepted: boolean; sessionId: string; error?: string }>;
    stop(payload: { sessionId?: string }): Promise<{ stopped: boolean }>;
    /** 暂停当前运行（缺省会话）：当前工具结束后在边界等待；返回 paused=false 表示无可暂停流。 */
    pause(payload?: { sessionId?: string }): Promise<{ paused: boolean; sessionId?: string; error?: string }>;
    /** 恢复运行；change 非空时作为「暂停期间改动」注入下一轮 steer。 */
    resume(payload?: { sessionId?: string; change?: string }): Promise<{
      resumed: boolean;
      sessionId?: string;
      error?: string;
      steer?: { accepted?: boolean; reason?: string } | null;
    }>;
    rollback(payload: { keepCount: number; sessionId?: string }): Promise<{ ok: boolean; session: unknown }>;
    restoreFiles(payload: { checkpointId: string; sessionId?: string }): Promise<{ ok: boolean; checkpointId?: string; restored: number; deleted: number; error?: string }>;
    /** 从源会话第 keepCount 条消息处分支：复制前缀到新会话并切过去（不继承运行态/浏览器任务）。 */
    renameSession(payload: { sessionId: string; title: string }): Promise<{ ok: boolean; sessions: SessionMeta[] }>;
    forkSession(payload: { sessionId?: string; keepCount: number; title?: string }): Promise<{
      ok: boolean;
      session: { sessionId: string; messages: ChatHistoryMessage[] } | null;
      sessions: SessionMeta[];
      currentId: string | null;
    }>;
    /** 投递一条「待发指令」（运行中插入）：accepted=false 时看 reason（no-running/full/empty/duplicate）。 */
    steer(payload: { message: string; sessionId?: string; steerId?: string }): Promise<{
      accepted: boolean;
      steerId: string;
      reason?: "no-running" | "full" | "empty" | "duplicate";
    }>;
    /** 撤销尚未注入的待发指令（取出主进程 steer 缓冲区里的同 id 条目）。 */
    steerCancel(payload: { steerId: string; sessionId?: string }): Promise<{ cancelled: boolean }>;
    history(): Promise<{ session: { sessionId: string; updatedAt: number; messages: ChatHistoryMessage[] } | null }>;
    saveTimeline(payload: { sessionId?: string; timeline: unknown[] }): Promise<{ ok: boolean }>;
    sessions(): Promise<{ sessions: SessionMeta[]; currentId: string | null }>;
    newSession(payload?: { workspaceId?: string | null }): Promise<{ session: { sessionId: string } | null; sessions: SessionMeta[]; currentId: string | null }>;
    switchSession(payload: { sessionId: string }): Promise<{ ok: boolean; session: { sessionId: string; messages: ChatHistoryMessage[] } | null }>;
    deleteSession(payload: { sessionId: string }): Promise<{ removed: boolean; sessions: SessionMeta[]; currentId: string | null }>;
    /** /compact：压缩会话历史（apply=false 只预览统计；apply=true 写回持久化）。 */
    compact(payload?: { sessionId?: string; apply?: boolean }): Promise<CompactResult>;
    /**
     * 会话级「浏览器控制」开关（功能1）：
     * 关闭（默认）时 browser_* 工具对模型不可见、也不可执行；开启后按原权限/确认流可用。
     */
    setBrowserControl(payload: { sessionId: string; enabled: boolean }): Promise<{ ok: boolean }>;
  };
  /** 内核引擎：事件续读 + 投影（渲染层据此复原/校正，不依赖瞬时的 chat:stream）。 */
  device: { status(): Promise<unknown>; request(p: { mode: "view" | "chat" | "full" }): Promise<unknown>; approve(p: { code: string }): Promise<unknown>; deny(): Promise<unknown>; force(p: { mode: "view" | "chat" | "full" }): Promise<unknown>; openPairing(): Promise<unknown>; cancelPairing(): Promise<unknown>; list(): Promise<unknown>; revoke(p: { id: string }): Promise<unknown>; lockout(): Promise<unknown>; unlock(): Promise<unknown> };
  kernel: LoopsoarDomain & KernelDomain;
  /** 小芽的成长账（只读）。 */
  soul: LoopsoarDomain & { state(payload?: { limit?: number }): Promise<import("./SoulSection.js").SoulStateView> };
  /** 核心引擎总览（只读）：引擎数字 + 小芽摘要，同一时刻采样。 */
  engine: LoopsoarDomain & {
    status(): Promise<import("./EngineSection.js").EngineStatusView>;
  };
  // 注：EngineStatusView 由 EngineSection 自己声明（UI 与 core 之间只走 IPC 契约）。
  perm: LoopsoarDomain;
  ask: LoopsoarDomain & {
    /** 回答/取消挂起中的 ask_user 问题；received=false 表示问题已过期或会话已结束。 */
    respond(
      payload: {
        requestId: string;
        answer?: string;
        choice?: string;
        choices?: string[];
        skipped?: boolean;
        cancelled?: boolean;
      },
    ): Promise<AskRespondResult>;
  };
  screen: LoopsoarDomain & {
    pick(payload: ScreenPickInput): Promise<ScreenActionResult>;
    start(payload: ScreenStartInput): Promise<ScreenActionResult>;
    control(payload: ScreenControlInput): Promise<ScreenActionResult>;
    revise(payload: ScreenReviseInput): Promise<ScreenActionResult>;
    answer(payload: ScreenAnswerInput): Promise<ScreenActionResult>;
  };
  /** 浏览器工具栏浮层（独立子窗口渲染）。 */
  ui: LoopsoarDomain & {
    openPopover(payload: { kind: ChromePopoverKind; anchor: { x: number; y: number; width: number; height: number }; lang?: "zh-CN" | "en-US"; tabId?: string; url?: string }): Promise<{ ok: boolean; error?: string }>;
    /** 原子开关：已打开 → 关闭（open:false），否则打开（open:true）。 */
    togglePopover(payload: { kind: ChromePopoverKind; anchor: { x: number; y: number; width: number; height: number }; lang?: "zh-CN" | "en-US"; tabId?: string; url?: string }): Promise<{ ok: boolean; open: boolean; error?: string }>;
    /** 当前浮层内容量高后贴合内容调整窗口高度（仅当前浮层子窗口可调用）。 */
    resizePopover(payload: { height: number }): Promise<{ ok: boolean; error?: string }>;
    closePopover(): Promise<{ ok: boolean }>;
    popoverAction(payload: { action: string; payload?: unknown }): Promise<{ ok: boolean }>; setContextMenuSuppressed(payload: { suppressed: boolean }): Promise<{ ok: boolean }>;
    /** 打开 Agent 会话栏独立窗口（真·窗口化；可拖动/缩放/最小化）。 */
    openAgentWindow(payload: { sessionId?: string }): Promise<{ ok: boolean; error?: string }>;
    /** 在独立浏览器窗口中打开 URL（共享登录态）。 */
    openBrowserWindow(payload: { url: string }): Promise<{ ok: boolean; error?: string }>;
    /** 关闭会话栏独立窗口。 */
    closeAgentWindow(): Promise<{ ok: boolean }>;
    /** 最小化会话栏独立窗口（自绘无系统边框后由标题栏按钮调用）。 */
    minimizeAgentWindow(): Promise<{ ok: boolean }>;
    /** 图标模式下还原小窗（点击图标按钮）。 */
    restoreAgentWindow(): Promise<{ ok: boolean }>;
    /** 图标模式下拖动小窗图标（dx/dy 为屏幕坐标增量，主进程夹取工作区）。 */
    moveAgentWindow(payload: { dx: number; dy: number }): Promise<{ ok: boolean }>;
    /** 普通态 Agent 窗口标题栏拖拽（屏幕增量）。 */
    dragAgentWindow(payload: { dx: number; dy: number; phase?: "start" | "move" | "end" }): Promise<{ ok: boolean }>;
  };
  loop: LoopsoarDomain & {
    /** 可运行的 Agent-Loop 列表 + 当前选择 + 回退历史。 */
    list(): Promise<LoopListResult>;
    /** 切换活动 loop（builtin 与自定义都允许；不存在或校验失败返回 ok:false+error）。 */
    setActive(payload: { id: string }): Promise<LoopSetActiveResult>;
    /** 重新扫描 loops/ 目录（L2 声明式 / L3 脚本）。 */
    reload(): Promise<LoopListResult>;
    /** 读取单个声明式 loop 的完整配置（设置页编辑器）。 */
    get(payload: { id: string }): Promise<LoopGetResult>;
    /** 编译/保存自定义声明式 loop（校验 + 原子写盘 + 重扫 + 可选启用）。 */
    save(payload: { config: LoopEditorConfig; activate?: boolean }): Promise<LoopSaveResult>;
    /** 删除用户自定义声明式 loop（活动 loop 被删时回落 builtin）。 */
    delete(payload: { id: string }): Promise<LoopDeleteResult>;
  };
  file: LoopsoarDomain;
  workspace: LoopsoarDomain & {
    list(): Promise<{ workspaces: WorkspaceRecord[]; activeId: string | null }>;
    create(payload?: { root?: string; name?: string }): Promise<{
      ok: boolean;
      workspace?: WorkspaceRecord;
      workspaces: WorkspaceRecord[];
      activeId: string | null;
      error?: string;
    }>;
    select(payload: { id: string }): Promise<{
      ok: boolean;
      workspace?: WorkspaceRecord;
      workspaces: WorkspaceRecord[];
      activeId: string | null;
      error?: string;
    }>;
    /** 把工作区绑定到当前会话（输入框下方工作区选择器）。 */
    bindSession(payload: { sessionId?: string; workspaceId: string }): Promise<{
      ok: boolean;
      sessions?: SessionMeta[];
      workspaces?: WorkspaceRecord[];
      activeId?: string | null;
      error?: string;
    }>;
    /** 重命名工作区（只改显示名）。 */
    rename(payload: { id: string; name: string }): Promise<{
      ok: boolean;
      workspace?: WorkspaceRecord;
      workspaces: WorkspaceRecord[];
      activeId: string | null;
      error?: string;
    }>;
    /** 在系统文件管理器中打开工作区根目录。 */
    openFolder(payload: { id: string }): Promise<{ ok: boolean; root?: string; error?: string }>;
    remove(payload: { id: string }): Promise<{
      ok: boolean;
      workspaces: WorkspaceRecord[];
      activeId: string | null;
      error?: string;
    }>;
    status(payload?: { id?: string }): Promise<WorkspaceStatusResult>;
  };
  worktree: LoopsoarDomain & {
    create(payload: { sessionId: string }): Promise<{ ok: boolean; worktree?: SessionWorktree; error?: string }>;
    remove(payload: { sessionId: string; force?: boolean; deleteBranch?: boolean }): Promise<{ ok: boolean; error?: string }>;
    diff(payload: { sessionId: string }): Promise<{ ok: boolean; diff?: WorktreeDiff; worktree?: SessionWorktree; error?: string }>;
    merge(payload: { sessionId: string; message?: string }): Promise<{
      ok: boolean;
      committed?: boolean;
      mergeCommit?: string;
      conflicts?: string[];
      error?: string;
    }>;
  };
  /** 智能体档案（内部定制 + 外部 CLI 共用同一份 agents/*.json）。 */
  agents: LoopsoarDomain & {
    list(): Promise<{ agents: AgentSummary[]; defaultId?: string }>;
    get(payload: { id: string }): Promise<{ ok: boolean; agent?: AgentSummary; error?: string }>;
    save(payload: { profile: AgentProfileInput; setDefault?: boolean }): Promise<{ ok: boolean; agent?: AgentSummary; error?: string }>;
    remove(payload: { id: string }): Promise<{ ok: boolean; error?: string }>;
    setDefault(payload: { id: string }): Promise<{ ok: boolean; defaultId?: string; error?: string }>;
    /** 探测本机装了哪些外部 CLI；并返回「档案目录 + CLI 可见智能体」（外部程序共用同一份配置）。 */
    probeClis(): Promise<{ ok: boolean; clis: ExternalCliProbe[] }>;
    /** 命令式接入：一条命令 → 一份智能体档案（可同时设为默认）。 */
    connect(payload: { command: string; setDefault?: boolean }): Promise<{
      ok: boolean;
      agent?: AgentSummary;
      transport?: "acp" | "cli";
      resolvedBin?: string;
      error?: string;
    }>;
    /** 预热已接入的外部 CLI + 按模型查档位（类型见 externalCliTypes）。 */
    prewarm(payload?: { kinds?: ExternalCliKind[] }): Promise<PrewarmResult>;
    cliEfforts(payload: { kind: ExternalCliKind; bin?: string; model?: string }): Promise<import("./externalCliTypes.js").CliEffortsResult>;
    /** 某个外部 CLI 自己能用的模型（菜单里作为该智能体的二级列表）。 */
    cliModels(payload: { kind: ExternalCliKind; bin?: string }): Promise<{ ok: boolean; kind: ExternalCliKind; models: CliModelOption[]; note: string; error?: string }>;
    /** 探测本机装了哪些外部 CLI（Claude Code / Codex / OpenCode / Hermes / Gemini）。 */
    cliConfig(): Promise<{ ok: boolean; defaultId: string; agents: { id: string; name: string; role: string; loopId?: string; workspaceRoot?: string }[]; channelPrefix: string; agentsDir: string }>;
  };
  runtime: LoopsoarDomain & {
    status(): Promise<BootStatus>;
  };
  /** 自动更新（仅打包态 Windows 生效；开发态返回 disabled）。 */
  update: LoopsoarDomain & {
    status(): Promise<UpdateInfoView>;
    check(): Promise<UpdateInfoView>;
    download(): Promise<UpdateInfoView>;
    cancel(): Promise<UpdateInfoView>;
    install(): Promise<{ ok: boolean; error?: string; errorCode?: string }>;
  };
  /** 应用级提示：主进程透明子窗口（永远压在原生网页之上）。 */
  ui: LoopsoarDomain & {
    toast(payload: { text: string; sticky?: boolean }): Promise<{ ok: boolean }>;
  };
  /** 定时任务（主进程调度；关闭窗口到托盘后仍会触发）。 */
  schedule: LoopsoarDomain & {
    list(): Promise<ScheduleListResult>;
    save(payload: ScheduleInput): Promise<ScheduleSaveResult>;
    delete(payload: { id: string }): Promise<{ ok: boolean }>;
    run(payload: { id: string }): Promise<ScheduleRunResult>;
  };
  browser: LoopsoarDomain & {
    navigate(payload: { url: string }): Promise<{ ok: boolean; url?: string; tabId?: string; error?: string }>;
    newTab(payload?: { url?: string; afterTabId?: string; openerTabId?: string }): Promise<{ ok: boolean; tabId: string; url?: string; error?: string }>;
    closeTab(payload: { tabId: string }): Promise<{ closed: boolean }>;
    closeTabs(payload: { tabIds: string[] }): Promise<{ closed: number }>;
    duplicateTab(payload: { tabId: string }): Promise<{ ok: boolean; tabId?: string; error?: string }>;
    setTabMuted(payload: { tabId: string; muted: boolean }): Promise<{ ok: boolean }>;
    setTabPinned(payload: { tabId: string; pinned: boolean }): Promise<{ ok: boolean }>;
    reopenClosedTab(): Promise<{ ok: boolean; tabId?: string }>;
    /** 最近关闭的网页（新→旧，最多 20 条）：面板「最近关闭」分区的数据源。 */
    listClosedTabs(): Promise<{ tabs: { url: string; title: string; sessionId: string; closedAt: number; agentBound: boolean }[] }>;
    /** 按下标重开最近关闭的一条（0 = 最新）。 */
    reopenClosedTabAt(payload: { index?: number }): Promise<{ ok: boolean; tabId?: string; sessionId?: string; agentBound?: boolean }>;
    /** 删除会话时关闭该会话名下的全部网页（工作区 > 会话 > 网页；删会话才关网页，关网页不删会话）。 */
    closeSessionTabs(payload: { sessionId: string }): Promise<{ closed: number }>;
    selectTab(payload: { tabId: string }): Promise<{ selected: boolean }>;
    /** 绑定/清空用户标签与聊天会话的持久关系。 */
    bindTabSession(payload: { tabId: string; sessionId: string | null }): Promise<{ ok: boolean }>;
    /** 拖拽重排：把 tabId 移到 targetTabId 之前/之后。 */
    moveTab(payload: { tabId: string; targetTabId: string; after?: boolean }): Promise<{ ok: boolean }>;
    listTabs(): Promise<{ tabs: TabState[]; visibleSession: string }>;
    /** 结束任务工作区：关页 + 清任务快照/标记（不再复活）。 */
    endTask(payload: { sessionId: string }): Promise<{ ok: boolean }>;
    /** 主题外壳色：四角遮罩/网页切角跟随。 */
    setCornerColor(payload: { color: string }): Promise<{ ok: boolean }>;
    /** 所有任务（跨会话任务条）。 */
    /** 在目标任务内新建并选中一个 Agent 绑定空白页；不改变普通标签组。 */
    newAgentTab(payload: { sessionId: string }): Promise<{ ok: boolean; tabId?: string; error?: string }>;
    listTasks(): Promise<{ tasks: { sessionId: string; tabs: TabState[] }[]; userTabs?: TabState[]; userSession?: string; visibleSession: string }>;
    /** 进入某个任务的折叠工作区（同时应切到该会话）。 */
    showTask(payload: { sessionId: string }): Promise<{ ok: boolean; tabs: TabState[] }>;
    /** 回到全局用户标签。 */
    showUserTabs(): Promise<{ ok: boolean; tabs: TabState[] }>;
    /** 原生视图让位：页面保持实时，不再通过抓图冻结。 */
    setOverlay(payload: { open: boolean }): Promise<{ open: boolean }>;
    /** Agent 工作区接管锁：locked=true 时该会话的网页只拦真实用户事件（放行 Agent 的合成事件）。 */
    setSidebarWidth(payload: { width: number; animate?: boolean }): Promise<{ width: number }>;
    /** 底部 DOM 面板（全宽终端）占用高度：原生网页视图让出，避免被遮挡。 */
    setBottomInset(payload: { bottom: number }): Promise<{ bottom: number }>;
    /** 顶部翻译浮层占高：原生网页视图下移，保持浮层交互与滚动。 */ setTopInset(payload: { top: number }): Promise<{ top: number }>;
    back(payload?: { tabId?: string }): Promise<{ ok: boolean; url?: string; error?: string }>;
    forward(payload?: { tabId?: string }): Promise<{ ok: boolean; url?: string; error?: string }>;
    reload(payload?: { tabId?: string }): Promise<{ ok: boolean; url?: string; error?: string }>;
    /** 切换当前标签的底部开发者工具面板（F12 / Ctrl+Shift+I / 状态栏按钮）。 */
    toggleDevTools(payload?: { tabId?: string }): Promise<{ ok: boolean; open?: boolean; error?: string }>;
    /** 同步底部调试面板的高度/开合（渲染层布局变化时调用）。 */
    setDevToolsPanel(payload: { open: boolean; height?: number }): Promise<{ open: boolean }>;
    /** 历史/快捷入口缺图标时按页面 URL 回抓（data URL）。 */
    resolveFavicon(payload: { url: string }): Promise<{ favicon: string | null }>;
    /** 浏览器扩展列表。 */
    listExtensions(): Promise<{ extensions: BrowserExtensionInfo[] }>;
    /** 安装扩展：path=本地未打包目录；url=Chrome 应用商店链接或 32 位扩展 ID。 */
    installExtension(payload: { path?: string; url?: string }): Promise<{ ok: boolean; extension?: BrowserExtensionInfo; error?: string }>;
    removeExtension(payload: { id: string }): Promise<{ ok: boolean; error?: string }>;
    history(payload?: { tabId?: string }): Promise<{ entries: HistoryEntry[] }>;
    /** 删除选中的历史条目（urls 来自 history().entries；幂等）。 */
    historyRemove(payload: { urls: string[] }): Promise<{ removed: number }>;
    downloads(): Promise<{ downloads: DownloadItem[] }>;
    downloadAction(payload: { id: string; action: "cancel" | "open" | "showInFolder" | "remove" | "deleteFile" | "start" | "alwaysOpen" | "retry" }): Promise<{ ok: boolean }>;
    snapshot(): Promise<BrowserSnapshotResult>;
    screenshot(payload?: { selector?: string }): Promise<{ ok: boolean; data?: string; error?: string }>;
    /** 保存当前页面 HTML 全页到下载目录 saved-pages/。 */
    savePage(payload?: { tabId?: string }): Promise<SavePageResult>;
    /** 站点级授权账本（含 corrupt：坏条目不静默丢弃）。 */
    grants(): Promise<BrowserGrantsView>;
    /** 授予/覆盖一个站点的动作（同站点覆盖，不累积）。 */
    grantSite(payload: { origin: string; actions: string[]; ttlMs?: number; note?: string }): Promise<{ ok: boolean; entry?: BrowserGrantEntryView; error?: string }>;
    /** 撤销一个站点（幂等）。 */
    revokeSite(payload: { origin: string }): Promise<{ ok: boolean; removed: boolean; error?: string }>;
  };
  bookmarks: LoopsoarDomain & {
    /** 书签列表（最新在前；主进程已去重，上限 500）。 */
    list(): Promise<{ bookmarks: BookmarkItem[] }>;
    /** 新增书签；duplicate=true 表示已存在（返回已有项，不重复插入）。 */
    add(payload: { url: string; title?: string }): Promise<BookmarkAddResult>;
    /** 编辑书签：改标题/网址。 */
    update(payload: { id: string; title?: string; url?: string }): Promise<{ ok: boolean; bookmark?: BookmarkItem; error?: string }>;
    /** 删除书签；ok=false 表示已不存在（幂等）。 */
    remove(payload: { id: string }): Promise<{ ok: boolean }>;
  };
  /** 本机加密密码库（只读写账号元数据以及用户新输入的密码）。 */
  passwords: {
    list(): Promise<{ ok: boolean; available: boolean; entries: PasswordVaultEntry[]; error?: string }>;
    update(payload: { id: string; username?: string; password?: string }): Promise<{ ok: boolean; entry?: PasswordVaultEntry; error?: string }>;
    remove(payload: { id: string }): Promise<{ ok: boolean; removed: boolean; error?: string }>;
  };
  shortcuts: LoopsoarDomain & {
    /** 快捷方式列表（添加顺序；上限 24）。 */
    list(): Promise<{ shortcuts: ShortcutItem[] }>;
    /** 新增快捷方式；只写 example.com 时主进程补 https://。 */
    add(payload: { url: string; title?: string; icon?: string }): Promise<ShortcutWriteResult>;
    /** 编辑标题/网址/图标。 */
    update(payload: { id: string; title?: string; url?: string; icon?: string }): Promise<ShortcutWriteResult>;
    /** 删除；ok=false 表示已不存在（幂等）。 */
    remove(payload: { id: string }): Promise<{ ok: boolean }>;
    /** 移到最前（右键「移到最前」）。 */
    pin(payload: { id: string }): Promise<{ ok: boolean }>;
  };
  terminal: LoopsoarDomain & {
    /** 探测本机可用的终端配置档（cmd/PowerShell/Git Bash/Python/Node/C++；裸数组）。 */
    profiles(): Promise<TerminalProfileInfo[]>;
    /** 当前终端列表（裸数组；已退出条目保留 state:"exited" 供回放）。 */
    list(): Promise<TerminalSessionInfo[]>;
    /** 新建持久终端；缺省 cwd = 当前会话工作根。失败会 reject（中文错误消息）。 */
    open(payload: { sessionId?: string; profile: TerminalProfileKey; cwd?: string }): Promise<TerminalSessionInfo>;
    /** 原始输入（REPL 交互用；是否追加换行由 UI/用户决定）。 */
    input(payload: { terminalId: string; data: string }): Promise<TerminalActionResult>;
    /** 执行一整条命令（Enter 提交；安全判定在主进程）。 */
    run(payload: { terminalId: string; command: string }): Promise<TerminalActionResult>;
    /** 中断当前前台进程（Ctrl+C 等价）；false = 不存在/已退出（幂等）。 */
    interrupt(payload: { terminalId: string }): Promise<boolean>;
    /** 关闭终端并清理子进程树；false = 不存在/已退出（幂等）。 */
    close(payload: { terminalId: string }): Promise<boolean>;
    /** 回放终端输出缓冲；null = 该 id 不认识/已关闭。 */
    history(payload: { terminalId: string }): Promise<TerminalHistoryResult | null>;
    /** 终端环境自检（配置档 + 常见 CLI 依赖；只读探测）。 */
    diagnose(): Promise<TerminalDiagnostics>;
  };
  memory: LoopsoarDomain & {
    list(): Promise<MemoryListResult>;
    /** 回顾命名（LLM）：默认 dry-run 返回建议，apply=true 才写回 title。 */
    review(req?: { apply?: boolean }): Promise<{
      suggestions: { id: string; title: string; content: string }[];
      merges: { ids: string[]; reason: string }[];
      applied: number;
      available: boolean;
    }>;
    merge(req: { groups: { ids: string[]; reason?: string }[] }): Promise<{ merged: number; kept: string[] }>;
    /** M4：at = 回放时刻（缺省 = 现在）。 */
  graph(req?: { at?: number }): Promise<MemoryGraphResult>;
  /** 导出 Markdown 快照（只读投影，写到 memory.json 同目录的 memory.md）。 */
  exportMarkdown(): Promise<{ path: string; bytes: number; count: number }>;
    stats(): Promise<MemoryStats>;
    consolidate(): Promise<{ merged: number; archived: string[]; scanned: number }>;
    add(payload: { content: string; category: string; tags?: string[]; importance?: number }): Promise<{ added: boolean; id: string }>;
    update(payload: {
      id: string;
      content?: string;
      category?: string;
      tags?: string[];
      importance?: number;
    }): Promise<{ updated: boolean }>;
    delete(payload: { id: string }): Promise<{ deleted: boolean }>;
    clear(): Promise<{ cleared: boolean }>;
  };
  dialog: LoopsoarDomain & {
    pickPath(payload: { kind: "file" | "directory"; title?: string }): Promise<{ canceled: boolean; path: string | null }>;
  };
  settings: LoopsoarDomain & {
    listModels(payload: {
      provider: string;
      /** 正在编辑的供应商 id（取该供应商自己的已保存 Key；不要用活动供应商的 Key 冒名）。 */
      providerId?: string;
      baseUrl: string;
      model?: string;
      apiFormat?: "auto" | "openai" | "anthropic";
      apiKey?: string;
      headers?: Record<string, string>;
    }): Promise<{
      models: ProviderModel[];
      /** 每个模型的能力来源诊断（上游给了哪些字段、内置表推断出哪些字段），用于三态合并。 */
      capabilityMeta?: Record<string, { upstreamFields: string[]; inferredCaps: Record<string, unknown> }>;
      error: string | null;
    }>;
    listProviders(): Promise<{ items: ProviderItem[]; activeId: string | null }>;
    upsertProvider(payload: {
      id?: string;
      provider: string;
      baseUrl: string;
      model: string;
      apiFormat?: "auto" | "openai" | "anthropic";
      rpm?: number;
      headers?: Record<string, string>;
      models?: ProviderModel[];
    }): Promise<{ item: ProviderItem; items: ProviderItem[]; activeId: string | null }>;
    removeProvider(payload: { id: string }): Promise<{ removed: boolean; items: ProviderItem[]; activeId: string | null }>;
    setActiveProvider(payload: { id: string }): Promise<{ ok: boolean; activeId: string | null }>;
    setApiKey(payload: { apiKey: string; providerId?: string }): Promise<{ saved: boolean; hint: string; storageMode: string }>;
    clearApiKey(payload: { providerId?: string }): Promise<{ cleared: boolean }>;
    getProvider(): Promise<ProviderStatus>;
    setProvider(payload: { provider: string; baseUrl: string; model: string }): Promise<{ saved: boolean; usable: boolean; reason?: string | null }>;
    testProvider(payload: {
      provider: string;
      baseUrl: string;
      model: string;
      /** 被测供应商 id：服务端据此取该供应商自己的密钥（缺省按 provider+baseUrl 匹配）。 */
      id?: string;
      /** 表单里刚输入、尚未保存的密钥（只用于本次探测，不落盘）。 */
      apiKey?: string;
      headers?: Record<string, string>;
    }): Promise<TestProviderResult>;
    getPreferences(): Promise<{ preferences: Preferences; defaults: Preferences; searchUrlExample: string; locations: LocationsInfo }>;
    setPreferences(payload: Preferences): Promise<{ saved: boolean; preferences: Preferences }>;
    getPermissions(): Promise<PermissionsState>;
    setPermissions(payload: PermissionsState["permissions"]): Promise<{ saved: boolean; permissions: PermissionsState["permissions"] }>;
    getRules(): Promise<RulesSnapshot>;
    setRules(payload: {
      entries: {
        name?: string;
        scope: "global" | "workspace";
        enabled: boolean;
        content: string;
        workspaceId?: string;
      }[];
      deleted?: string[];
    }): Promise<{ saved: boolean; entries: RuleEntry[]; merged: RulesSnapshot["merged"] }>;
    getWorkspaceRule(payload: { workspaceId: string }): Promise<{
      workspaceId: string;
      workspaceName: string;
      workspaceRoot: string;
      id: string;
      name: string;
      path: string;
      exists: boolean;
      enabled: boolean;
      content: string;
      merged: RulesSnapshot["merged"];
      guards: RulesSnapshot["guards"];
      commandGuards: RulesSnapshot["commandGuards"];
      conflicts: RulesSnapshot["conflicts"];
      checklist: RulesSnapshot["checklist"];
    }>;
    diagnostics(): Promise<DiagnosticsInfo>;
    traces(payload: { sessionId: string; limit?: number }): Promise<TraceReportView>;
    about(): Promise<AboutInfo>;
    openDataDir(): Promise<{ ok: boolean; error?: string }>;
    openDoc(payload: { doc: "license" | "privacy" }): Promise<{ ok: boolean; path?: string; error?: string }>;
    exportBackup(payload?: { targetDir?: string }): Promise<ExportResultView>;
    exportDiagnostics(payload?: { targetDir?: string }): Promise<ExportResultView & { included?: string[] }>;
  };
  rules: LoopsoarDomain & {
    candidates(payload?: { workspaceId?: string }): Promise<{
      candidates: RuleCandidateView[];
      pending: number;
      workspaces: { id: string; name: string; root: string }[];
      activeWorkspaceId: string | null;
    }>;
    reviewSession(payload?: { sessionId?: string }): Promise<{ sessionId: string; scanned: number; added: number; proposals: number }>;
    history(payload?: { limit?: number }): Promise<{ revisions: RuleRevisionView[] }>;
    rollback(payload: { id: string }): Promise<{ ok: boolean; restored: number }>;
    learnFromSession(payload?: { sessionId?: string }): Promise<{
      sessionId: string;
      scanned: number;
      added: number;
      repeated: number;
      pending: number;
    }>;
    acceptCandidate(payload: { id: string; target?: "workspace" | "global"; text?: string }): Promise<{
      ok: boolean;
      candidate: RuleCandidateView | null;
      path: string;
      written: boolean;
    }>;
    dismissCandidate(payload: { id: string }): Promise<{ ok: boolean; candidate: RuleCandidateView | null }>;
  };
  window: LoopsoarDomain & {
    minimize(): Promise<{ ok: boolean }>;
    maximize(): Promise<{ ok: boolean; maximized: boolean }>;
    close(): Promise<{ ok: boolean }>;
    state(): Promise<{ maximizeSupported: boolean; maximized: boolean; focused: boolean }>;
  };
  skills: LoopsoarDomain & {
    list(): Promise<{ skills: SkillRecord[]; dir: string; skipped: { dir: string; reason: string }[] }>;
    reload(): Promise<{ skills: SkillRecord[]; skipped: { dir: string; reason: string }[] }>;
    setEnabled(payload: { id: string; enabled: boolean }): Promise<{ ok: boolean; skill: SkillRecord | null }>;
    remove(payload: { id: string }): Promise<{ ok: boolean }>;
    openDir(): Promise<{ ok: boolean; dir: string }>;
    import(payload: { sourcePath: string; id?: string; overwrite?: boolean }): Promise<{
      ok: boolean;
      id?: string;
      target?: string;
      files?: number;
      bytes?: number;
      warnings?: string[];
      skipped?: string[];
      error?: string;
      skills: SkillRecord[];
    }>;
  };
  mcp: LoopsoarDomain & {
    list(): Promise<{ servers: McpServerInfo[]; configPath: string }>;
    add(payload: {
      id?: string;
      name: string;
      transport?: "stdio" | "http";
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      url?: string;
      headers?: Record<string, string>;
      enabled?: boolean;
    }): Promise<{ server: McpServerInfo; servers: McpServerInfo[] }>;
    remove(payload: { id: string }): Promise<{ removed: boolean; servers: McpServerInfo[] }>;
    connect(payload: { id: string }): Promise<{ server: McpServerInfo | null; servers: McpServerInfo[] }>;
    disconnect(payload: { id: string }): Promise<{ ok: boolean; servers: McpServerInfo[] }>;
  };
  skills: LoopsoarDomain & {
    list(): Promise<{ skills: SkillRecord[]; dir: string; skipped: { dir: string; reason: string }[] }>;
    reload(): Promise<{ skills: SkillRecord[]; skipped: { dir: string; reason: string }[] }>;
    setEnabled(payload: { id: string; enabled: boolean }): Promise<{ ok: boolean; skill: SkillRecord | null }>;
    remove(payload: { id: string }): Promise<{ ok: boolean }>;
    openDir(): Promise<{ ok: boolean; dir: string }>;
    import(payload: { sourcePath: string; id?: string; overwrite?: boolean }): Promise<{
      ok: boolean;
      id?: string;
      target?: string;
      files?: number;
      bytes?: number;
      warnings?: string[];
      skipped?: string[];
      error?: string;
      skills: SkillRecord[];
    }>;
  };
  mcp: LoopsoarDomain & {
    list(): Promise<{ servers: McpServerInfo[]; configPath: string }>;
    add(payload: {
      id?: string;
      name: string;
      transport?: "stdio" | "http";
      command?: string;
      args?: string[];
      env?: Record<string, string>;
      url?: string;
      headers?: Record<string, string>;
      enabled?: boolean;
    }): Promise<{ server: McpServerInfo; servers: McpServerInfo[] }>;
    remove(payload: { id: string }): Promise<{ removed: boolean; servers: McpServerInfo[] }>;
    connect(payload: { id: string }): Promise<{ server: McpServerInfo | null; servers: McpServerInfo[] }>;
    disconnect(payload: { id: string }): Promise<{ ok: boolean; servers: McpServerInfo[] }>;
  };
  fs: LoopsoarDomain & {
    readImage(payload: { path: string }): Promise<{ ok: boolean; dataUrl?: string; mime?: string; error?: string }>;
    /** 剪贴板图片落盘（主进程限 6MB / png·jpeg·webp·gif；文件名由主进程生成）。 */
    saveImage(payload: { dataBase64: string; mime: string; name?: string }): Promise<{
      ok: boolean;
      path?: string;
      mime?: string;
      bytes?: number;
      error?: string;
    }>;
  };
  documents: LoopsoarDomain & {
    /** 用应用内标签页打开本地 Office/PDF 文件（Office 先由本机 LibreOffice 转 PDF）。 */
    open(payload: { path: string }): Promise<{
      ok: boolean;
      tabId?: string;
      title?: string;
      error?: string;
    }>;
  };
  extensions: LoopsoarDomain & {
    list(): Promise<{
      extensions: InstalledExtension[];
      dir: string;
      skipped: { dir: string; reason: string }[];
      runtime?: Record<string, ExtensionRuntimeStatus>;
      contributions?: ExtensionContributionsState | null;
      trust?: ExtensionTrustStateView;
      revocations?: import("loopsoar-contracts/extensionRegistry").ExtensionRevocation[];
      market?: { registryUrl: string; publicKey: string };
      host?: { apiVersion: string; version: string };
    }>;
    setEnabled(payload: { id: string; enabled: boolean }): Promise<{
      ok: boolean;
      error?: string;
      extension: InstalledExtension | null;
      runtime?: ExtensionRuntimeStatus;
      autoEnabled?: string[];
      cascadeDisabled?: string[];
    }>;
    start(payload: { id: string }): Promise<{ status: ExtensionRuntimeStatus; runtime: Record<string, ExtensionRuntimeStatus> }>;
    stop(payload: { id: string }): Promise<{ status: ExtensionRuntimeStatus; runtime: Record<string, ExtensionRuntimeStatus> }>;
    remove(payload: { id: string }): Promise<{ removed: boolean; error?: string; cascadeDisabled?: string[] }>;
    openDir(): Promise<{ ok: boolean; dir: string }>;
    install(payload: { sourcePath: string; allowUntrusted?: boolean; activate?: boolean; force?: boolean }): Promise<ExtensionInstallResultView>;
    rollback(payload: { id: string; allowUntrusted?: boolean }): Promise<ExtensionInstallResultView>;
    verify(payload: { id: string }): Promise<{ ok: boolean; extension: InstalledExtension | null; error?: string }>;
    trustKey(payload: { fingerprint: string; publicKey: string; publisher?: string }): Promise<{ ok: boolean; error?: string; trust?: ExtensionTrustStateView }>;
    untrustKey(payload: { fingerprint: string }): Promise<{ ok: boolean; trust?: ExtensionTrustStateView }>;
    revokeKey(payload: { fingerprint: string; reason?: string }): Promise<{ ok: boolean; error?: string; trust?: ExtensionTrustStateView }>;
    setPolicy(payload: { policy: "warn" | "strict" }): Promise<{ ok: boolean; error?: string; trust?: ExtensionTrustStateView }>;
    catalog(payload?: { refresh?: boolean }): Promise<ExtensionCatalogView>;
    setRegistry(payload: { url: string; publicKey?: string }): Promise<{ ok: boolean; registryUrl?: string; publicKeyFingerprint?: string; error?: string }>;
    installFromCatalog(payload: { id: string; version?: string; allowUntrusted?: boolean; activate?: boolean }): Promise<ExtensionInstallResultView>;
    viewMessage(payload: { id: string; viewId: string; message: unknown }): Promise<{ ok: boolean }>;
  };
  on(event: LoopsoarEvent, cb: (payload: unknown) => void): () => void;
}

declare global {
  interface Window {
    loopsoarAPI?: LoopsoarAPI;
  }
}
export {};
