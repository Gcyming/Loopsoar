/**
 * 库面导出：纯逻辑层（api 适配 + 帧解析 + 状态机）供测试与复用。
 * 页面组件不导出——它们由 main.tsx 挂载，不进入消费方 bundle 面。
 */
export { UnauthorizedError, createHostHttp, withQuery } from "./api/http.js";
export type { HostHttp, HostHttpOptions } from "./api/http.js";
export {
  asApprovalRequest,
  asHostServerFrame,
  asKernelEvents,
  asKernelProjection,
  asShellProfiles,
  asTerminalInfo,
  asTerminalServerFrame,
  parseHostServerFrame,
} from "./api/frames.js";
export { createKernelApi } from "./api/kernelApi.js";
export type { MobileKernelApi } from "./api/kernelApi.js";
export { createChatApi } from "./api/chatApi.js";
export type { ChatApi } from "./api/chatApi.js";
export { createApprovalApi } from "./api/approvalApi.js";
export type { ApprovalApi } from "./api/approvalApi.js";
export { createSessionsApi } from "./api/sessionsApi.js";
export type { SessionsApi } from "./api/sessionsApi.js";
export { createRuntimesApi } from "./api/runtimesApi.js";
export type { RuntimesApi } from "./api/runtimesApi.js";
export {
  API_FORMATS,
  LLM_MODES,
  PERMISSION_DECISIONS,
  PERMISSION_KEYS,
  asPublicSettings,
  createSettingsApi,
  emptySettings,
} from "./api/settingsApi.js";
export type { SettingsApi } from "./api/settingsApi.js";
export { Icon, ICON_PATHS, iconSource } from "./icons/index.js";
export type { IconProps, IconName } from "./icons/index.js";
export { createFsApi } from "./api/fsApi.js";
export type { FsApi } from "./api/fsApi.js";
export { createToolsApi } from "./api/toolsApi.js";
export type { ToolsApi } from "./api/toolsApi.js";
export { createMemoryApi } from "./api/memoryApi.js";
export type { MemoryApi } from "./api/memoryApi.js";
export { createAskApi } from "./api/askApi.js";
export type { AskApi } from "./api/askApi.js";
export { createTodosApi } from "./api/todosApi.js";
export type { TodosApi } from "./api/todosApi.js";
export { InvalidPairCodeError, createPairApi } from "./api/pairApi.js";
export type { PairApi } from "./api/pairApi.js";
export {
  TERMINAL_INPUT_MAX,
  TERMINAL_SIZE_MAX,
  echoForInput,
  encodeTerminalClose,
  encodeTerminalCloseSession,
  encodeTerminalInput,
  encodeTerminalInputChunks,
  encodeTerminalOpen,
  encodeTerminalProfiles,
  encodeTerminalResize,
  normalizeInputForSend,
} from "./api/terminalApi.js";
export type {
  ApprovalChoice,
  ApprovalRequestView,
  AskRequestView,
  FsEntry,
  FsListResult,
  FsReadResult,
  HealthInfo,
  MemoryItem,
  PermissionDecision,
  PermissionKey,
  PermissionSettings,
  PublicSettings,
  SettingsPatch,
  SettingsTestPayload,
  SettingsTestResult,
  TodoItem,
  TodoStatus,
  ToolCategory,
  ToolInfo,
  ChatSendResponse,
  ChatStopResponse,
  EventsResponse,
  HostServerFrame,
  LanguageAvailability,
  MobileChatMessage,
  MobileLlmInfo,
  MobileTimelineStep,
  PairResponse,
  SessionSummary,
  SessionView,
  ShellAvailability,
  TerminalInfo,
  TerminalServerFrame,
  TerminalSink,
  ViewResponse,
} from "./api/types.js";
export {
  TOKEN_STORAGE_KEY,
  applyPairingEvent,
  createBrowserTokenStore,
  createMemoryTokenStore,
  initialPairingState,
  normalizePairCode,
  pairingErrorMessage,
} from "./state/pairing.js";
export type { PairingEvent, PairingPhase, PairingState, TokenStore } from "./state/pairing.js";
export {
  applyApprovalStoreEvent,
  approvalsForSession,
  createApprovalStoreState,
} from "./state/approvalStore.js";
export type { ApprovalStoreEvent, ApprovalStoreState } from "./state/approvalStore.js";
export {
  applySessionStoreEvent,
  createSessionStoreState,
  sessionFallbackTitle,
  sessionStatusLabel,
  sortSessions,
  toSessionView,
  toSessionViews,
} from "./state/sessionStore.js";
export {
  activeAskForSession,
  applyAskStoreEvent,
  createAskStoreState,
} from "./state/askStore.js";
export type { AskEntry, AskStoreEvent, AskStoreState } from "./state/askStore.js";
export { formatBytes, formatDate, relativeTime, sessionMeta } from "./state/format.js";
export type { SessionStoreEvent, SessionStoreState } from "./state/sessionStore.js";
export {
  applyKernelEventsFrame,
  createMobileKernelState,
  ensureKnownUserMessage,
  injectTurnUserMessages,
  readUserText,
  shouldResync,
  stateFromProjection,
} from "./state/kernelSync.js";
export type { KernelChatMessage, KernelFrameApplyResult, MobileKernelState } from "./state/kernelSync.js";
export {
  applyTerminalScreenEvent,
  initialTerminalScreenState,
  shouldStartTerminal,
  sortProfiles,
} from "./state/terminalScreen.js";
export type { TerminalScreenEvent, TerminalScreenState, TerminalScreenStatus } from "./state/terminalScreen.js";
