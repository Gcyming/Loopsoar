/**
 * gateway 对外协议（远程侧视角）：HTTP + JSON，没有 WebSocket，没有 PTY。
 *
 * 关于名字（两次决定，都记在这里，免得下一个人再猜）：
 *   ① 本仓库历史上有个同名包，是「OpenAI 兼容的本地 Agent 代理」（把 headless Agent 暴露成
 *      /v1/chat/completions），已在 66cea93 整条删除，理由是「slime 遗留测试项，无实质作用」，
 *      并留了守卫防复活。所以这一层最初落地时先叫 remote-bridge，避免覆盖那条决定。
 *   ② 随后项目所有者明确决定：把这个名字改指「设备配对 + 三档门禁 + 结构化 API」这一层。
 *      守卫随之调整——它现在钉住的是「**不得再出现 OpenAI 兼容代理**」与「默认只监听回环」，
 *      而不是「不得存在 gateway 包」。
 * 换回这个名字是因为 gateway（对外的一扇门）才是这层的恰当名字，**不是**要复活被删的那个实现。
 *
 * 为什么不给远程侧 PTY 字节流：那等于把 shell 交出去——一旦给了，三档模式就形同虚设
 * （pty 里能跑任何命令）。结构化请求才能被判定、被审计、被降级。需要终端时，
 * 那是「本机」的能力（桌面终端 / 手机宿主），不是远程旁路的能力。
 *
 * 为什么协议放在 gateway 包里而不是 contracts：contracts 是**进程内 IPC** 的单源
 * （renderer ↔ main，几十条通道、zod 校验、四要素）。这里是**进程外 HTTP**，
 * 消费者是另一台机器上的客户端，版本策略也不同（可独立演进、要能跨版本）。
 * 把两者混在一个文件里会让「改 UI 契约」和「改远程协议」互相牵制。
 */

export const GATEWAY_SERVICE = "loopsoar-gateway";
export const GATEWAY_PROTOCOL_VERSION = 1;
export const GATEWAY_DEFAULT_PORT = 8471;
/** 请求体上限：只收结构化小载荷（一句话消息），不收文件、不收 base64 大图。 */
export const GATEWAY_BODY_LIMIT_BYTES = 1024 * 1024;

export type AccessModeName = "view" | "chat" | "full";

export interface GatewayHealth {
  ok: true;
  service: typeof GATEWAY_SERVICE;
  protocol: number;
  /** 被控机器的一句话身份（主机名 + 平台），让远程侧确认「连对了没有」。 */
  host: string;
  platform: string;
  version: string;
  /** 当前档位（远程侧可读；批准码不在这里，也永远不会在这里）。 */
  mode: AccessModeName;
  locked: boolean;
  /** 是否还有可用的配对窗口（本机生成了配对码）。 */
  pairingOpen: boolean;
}

export interface GatewayLockStatus {
  locked: boolean;
  failures: number;
  maxFailures: number;
  remaining: number;
  lockedAt: number | null;
  lockedReason: string;
}

/** POST /api/pair：一次性短码换长期令牌。令牌只在这次响应里出现。 */
export interface GatewayPairRequest {
  code: string;
  /** 设备自称的名字（"我的手机"），只用于本机辨认。 */
  label?: string;
}

export interface GatewayPairResponse {
  token: string;
  device: { id: string; label: string };
}

export interface GatewayDeviceStatus {
  mode: AccessModeName;
  label: string;
  desc: string;
  level: number;
  since: number;
  idleTimeoutMs: number;
  /** 待批准申请的时间摘要——**不含批准码**（这是整套机制的成立条件）。 */
  pending: { requestedAt: number; expiresAt: number; requester?: string } | null;
}

/** POST /api/device/request：申请切档。升 full 只会产生申请。 */
export interface GatewayModeRequest {
  mode: AccessModeName;
  requester?: string;
}

export interface GatewayModeResult {
  ok: boolean;
  mode: AccessModeName;
  /** 升 full 被挡时给出，供客户端提示「去本机批准」。 */
  code?: "local_approval_required" | "unknown_mode";
  pending?: { requestedAt: number; expiresAt: number };
  message?: string;
}

export interface GatewaySessionSummary {
  id: string;
  title: string;
  updatedAt: number;
  turns: number;
  status: "idle" | "running" | "error";
  /** 归属工作区（缺省 = 默认）；手机端据此分组。 */
  workspaceId?: string;
}

export interface GatewaySessionsResponse {
  sessions: GatewaySessionSummary[];
}

export interface GatewayViewResponse {
  sessionId: string;
  status: string;
  finalText: string;
  /** 工具调用摘要（名称 + 状态 + 时间），不含参数正文。 */
  tools: { name: string; status: string; at: number }[];
  lastSeq: number;
  updatedAt: number;
}

/** POST /api/chat：chat 档才允许（对话不直接执行危险动作，执行仍由本机权限体系把关）。 */
export interface GatewayChatRequest {
  sessionId: string;
  text: string;
}

/* ───────────────────────── 只读面（view 档就能用） ───────────────────────── */

/**
 * 远程看一眼：目录、文本文件、屏幕。
 *
 * 为什么这三样单独放 view 档：它们的共同点是**不改变本机状态**，
 * 而"看一眼进度"是远程连接里最高频、最不需要重授权的动作。
 * 代价是必须把范围钉死：路径限制在授权根内、命中敏感文件一律拒、体积有上限。
 */
export const GATEWAY_FS_MAX_BYTES = 256 * 1024;
export const GATEWAY_FS_LIST_MAX_ENTRIES = 200;
export const GATEWAY_SCREENSHOT_MAX_WIDTH = 2560;

export interface GatewayFsEntry {
  name: string;
  kind: "file" | "directory";
  bytes: number;
  modifiedAt: number;
}

export interface GatewayFsListResponse {
  path: string;
  entries: GatewayFsEntry[];
  /** 超过上限被截掉的条数（0 = 完整）。 */
  omitted: number;
}

export interface GatewayFsReadResponse {
  path: string;
  bytes: number;
  /** 只回文本；二进制/超大直接拒绝而不是塞 base64。 */
  text: string;
  /** 是否因为超过 GATEWAY_FS_MAX_BYTES 被截断。 */
  truncated: boolean;
}

/* ───────────────────────── 执行面（full 档，需单独开关） ───────────────────────── */

/**
 * 远程执行一条命令。
 *
 * 这是整套东西里唯一**不可撤销**的能力：命令跑出去就跑了。所以它有三层：
 *   · 偏好里的独立开关（gatewayExecEnabled，默认关）—— 看不见和能动手是两个量级；
 *   · 本机批准的三档模式（必须 full 档）；
 *   · 宿主的硬规则 + 分类器 + 审计（命令级）。
 */
export const GATEWAY_EXEC_MAX_OUTPUT_BYTES = 200 * 1024;
export const GATEWAY_EXEC_TIMEOUT_MS = 60_000;
export const GATEWAY_EXEC_MAX_COMMAND_CHARS = 4_000;

export interface GatewayExecRequest {
  command: string;
  /** 工作目录（必须在授权根内）；缺省用第一个授权根。 */
  cwd?: string;
}

export interface GatewayExecResponse {
  stdout: string;
  stderr: string;
  /** 退出码；被信号杀掉时为 null。 */
  code: number | null;
  timedOut: boolean;
  /** 输出被截断（超过 200KB）。 */
  truncated: boolean;
  cwd: string;
  /** 耗时（毫秒）。 */
  ms: number;
}

/* ───────────────── 完整时间线 / 审批 / 询问（远程侧要能看懂全过程） ───────────────── */

/**
 * 会话时间线：消息与工具调用混排。
 *
 * 为什么不再用"最近一轮的投影"：那是给状态灯用的（status/finalText），信息量太少。
 * 远程侧要的是**能读懂这一路发生了什么**——所以这里把磁盘消息与内核工具事件合到一条流里，
 * 按时间排序，前端直接渲染即可（不需要知道两个来源）。
 */
export interface GatewayTimelineMessage {
  kind: "message";
  role: "user" | "assistant";
  text: string;
  ts: number;
}

export interface GatewayTimelineTool {
  kind: "tool";
  toolCallId: string;
  name: string;
  status: "running" | "ok" | "failed";
  /** 参数摘要（截断，避免把大对象塞进列表）。 */
  args: string;
  /** 结果摘要（截断）。 */
  content: string;
  error?: string;
  startedAt: number;
  endedAt?: number;
}

export type GatewayTimelineItem = GatewayTimelineMessage | GatewayTimelineTool;

export interface GatewayTimelineResponse {
  sessionId: string;
  items: GatewayTimelineItem[];
  /** 超过上限时截掉了前面的部分（保留最近的）。 */
  truncated: boolean;
}

/** 工具摘要上限：够看懂调用，不至于把上下文吃满。 */
export const GATEWAY_TIMELINE_PREVIEW_CHARS = 400;
export const GATEWAY_TIMELINE_MAX_ITEMS = 400;

/* ───────────────── 远端模型 / 工作区（手机端要能选 PC 的模型） ───────────────── */

export interface GatewayModelEntry {
  id: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  thinking?: boolean;
  /** 该模型支持的思考档位（可空）。 */
  thinkingEfforts?: string[];
}

export interface GatewayProviderEntry {
  id: string;
  name: string;
  baseUrl: string;
  /** 当前选用的模型。 */
  model: string;
  models: GatewayModelEntry[];
}

export interface GatewayModelsResponse {
  providers: GatewayProviderEntry[];
  activeId: string | null;
  /** PC 当前的思考档位（偏好）。 */
  effort: string | null;
}

export interface GatewaySetModelRequest {
  providerId: string;
  /** 切换该 provider 下的模型；缺省只切换 provider。 */
  model?: string;
}

export interface GatewaySetModelResponse {
  ok: boolean;
  activeId: string | null;
  model: string | null;
}

export interface GatewayWorkspaceEntry {
  id: string;
  name: string;
}

export interface GatewayWorkspacesResponse {
  workspaces: GatewayWorkspaceEntry[];
  activeId: string | null;
}

/** 待确认的权限请求（远程侧可回答）。 */
export interface GatewayApprovalView {
  requestId: string;
  toolName: string;
  target?: string;
  reason?: string;
  requestedAt?: number;
}

export interface GatewayApprovalRespondRequest {
  requestId: string;
  choice: "allow-once" | "allow-session" | "deny";
}

/** 待回答的 ask_user（远程侧可回答）。 */
export interface GatewayAskView {
  requestId: string;
  question: string;
  options: { value: string; label: string; description?: string }[];
  allowFreeText: boolean;
  multiSelect: boolean;
  expiresAt: number;
}

export interface GatewayAskRespondRequest {
  requestId: string;
  /** 自由文本答案（单选/多选时可留空）。 */
  answer?: string;
  selected?: string[];
}

export interface GatewayChatResponse {
  accepted: true;
  sessionId: string;
  turnId: string;
}

/** 统一错误形状：远程侧只需要认一个字段。 */
export interface GatewayError {
  error: string;
  /** 档位不足时给出当前/所需，客户端能直接提示怎么升。 */
  current?: AccessModeName;
  required?: AccessModeName;
  hint?: string;
}
