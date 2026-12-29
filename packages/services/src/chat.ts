// §5 services 包 / ChatService 流式编排（T3 真接线）
// 流程：buildSystemSegments → runToolLoop（真引擎：四闸/心跳/转向）→ 每轮声称核验 → 事件归一
// 权限：InternalToolExecutor 内做 类别策略 → 敏感步骤写死确认 → sandbox.checkPermission；
//       confirm/deny 走 PermRequestBus（挂起 + 超时按拒绝）
// 设计：services 不 import electron；全部能力经注入（llm/platform/registry/sandbox）。
import type { LlmClient } from "loopsoar-core/llm";
import type { EngineKernel, KernelSession } from "loopsoar-core/engine";
import { ApprovalBroker, type PendingApproval } from "loopsoar-core/approval";
import { diffToolSurface, toolSurfaceNote } from "loopsoar-core/engine";
import type { LoopsoarPlatform } from "loopsoar-core/platform";
import { buildSystemSegments, assertStableUnchanged } from "loopsoar-core/session";
import { canUseTool } from "loopsoar-core/agent";
import { currentWallClockLine, withWallClockPrefix } from "loopsoar-core/messageTime";
import {
  runToolLoop,
  createPauseGate,
  type PauseGate,
  type ToolCall,
  type ToolLoopOpts,
  type ToolLoopOutcome,
} from "loopsoar-core/tool_loop";
import { auditClaims, type ClaimFinding } from "loopsoar-core/claims";
import { applyOutputFilter, createStreamFilter } from "loopsoar-core/filter";
import type { LoopEvent } from "loopsoar-core/events";
import { SteerBus } from "loopsoar-core/steerBus";
import type { ToolRegistry } from "loopsoar-core/tools/registry";
import type { SandboxManager, PermissionKind } from "loopsoar-core/sandbox";
import {
  decisionFor,
  categoryForToolPermissions,
  type Permissions,
} from "loopsoar-core/permissions";
import { classifySensitiveStep } from "loopsoar-core/sensitiveSteps";
import { toolTargetOf } from "loopsoar-core/toolPolicy";
import {
  blockedBySoul,
  decide as decideSoul,
  explain as explainSoul,
  shortExplain as shortExplainSoul,
  decideAdvice as decideSoulAdvice,
  verify as verifySoul,
  planQueries,
  questEntryTerms,
  praxisDirective,
  questDirective,
  runPraxis,
  shouldQuest,
} from "loopsoar-core/soul";
import type {
  PraxisConfig,
  PraxisRuleRow,
  SoulDecision,
  SoulGaps,
} from "loopsoar-core/soul";
import { createSoulReview, reportQuestOutcome } from "./soulReview.js";
import { assembleTurn } from "./turnAssembly.js";
import {
  createCompactionProgressHandlers,
  estimateKnownOverhead,
  MeasuredInputMemory,
  observeMeasuredInput,
  resolveTurnToolSurface,
} from "./chatTurnBudget.js";
import { StreamChunkBatcher, type ChunkBatch, type ChunkItem } from "./events.js";
import { createOutputPipeline } from "./outputPipeline.js";
import { evaluateSharedToolPolicy } from "./screenPolicy.js";

/** Agent 身份（身份铁律的稳定段来源）。 */
export interface ChatAgent {
  name: string;
  role: string;
}

/** 事件类型（与 core LoopEvent.type 对齐；shell 按此映射到 chat:stream:<type>，steer 走专用事件）。 */
export type ChatEventType =
  | "chunk"
  | "reasoning"
  | "tool"
  | "tool_start"
  | "steer"
  | "progress"
  | "done"
  | "error"
  | "heartbeat";

/** 引导投递结果（与契约 ChatSteerResultSchema 对齐）。 */
export interface SteerDeliveryResult {
  accepted: boolean;
  steerId: string;
  reason?: "no-running" | "full" | "empty" | "duplicate";
}

/**
 * Agent-Loop 注入签名：入参与 runToolLoop 一致（含事件 sink），额外带 sessionId 供 loop
 * 运行时/安全模式回退使用；壳层用 LoopRegistry 包装成该签名（见 shell/loopRuntime.ts）。
 */
export type ChatLoopRunner = (input: ToolLoopOpts & { sessionId: string }) => Promise<ToolLoopOutcome>;

export interface ToolGuardInput {
  toolName: string;
  args: Record<string, unknown>;
  sessionId: string;
  kind?: string;
  target?: string;
  workspaceRoot?: string;
}

export interface ToolGuardOutput {
  action: "allow" | "deny";
  reason?: string;
}

export type ToolGuardHook = (input: ToolGuardInput) => ToolGuardOutput | null | undefined;

export interface ChatServiceOptions {
  /** 未注入时 stream 返回可读错误（不崩溃）——装配层负责注入。 */
  llm?: LlmClient;
  platform?: LoopsoarPlatform;
  registry?: ToolRegistry;
  sandbox?: SandboxManager;
  /** Agent 工具白名单（undefined=全部；[]=全禁；非空=仅名单内；先于沙箱判定）。 */
  toolAllowlist?: string[];
  /** 规则文件注入（AGENTS.md 合并文本）；每次 stream 时调用，保存规则后即时生效。 */
  getSystemRules?: (sessionId?: string) => string;
  /** 规则守卫：工具执行前调用；返回 deny 时直接拒绝（规则编译成权限边界）。 */
  guardToolCall?: ToolGuardHook;
  /** 记忆召回注入（按用户消息取相关记忆，放进 volatile 段）。 */
  getMemoryFor?: (userText: string, sessionId?: string) => string;
  /** 每次工具调用（E-M1）：用于记录 tool/session 使用事件，不改变循环行为。 */
  onToolCall?: (toolName: string, sessionId: string) => void;
  /** 每次工具结果（成功/失败）：用于把失败证据写进记忆；不改变循环行为。 */
  onToolResult?: (input: {
    toolName: string;
    sessionId: string;
    ok: boolean;
    error?: string;
    args?: Record<string, unknown>;
  }) => void;
  /** 技能注入（与扩展/MCP 隔离：仅 SKILL.md 文本，不提供工具）。 */
  getSkillPrompt?: (userText: string) => string;
  /** 扩展声明式指令（仅已启用扩展）；放 volatile 段，不提供工具/代码执行。 */
  getExtensionPrompt?: (sessionId?: string) => string;
  /**
   * 扩展代码级 turn.start 钩子：返回值 promptAppend 追加进 volatile 段。
   * 失败/超时由壳层兜底（不阻断本轮），因为事件钩子不是安全边界。
   */
  onTurnStart?: (input: { sessionId: string; userText: string }) => Promise<{ promptAppend?: string } | void> | { promptAppend?: string } | void;
  /** 扩展 turn.end 钩子（旁路，不影响聊天结果）。 */
  onTurnEnd?: (input: { sessionId: string; userText: string; result: ChatStreamResult }) => void;
  /** tool.before 钩子：在权限/沙箱/确认全部通过后、真正执行前调用；allow=false 否决本次调用。 */
  beforeTool?: (input: { toolName: string; args: Record<string, unknown>; sessionId: string }) => Promise<{ allow: boolean; reason?: string } | void> | { allow: boolean; reason?: string } | void;
  /** tool.after 钩子（旁路，不影响工具结果）。 */
  afterTool?: (input: { toolName: string; args: Record<string, unknown>; sessionId: string; ok: boolean; error?: string }) => void;
  /** 流结束后的旁路回调（自动技能候选等）；不得阻塞/改变聊天结果。 */
  onTurnComplete?: (event: { sessionId: string; userText: string; result: ChatStreamResult }) => void;
  /** 权限策略（设置 · 权限）；每次工具调用前读取，保存后即时生效。 */
  permissionPolicy?: () => Permissions;
  /** 当前会话的工作根目录（工作区 / worktree）；作为每次工具权限判定的作用域根（不修改沙箱全局根）。 */
  resolveWorkspaceRoot?: (sessionId?: string) => string | undefined;
  /** 惰性获取 LLM 客户端（设置面板保存供应商后立即生效，无需重启）。 */
  getLlm?: (sessionId?: string) => LlmClient | undefined;
  /**
   * 按模式 + 会话解析工具白名单（plan=只读，build=默认 Agent 白名单）。
   * 为什么要 sessionId：会话级开关（如「浏览器控制」关闭）只能按会话收窄工具面；
   * 返回值同时用于模型可见面（registry.toolSchemas）与执行闸，undefined 才表示「全部可见」。
   */
  getToolAllowlist?: (mode?: "build" | "plan", sessionId?: string, userText?: string) => string[] | undefined;
  /** 当前模型上下文窗口（tokens）；用于历史/loop 自动压缩预算（未标注时按 128k 兜底）。 */
  getContextWindow?: () => number | undefined;
  /** 上下文压缩触发阈值（占窗口比例；设置 · 通用；缺省 0.75）。 */
  getContextCompressRatio?: () => number | undefined;
  /** 当前模型是否支持视觉（undefined = 未知，按支持处理并让上游裁决）。 */
  getModelVision?: () => boolean | undefined;
  /** 当前模型最大输出（tokens）；作为请求 max_tokens 的上限，未配置则回退 4096。 */
  getMaxOutputTokens?: () => number | undefined;
  /** stable 段校验结果（供壳层日志；changed=false 表示与前一轮同输入下字节一致）。 */
  onStableSegment?: (info: { sessionId: string; changed: boolean; length: number }) => void;
  /** Agent 循环上限（设置 · 通用可调；缺省使用 core 默认）。 */
  getAgentLimits?: () => {
    maxRounds?: number;
    maxToolCalls?: number;
    repeatToolWarnAt?: number;
    repeatToolStopAt?: number;
  };
  /** 会话历史（持久化消息，按时间正序）；缺省则单轮对话。 */
  getHistory?: (sessionId: string) => { role: "user" | "assistant"; content: string; ts?: number }[];
  /**
   * 读取图片附件（当前用户轮的 `【附件】<path>`）：返回 base64 供多模态消息使用。
   * 由壳层注入（扩展名白名单 + 6MB 上限在 imageRead 内）；services 不直接碰 fs。
   */
  /**
   * 读取图片附件 → 多模态 part；返回 { error } 表示「明确失败」（会以 progress 提示用户），
   * null = 与当前模型无关。旧实现静默丢弃失败，用户会以为模型看到了图。
   */
  readImageAttachment?: (path: string) => { mime: string; base64: string } | { error: string } | null;
  /** 权限确认请求回调（壳层推送到渲染层弹窗）。 */
  onPermissionRequest?: (request: PermissionRequestEvent) => void;
  /** 权限确认结算回调（弹窗可能由界面或自动化关闭，统一通知渲染层出队）。 */
  onPermissionResolved?: (requestId: string) => void;
  agent?: ChatAgent | (() => ChatAgent | undefined); // 固定身份，或每轮动态读取当前内置智能体。
  /** 权限确认超时（默认 300s，超时按拒绝）。 */
  permTimeoutMs?: number;
  /** 投票端（默认 ["ui"]）；移动端传 ["ui","mobile"]，任一端可结算，超时仍拒绝。 */
  permVoters?: readonly string[];
  /**
   * 敏感步骤（登录 / 支付 / 不可撤销操作）是否**写死确认**：默认 true。
   * 为什么是「写死」：类别策略（设置·权限）是长期授权，这类动作一旦误触发不可撤销，
   * 必须每次单独确认，不能被 allow 或「本次会话总是允许」绕过。
   * 返回 false 仅用于调试/兼容旧行为；生产装配应保持默认值。
   */
  sensitiveAlwaysConfirm?: () => boolean;
  /**
   * Agent-Loop 运行器（shell 注入 LoopRegistry.run）：有则替代直接 runToolLoop，
   * 让「可插拔 loop + 安全模式回退」生效；缺省退回内置 runToolLoop（行为不变）。
   */
  runLoop?: ChatLoopRunner;
  /**
   * 输出过滤（身份边界，默认 true）：chunk 文本跨 chunk 掩码模型自称，finalText 整体再过滤一次。
   * 关闭仅用于调试/内部对比，生产应保持开启。
   */
  filterOutput?: boolean;
  /** Agent-Loop 调试回调（由壳层按 LOOPSOAR_LOOP_DEBUG 注入；services/core 不直接读环境）。 */
  loopDebug?: (event: string, detail?: unknown) => void;
  /**
     * 器魂开关（默认 true）：每轮先由 `soul.decide()` 判断"该开哪几路锋刃"，
   * 据此收窄本轮的**工具可见面**与**执行器准入**。
   *
   * 为什么放在 services 而不是 loop：阶段是「这一轮用什么」的判断，
   * 而 loop 是「怎么用」的执行器。判断必须先于执行，且在装配工具面的地方落地。
   * 器魂只影响「开哪几路」，**永不影响**「这一路要不要确认」——
   * 后者仍在 permissions/sandbox 的 fail-closed 链上，两者不可混。
   */
  soulEnabled?: () => boolean;
  /**
   * 器魂的未知账本（来自她自己的 state）：unknown_terms / quest_questions / self_wants。
   *
   * 为什么由壳层注入而不是 services 自己读：账本在她的 state 里（可能来自另一个进程），
   * services 不碰 IO。没注入时求索指令退化为"这一轮是补知识缺口"的通用版，仍可用。
   */
  getSoulGaps?: () => SoulGaps;
  /** 器魂建议的信号源（规则候选积压 / 记忆重复 / 技能候选…）；不注入则永远不提。 */
  getSoulSignals?: () => import("loopsoar-core/soul").AdviceSignals;
  /**
   * 求索闭环的回写口：这一轮查过哪些词、结果如何。
   *
   * answered = 带上了可核验来源（关闭缺口）；not-found = 诚实地说没查到（累积）；rejected = 来源不够格（累积）。
   * 不注入就永远不累积缺口——求索会退化成每轮都问同一个问题。
   */
  onSoulQuestOutcome?: (input: {
    terms: string[];
    outcome: "answered" | "not-found" | "rejected";
  }) => void;
  /**
   * 器魂的**外生场景卡**：宿主从外部观测拿到的「观测 → 应当结果」，加上她提的候选规则。
   *
   * 为什么必须由宿主注入、而 services 绝不自己造：
   *   卡上 `expected` 一旦从她自己的事实库取，整套验证就退化成循环论证——
   *   她用自己的数据出题、用自己的规则答题、用自己的叙述判分。
   *   所以这一层只做"在卡上求值并如实报档位"，卡从哪来是宿主的责任。
   *
   * 没注入时这一层完全不介入（`praxisDirective` 返回空串），主链路行为不变。
   */
  getSoulPraxis?: () => PraxisConfig;
  /** 规则账：上一轮每条规则的置信度。壳层存，services 只读。 */
  getSoulPraxisLedger?: () => Record<string, PraxisRuleRow> | undefined;
  /** 这一轮跑完把新账交回壳层存。不注入则规则账不跨轮（refuted 就不会累积）。 */
  setSoulPraxisLedger?: (ledger: Record<string, PraxisRuleRow>) => void;
  /**
   * 内核事件日志（可选）：注入后本轮每一条流事件都会同步落进 EventLog。
   *
   * 为什么放在 services 而不是壳层：事件是在这里产生的（emit 是唯一出口），
   * 若让壳层从 chat:stream:* 再抄一遍，就变成了「UI 事件」而不是「内核事实」，
   * 断线/多端/移动端仍然拿不到可续读的日志。
   * 不注入 = 完全回到旧行为（测试/单轮调用无需内核）。
   */
  kernel?: EngineKernel;
  /**
   * 工具结果过长时的落盘回调（壳层注入）：返回可读路径，路径会写进模型的截断标注。
   * 不注入也能跑（退化为「完整内容见工具卡片」），但长任务会因此丢细节。
   */
  spillToolResult?: (input: { sessionId: string; toolCallId: string; toolName: string; text: string }) => string | undefined;
}

export interface ChatInput {
  message: string;
  sessionId?: string;
  /** build=允许执行工具；plan=只读规划。 */
  mode?: "build" | "plan";
  /** 推理等级（模型声明支持时透传给厂商）。 */
  reasoningEffort?: string;
  /**
   * 后台自主会话（定时任务）：普通工具确认直接放行；敏感步骤（登录/支付/不可撤销）
   * 仍然拒绝，而不是无人应答地挂起。只能由壳层内部注入，不来自 IPC。
   */
  autonomous?: boolean;
  /** 会话历史（持久化消息）；缺省则退化为单轮。 */
  getHistory?: (sessionId: string) => { role: "user" | "assistant"; content: string; ts?: number }[];
  /** 内部取消信号（子代理超时等）；不来自 IPC，避免渲染层注入。 */
  signal?: AbortSignal;
}

/** 权限确认请求（浮层 UI 据此弹窗；requestId 用于 resolvePermission 结算）。 */
export interface PermissionRequestEvent {
  requestId: string;
  /** 发起确认的会话：渲染层据此只在对应会话里弹窗（后台会话不抢当前界面）。 */
  sessionId?: string;
  toolName: string;
  target?: string;
  kind?: string;
  /** 敏感步骤类别（login/payment/irreversible）；普通确认缺省。 */
  category?: string;
  /** 人读原因（敏感步骤时为「敏感步骤：登录/账号（…）」）；普通确认缺省。 */
  reason?: string;
}

export interface ChatStreamResult {
  status: LoopRunStatus;
  reason: string;
  finalText: string;
  usage: {
    rounds: number;
    toolCalls: number;
    totalTokens: number;
    wallClockMs: number;
    /** 上游提供拆分时的 prompt / completion tokens（成本估算用）。 */
    inputTokens?: number;
    outputTokens?: number;
  };
  chunks: ChunkBatch[];
  /** 声称核验发现（仅列出 exists=false 的可疑声称）。 */
  claims: ClaimFinding[];
}

type LoopRunStatus = ToolLoopOutcome["status"];

/**
 * 权限请求总线：挂起式确认。
 * 为什么挂起：confirm 语义就是「等用户点」；超时按 deny 是 fail-closed 的必然选择。
 */
export class PermRequestBus {
  /** 委托内核 ApprovalBroker（多端一次结算 + 幂等 + pass 语义）；投票端由构造参数给出。 */
  private readonly broker: ApprovalBroker;

  constructor(timeoutMs = 300_000, onSettled?: (requestId: string) => void, voters: readonly string[] = ["ui"]) {
    this.broker = new ApprovalBroker({
      timeoutMs,
      voters: voters.length > 0 ? voters : ["ui"],
      ...(onSettled ? { onSettled: (outcome) => onSettled(outcome.eventId) } : {}),
    });
  }

  request(decision: { requestId: string; toolName: string; target?: string; reason?: string }): Promise<{
    choice: "allow-once" | "allow-session" | "deny";
    customReason?: string;
  }> {
    return this.broker
      .request({
        eventId: decision.requestId,
        toolName: decision.toolName,
        ...(decision.target ? { target: decision.target } : {}),
        ...(decision.reason ? { reason: decision.reason } : {}),
      })
      .then((outcome) => ({
        choice: outcome.choice,
        ...(outcome.customReason ? { customReason: outcome.customReason } : {}),
      }));
  }

  /** 结算某请求（由 shell 的 perm:respond 调用）。已结算/未知一律 false（幂等）。 */
  resolve(requestId: string, choice: "allow-once" | "allow-session" | "deny", customReason?: string, voter = "ui"): boolean {
    return this.broker.respond(requestId, voter, choice, customReason);
  }

  /** 清理全部挂起请求（会话终止/应用退出）。 */
  clearAll(): void {
    this.broker.clearAll();
  }

  /** 当前挂起快照（重连的端据此恢复弹窗，不必等用户重新触发）。 */
  pending(): PendingApproval[] {
    return this.broker.list();
  }

  get size(): number {
    return this.broker.size;
  }
}

/**
 * 由工具权限声明推导**沙箱** kind（终端优先，browser/网络并列其次，写再次，其余读）。
 *
 * 为什么 browser 映射成 network：沙箱的 PermissionKind 只有 read/write/terminal/network 四档，
 * 与 L0–L5 形式化分级一一对应（tests/core/permissionLevels.spec.ts 有等式断言），不为策略概念扩档。
 * 浏览器动作在沙箱层就是 L4 网络访问；「浏览器操作」是更细的**策略**档，由
 * categoryForToolPermissions 判定 —— 即「策略按 browser 档、沙箱按 network 级」，两层各管各的。
 */
function kindOfTool(permissions: Record<string, unknown> | undefined): PermissionKind {
  if (!permissions) return "read";
  if (permissions.terminal) return "terminal";
  if (permissions.browser) return "network";
  if (permissions.network) return "network";
  if (permissions.write) return "write";
  return "read";
}

/**
 * 解析「模型可见工具面」（装配层用的纯函数；抽出来是为了脱离 electron 单测）。
 *
 * 规则：
 *   · exclude 为空 → 原样返回 base（undefined 仍表示「全部可见」）；
 *   · base === undefined（= 全部可见）→ 以 allNames（注册表名字全集）为基剔除。
 *     这里绝不能直接返回 undefined：那会把被剔除的工具又放回模型可见面（审计 P0-1 的同一个坑）；
 *   · base 非 undefined → 从 base 中剔除。
 */
export function resolveToolSurface(options: {
  base: readonly string[] | undefined;
  allNames: readonly string[];
  exclude: readonly string[];
}): string[] | undefined {
  const { base, allNames, exclude } = options;
  if (exclude.length === 0) return base === undefined ? undefined : [...base];
  const drop = new Set(exclude);
  if (base === undefined) return allNames.filter((name) => !drop.has(name));
  return base.filter((name) => !drop.has(name));
}

/**
 * 该工具是否「并发安全」（可与其他只读工具同批并行）。
 *
 * 判据只看工具自己声明的权限类别，不看名字、不看参数：
 *   · 必须声明 read；
 *   · 不得声明 write / terminal / network / browser（这四类都会产生副作用或占用单点资源：
 *     浏览器是单标签串行、终端要独占会话、网络要走 SSRF 钉扎、写入要保证顺序）。
 * 未注册的工具一律按不安全处理（fail-closed：宁可串行，也不要乱序写）。
 */
export function isConcurrencySafeTool(registry: ToolRegistry | undefined, name: string): boolean {
  if (name.startsWith("browser_")) return false;
  const permissions = registry?.get(name)?.permissions as Record<string, unknown> | undefined;
  if (!permissions || permissions.read !== true) return false;
  return !permissions.write && !permissions.terminal && !permissions.network && !permissions.browser;
}

/** 工具执行器：权限判定 → 执行（allow）/ 挂起确认（confirm）/ 拒绝（deny）。 */
export class InternalToolExecutor {
  constructor(
    private opts: {
      registry?: ToolRegistry;
      sandbox?: SandboxManager;
      /** Agent 工具白名单：执行器第一道闸（fail-closed，先于沙箱）。 */
      toolAllowlist?: string[];
      /** 权限策略（类别默认决策）：第二道闸，先于沙箱。 */
      permissionPolicy?: () => Permissions;
      /** 确认请求回调（弹窗 UI）。 */
      onPermissionRequest?: (request: PermissionRequestEvent) => void;
      permBus: PermRequestBus;
      platform?: LoopsoarPlatform;
      agentId: string;
      sessionId: string;
      /** 当前会话的工作根目录（工作区/ worktree）；作为本次权限判定的作用域根（不回写沙箱全局根）。 */
      resolveWorkspaceRoot?: (sessionId?: string) => string | undefined;
      /** 敏感步骤写死确认开关（默认 true；仅调试/兼容旧行为可关）。 */
      sensitiveAlwaysConfirm?: () => boolean;
      /** 后台自主会话：普通确认自动放行，敏感步骤直接拒绝（避免无人应答挂起）。 */
      autoConfirm?: boolean;
      /** 规则守卫（按会话解析当前规则并编译）。 */
      guardToolCall?: ToolGuardHook;
      /** 扩展 tool.before（安全闸之后、执行之前）。 */
      beforeTool?: (input: { toolName: string; args: Record<string, unknown>; sessionId: string }) => Promise<{ allow: boolean; reason?: string } | void> | { allow: boolean; reason?: string } | void;
      /** 扩展 tool.after（旁路）。 */
      afterTool?: (input: { toolName: string; args: Record<string, unknown>; sessionId: string; ok: boolean; error?: string }) => void;
    },
  ) {}

  async invoke(toolCall: ToolCall): Promise<{ ok: boolean; content: string; error?: string }> {
    const { registry, sandbox, permBus } = this.opts;
    const tool = registry?.get(toolCall.name);
    // 执行前按 schema 有限校验/修复；未知工具仍由下方权限链给出更准确的错误码。
    const validation = tool ? registry?.validateCall(toolCall.name, toolCall.args ?? {}, { stripUnknown: true }) : undefined;
    if (validation && !validation.ok) {
      return { ok: false, content: `[错误] 工具 ${toolCall.name} 参数校验失败：${validation.errors.slice(0, 4).join("；") || "参数不符合工具 schema"}`, error: "invalid-arguments" };
    }
    const args = (validation?.ok ? validation.value : toolCall.args ?? {}) as Record<string, unknown>;
    const sessionRoot = this.opts.resolveWorkspaceRoot?.(this.opts.sessionId);
    // 决策链只有一处（core/toolPolicy）：类别/敏感/沙箱/规则/白名单的优先级写在纯函数里，
    // 壳层只负责「算沙箱结论 → 弹窗 → 执行」，不再自己拼一遍 if/else。
    const sandboxDecision = sandbox
      ? sandbox.checkPermission(
          {
            agentId: this.opts.agentId,
            sessionId: this.opts.sessionId,
            toolName: toolCall.name,
            target: toolTargetOf(categoryForToolPermissions(tool?.permissions as Record<string, unknown> | undefined), args),
            kind: kindOfTool(tool?.permissions as Record<string, unknown> | undefined),
          },
          sessionRoot ? { workspaceRoot: sessionRoot } : undefined,
        )
      : undefined;
    const ruleDecision = this.opts.guardToolCall?.({
      toolName: toolCall.name,
      args,
      sessionId: this.opts.sessionId,
      kind: kindOfTool(tool?.permissions as Record<string, unknown> | undefined),
      target: toolTargetOf(categoryForToolPermissions(tool?.permissions as Record<string, unknown> | undefined), args),
      workspaceRoot: sessionRoot,
    });
    const decision = evaluateSharedToolPolicy({
      toolName: toolCall.name,
      args,
      agent: { toolAllowlist: this.opts.toolAllowlist },
      known: Boolean(tool),
      assembled: Boolean(registry && sandbox),
      ...(tool ? { toolPermissions: tool.permissions as Record<string, unknown> } : {}),
      ...(this.opts.permissionPolicy ? { permissions: this.opts.permissionPolicy() } : {}),
      ...(sandboxDecision ? { sandbox: { action: sandboxDecision.action, reason: sandboxDecision.reason, level: sandboxDecision.level } } : {}),
      rule: ruleDecision ?? null,
      ...(this.opts.sensitiveAlwaysConfirm ? { sensitiveAlwaysConfirm: this.opts.sensitiveAlwaysConfirm() } : {}),
      ...(this.opts.autoConfirm ? { autoConfirm: true } : {}),
    });

    if (decision.action === "deny") {
      return { ok: false, content: `[错误] ${decision.reason}`, error: decision.code };
    }
    if (decision.action === "confirm") {
      const requestId = `perm-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const reason = decision.code === "sensitive-confirm" ? decision.sensitive?.reason : undefined;
      this.opts.onPermissionRequest?.({
        requestId,
        sessionId: this.opts.sessionId,
        toolName: toolCall.name,
        ...(decision.target ? { target: decision.target } : {}),
        kind: kindOfTool(tool?.permissions as Record<string, unknown> | undefined),
        ...(decision.sensitive?.category ? { category: decision.sensitive.category } : {}),
        ...(reason ? { reason } : {}),
      });
      const result = await permBus.request({ requestId, toolName: toolCall.name, target: decision.target, reason });
      if (result.choice === "deny") {
        return {
          ok: false,
          content: `[错误] 确认被拒绝：${result.customReason ?? "用户拒绝"}${reason ? `（${reason}）` : ""}`,
          error: "denied",
        };
      }
      // 敏感步骤不写会话白名单（rememberable=false）：下一次仍须单独确认。
      if (result.choice === "allow-session" && decision.rememberable) {
        sandbox?.approveToolForSession(this.opts.agentId, toolCall.name, this.opts.sessionId);
      }
    }

    const hookInput = {
      toolName: toolCall.name,
      args,
      sessionId: this.opts.sessionId,
    };
    // 扩展 tool.before：位置在全部安全闸之后，扩展只能「否决」不能「放行」；
    // 钩子异常按允许处理（否则一个坏扩展会让所有工具不可用）。
    if (this.opts.beforeTool) {
      try {
        const verdict = await this.opts.beforeTool(hookInput);
        if (verdict && verdict.allow === false) {
          return {
            ok: false,
            content: `[错误] 扩展否决了工具调用：${verdict.reason ?? "未说明原因"}`,
            error: "extension-veto",
          };
        }
      } catch {
        // fail-open：事件钩子不是安全边界
      }
    }
    if (!tool) {
      // 理论上不可达（decision 已在 unknown-tool 处拒绝），保留兜底让类型与运行时都闭合。
      return { ok: false, content: `[错误] 未知工具 ${toolCall.name}（不在注册表）`, error: "unknown-tool" };
    }
    const result = await tool.execute({
      agentId: this.opts.agentId,
      sessionId: this.opts.sessionId,
      platform: this.opts.platform as never,
      params: args,
    });
    try {
      this.opts.afterTool?.({
        ...hookInput,
        ok: result.ok,
        ...(result.error ? { error: result.error } : {}),
      });
    } catch {
      // 旁路回调失败不影响工具结果
    }
    return { ok: result.ok, content: result.content, error: result.error };
  }
}

/**
 * ChatService：流式编排核心。
 * 事件以 ChunkItem 形式交给 sink（meta.type = chunk/reasoning/tool/progress/done/error/heartbeat），
 * shell 层据此映射到 chat:stream:<type> 推送；batcher 负责 40ms/24000 字合批。
 */
function imageAttachmentParts(
  text: string,
  read: ((path: string) => { mime: string; base64: string } | { error: string } | null) | undefined,
): {
  parts: { type: "image"; mime: string; base64: string }[];
  skipped: { path: string; reason: string }[];
} {
  const parts: { type: "image"; mime: string; base64: string }[] = [];
  const skipped: { path: string; reason: string }[] = [];
  if (!read) return { parts, skipped };
  // 新格式带闭合标记：路径可以和正文同处一行（旧格式会把「路径 + 用户后写的文字」整段当成路径，
  // 导致 extname 变成 “.png 除了作业…”，图片永远被判成不支持）。旧格式仍兼容。
  const closed = /【附件】([^\n]*?)【\/附件】/g;
  const legacy = /【附件】([^\n]+)/g;
  const found = new Set<string>();
  const collect = (regex: RegExp, trimClosingMarker: boolean): void => {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      let path = match[1]?.trim() ?? "";
      if (!path) continue;
      if (trimClosingMarker) {
        const index = path.indexOf("【/附件】");
        if (index >= 0) path = path.slice(0, index).trim();
      }
      if (!path || found.has(path)) continue;
      found.add(path);
      const image = read(path);
      if (!image) continue;
      if ("error" in image) skipped.push({ path, reason: image.error });
      else parts.push({ type: "image", mime: image.mime, base64: image.base64 });
    }
  };
  collect(closed, false);
  collect(legacy, true);
  return { parts, skipped };
}

export class ChatService {
  private permBus: PermRequestBus;
  /** sessionId → 当前运行中的转向总线（steer 注入用） */
  private steerBuses = new Map<string, SteerBus>();
  private aborts = new Map<string, AbortController>();
  /** 每会话上一轮广播的工具名（用于算差异；只存名字，不存 schema）。 */
  private toolSurfaces = new Map<string, string[]>();
  /** sessionId → 暂停门（当前流结束即清理；暂停不打断正在执行的工具）。 */
  private pauseGates = new Map<string, PauseGate>();
  /** sessionId → 上一轮 stable 段 + 输入指纹；同输入下必须字节级不变。 */
  private stableSegments = new Map<string, { key: string; stable: string }>();
  private readonly measuredInputs = new MeasuredInputMemory();

  constructor(private opts: ChatServiceOptions = {}) {
    this.permBus = new PermRequestBus(
      opts.permTimeoutMs ?? 300_000,
      (requestId) => this.opts.onPermissionResolved?.(requestId),
      opts.permVoters,
    );
  }

  /** 供 shell 的 perm:respond 与移动端 WS 调用（voter 缺省 "ui"）。 */
  resolvePermission(requestId: string, choice: "allow-once" | "allow-session" | "deny", customReason?: string, voter = "ui"): boolean {
    return this.permBus.resolve(requestId, choice, customReason, voter);
  }

  /** 停止某会话的进行中流（abort 后工具轮以 aborted 收束）。 */
  stop(sessionId: string): boolean {
    const controller = this.aborts.get(sessionId);
    if (!controller) return false;
    controller.abort();
    this.aborts.delete(sessionId);
    this.steerBuses.delete(sessionId);
    this.pauseGates.delete(sessionId);
    return true;
  }

  /**
   * 暂停某会话：只置门状态，当前工具执行完才在下一个边界等待。
   * 返回 false = 该会话当前没有运行中的流（UI 不必显示暂停态）。
   */
  pause(sessionId: string): boolean {
    const gate = this.pauseGates.get(sessionId);
    if (!gate) return false;
    gate.pause();
    return true;
  }

  /** 恢复某会话；返回 false = 该会话没有可恢复的运行流。 */
  resume(sessionId: string): boolean {
    const gate = this.pauseGates.get(sessionId);
    if (!gate) return false;
    gate.resume();
    return true;
  }

  /** 查询暂停态（供壳层 push 事件/幂等 UI 使用）。 */
  isPaused(sessionId: string): boolean {
    return this.pauseGates.get(sessionId)?.isPaused() ?? false;
  }

  /**
   * 子代理作用域运行（P1-5 第一步）：复用同一套 LLM/平台/规则/沙箱，但：
   *   · 工具面强制收窄到调用方给的 allowlist（只读工具）；
   *   · 历史隔离（不继承父会话，避免子代理被父上下文带偏）；
   *   · 独立 ChatService 实例，不污染父会话的 steer/abort 映射。
   * 只供壳层内部使用，不暴露 IPC。
   */
  async runScoped(
    input: ChatInput,
    allowlist: string[],
    signal?: AbortSignal,
    history: { role: "user" | "assistant"; content: string; ts?: number }[] = [],
  ): Promise<ChatStreamResult> {
    const scoped = new ChatService({
      ...this.opts,
      toolAllowlist: allowlist,
      getToolAllowlist: () => allowlist,
      getHistory: () => history,
    });
    return scoped.stream({ ...input, signal });
  }

  /** 主入口：流式对话。 */
  async stream(input: ChatInput, sink?: (item: ChunkItem) => void): Promise<ChatStreamResult> {
    const { platform, registry, sandbox } = this.opts; const agent = typeof this.opts.agent === "function" ? this.opts.agent() : this.opts.agent;
    // 惰性 LLM：设置面板保存供应商后可立即生效（无需重启）
    const sessionId = input.sessionId ?? `sess-${Date.now()}`;
    // 内核记账（可选）：一轮 = turn/start → (step|tool|delta)* → turn/end。
    // 记账失败绝不能影响本轮对话——日志是旁路事实，不是执行前提。
    let kernelSession: KernelSession | null = null;
    try {
      kernelSession = this.opts.kernel?.session(sessionId) ?? null;
      kernelSession?.startTurn(input.message, input.mode ?? "build");
    } catch {
      kernelSession = null;
    }
    // 同一会话不允许并发流：旧实现会直接覆盖 this.aborts/steerBuses，旧流无法停止、
    // 两轮内容交错写进同一条消息、各自 append 一次。这里 fail-fast，让调用方给出可读提示。
    if (this.aborts.has(sessionId)) {
      throw new Error("该会话已有回复正在生成，请先停止或等待本轮结束");
    }
    // 传入 sessionId：供应商请求头模板里的 {{sessionId}} 按当前会话渲染
    const llm = this.opts.getLlm?.(sessionId) ?? this.opts.llm;
    const chunks: ChunkBatch[] = [];
    const batcher = new StreamChunkBatcher((batch) => {
      chunks.push(batch);
      if (sink) for (const c of batch.chunks) sink(c);
    });
    // 输出管道（过滤 + 合批 + 内核镜像）见 outputPipeline.ts：正文与推理各一条流式过滤器，
    // 且两边都必须同时写进 EventLog —— 否则各端看不到这段内容。
    const pipeline = createOutputPipeline({
      filterOutput: this.opts.filterOutput,
      kernelSession: kernelSession as unknown as { delta(t: string): unknown; reasoning(t: string): unknown } | null,
      onChunk: (item) => batcher.push(item),
    });

    const emit = (type: ChatEventType, data: unknown): void => {
      // chunk/reasoning 的 LoopEvent.data 形如 { text }：取纯文本推出（否则 UI 会显示 JSON 片段）
      if (type === "chunk" || type === "reasoning") {
        const text = (data as { text?: unknown } | null)?.text;
        const raw = typeof text === "string" ? text : typeof data === "string" ? data : JSON.stringify(data);
        pipeline.push(type, raw);
        return;
      }
      // 非流式事件（工具/进度/警告）是这一小段输出结束的边界：先把两条流的尾巴按顺序推出。
      if (type !== "heartbeat") pipeline.flushBoundary();
      const content = typeof data === "string" ? data : JSON.stringify(data);
      batcher.push({ content, meta: { type } });
      // 内核镜像：EventLog 是唯一事实源，任何前端（桌面/headless/移动端）都从它续读。
      if (kernelSession) {
        try {
          const payload = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
          switch (type) {
            case "tool_start":
              kernelSession.toolCall(String(payload.toolCallId ?? ""), String(payload.toolName ?? ""), payload.args);
              break;
            case "tool":
              kernelSession.toolResult(
                String(payload.toolCallId ?? ""),
                String(payload.toolName ?? ""),
                (payload.result ?? { ok: false, error: "missing-result" }) as {
                  ok: boolean;
                  content?: string;
                  error?: string;
                },
                payload.args,
              );
              break;
            case "progress":
              kernelSession.progress(String(payload.note ?? ""), payload);
              break;
            case "steer": {
              const items = Array.isArray(payload.items) ? payload.items : [];
              for (const item of items) {
                const it = (item ?? {}) as Record<string, unknown>;
                kernelSession.steer(String(it.text ?? ""), {
                  ...(typeof it.id === "string" ? { steerId: it.id } : {}),
                  ...(typeof it.kind === "string" ? { kind: it.kind } : {}),
                  ...(typeof it.fromName === "string" ? { fromName: it.fromName } : {}),
                });
              }
              break;
            }
            case "error":
              kernelSession.error(String(payload.message ?? payload.note ?? "unknown error"));
              break;
            case "done":
              kernelSession.endTurn(
                (payload.status ?? "error") as Parameters<KernelSession["endTurn"]>[0],
                String(payload.reason ?? ""),
                typeof payload.finalText === "string" ? payload.finalText : "",
                (payload.usage ?? {
                  rounds: 0,
                  toolCalls: 0,
                  totalTokens: 0,
                  wallClockMs: 0,
                }) as Parameters<KernelSession["endTurn"]>[3],
              );
              break;
            default:
              break;
          }
        } catch {
          // 记账失败不改变本轮结果
        }
      }
    };

    if (!llm) {
      const reason = "LLM 未配置：请在「设置 · 供应商」填写配置，并设置环境变量 LOOPSOAR_API_KEY 后重启";
      emit("error", reason);
      batcher.flushNow();
      batcher.close();
      return {
        status: "error",
        reason,
        finalText: "",
        usage: { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
        chunks,
        claims: [],
      };
    }

    // 稳定/易变分段：stable 进 system，volatile 挂末段 user（保 KV 前缀缓存，ADR/前期准备铁律）
    const segments = buildSystemSegments({
      name: agent?.name ?? "Loopsoar",
      role: agent?.role ?? "本地 AI Agent",
      volatile: "",
    });
    // 规则文件（AGENTS.md）作为稳定段的补充：每次调用重新取，设置面板保存后即时生效
    const rulesText = this.opts.getSystemRules?.(sessionId) ?? "";
    const stableContent = rulesText.trim()
      ? `${segments.stable}\n\n${rulesText}`
      : segments.stable;
    // stable 段校验：同一会话、同一身份/规则输入下，stable 必须字节级不变。
    // 规则文件/Agent 身份变化时 key 改变，是合法的新基线，不误报；变化本身写入回调日志。
    const stableKey = `${agent?.name ?? "Loopsoar"}\u0000${agent?.role ?? "本地 AI Agent"}\u0000${rulesText}`;
    const previousStable = this.stableSegments.get(sessionId);
    let stableChanged = false;
    if (previousStable && previousStable.key === stableKey) {
      assertStableUnchanged(previousStable.stable, stableContent);
    } else {
      stableChanged = Boolean(previousStable);
    }
    this.stableSegments.set(sessionId, { key: stableKey, stable: stableContent });
    this.opts.onStableSegment?.({ sessionId, changed: stableChanged, length: stableContent.length });
    // 记忆召回 + 技能注入：都放 volatile 段（不进稳定前缀，避免破坏 KV 缓存）
    const memoryText = this.opts.getMemoryFor?.(input.message, sessionId) ?? "";
    const skillText = this.opts.getSkillPrompt?.(input.message) ?? "";
    // 代码级 turn.start 钩子：返回值作为额外 volatile 提示（失败不阻断本轮）。
    let turnHookText = "";
    if (this.opts.onTurnStart) {
      try {
        const hook = await this.opts.onTurnStart({ sessionId, userText: input.message });
        turnHookText = hook?.promptAppend?.trim() ? hook.promptAppend : "";
      } catch {
        // 扩展事件失败不影响聊天
      }
    }
    const extensionText = [this.opts.getExtensionPrompt?.(sessionId) ?? "", turnHookText].filter((text) => text.trim()).join("\n\n");

    // ---- 器魂：先判断这一轮的性质，再拼 volatile 与工具面。
    // 位置在 volatile 拼装之前，是因为「求索」需要往这一轮的指令里加一段话；
    // 工具面收窄在下面用同一个 decision，不重复判断。
    let soulDecision: SoulDecision | null = null;
    let soulBlocked: Set<string> | null = null;
    let soulQuestText = "";
    /** 这一轮求索实际涉及的词（收尾时回写缺口账本用）。 */
    let soulQuestTerms: string[] = [];
    let soulPraxisText = "";
    if (this.opts.soulEnabled?.() !== false) {
      try {
        soulDecision = decideSoul(input.message);
        soulBlocked = blockedBySoul(soulDecision);
        if (shouldQuest(soulDecision, false)) {
          const qs = planQueries(this.opts.getSoulGaps?.() ?? {}, 4);
          soulQuestText = questDirective(qs);
          // 记下这一轮要查什么（含账本为空时用本轮问题自举，否则闭环永远不启动）。
          soulQuestTerms = questEntryTerms(qs.map((query) => query.term), input.message);
        }
        // 代码实践：宿主注入了外生场景卡时，让**解释器**判，不由她的叙述判。
        // 这一段优先于求索：卡是外部观测，比"去查一查"更接近世界。
        let praxisSummary: Record<string, unknown> | null = null;
        try {
          const cfg = this.opts.getSoulPraxis?.();
          if (cfg && (cfg.cards?.length ?? 0) > 0 && (cfg.hypotheses?.length ?? 0) > 0) {
            const out = runPraxis({
              cards: cfg.cards ?? [],
              hypotheses: cfg.hypotheses ?? [],
              ledger: this.opts.getSoulPraxisLedger?.(),
            });
            soulPraxisText = praxisDirective(out);
            // 新账交回壳层：不交回的话 refuted 不会累积，
            // 同一条错规则下一轮还会被当成新规则，罚不到它。
            try {
              this.opts.setSoulPraxisLedger?.(out.ledger);
            } catch (err) {
              this.opts.loopDebug?.("soul-praxis-ledger-save", err instanceof Error ? err.message : String(err));
            }
            praxisSummary = {
              rules: out.results.map((r) => ({
                expr: r.expr,
                verdict: r.verdict,
                evidence: r.evidence.length,
                counterexamples: r.counterexamples.length,
                confidence: out.ledger[r.expr.replace(/\s+/g, "")]?.confidence ?? null,
              })),
              rejected: out.rejected.length,
            };
          }
        } catch (err) {
          // 卡坏了不能拖垮这一轮：退回"不介入"，但留痕迹（不静默）。
          soulPraxisText = "";
          praxisSummary = null;
          this.opts.loopDebug?.("soul-praxis-error", err instanceof Error ? err.message : String(err));
        }
        emit("progress", {
          // 气泡里只放一行短标签（「寒暄 · 不改动工具面」）；完整判断留在 soulExplain（日志/悬停）。
          note: shortExplainSoul(soulDecision),
          soulExplain: explainSoul(soulDecision),
          soul: {
            // 没改动工具面的判断（寒暄/自省）属于审计信息，聊天界面不必播报；
            // 事件日志已经完整记录（kernel progress），想看随时能查。
            // 自动判断不再改变工具面：除真正触发求索指令外，不在聊天气泡里播报机械标签。
            quiet: !shouldQuest(soulDecision, false),
            mode: soulDecision.mode,
            stages: soulDecision.stages,
            blocked: soulBlocked ? soulBlocked.size : 0,
            quest: shouldQuest(soulDecision, false),
            praxis: praxisSummary,
            acceptance: soulDecision.acceptance,
            acceptanceNote: soulDecision.acceptanceNote,
            confidence: soulDecision.confidence,
            basis: soulDecision.basis,
          },
        });
      } catch (err) {
        // 判断失败不能拖垮对话：退回「不干预」，但留下痕迹（不静默）。
        soulDecision = null;
        soulBlocked = null;
        soulQuestText = "";
        soulPraxisText = "";
        this.opts.loopDebug?.("soul-decide-error", err instanceof Error ? err.message : String(err));
      }
    }

    // 当前墙钟时间放 volatile 段（每轮刷新、不进 stable 前缀，不破坏 KV 缓存）
    const requestNow = Date.now();
    /**
     * 验收标准进 volatile。
     *
     * 为什么必须注入：以前 acceptance 只被发到 UI 当说明，**模型根本看不见**——
     * 于是"验收标准"只是念给用户听的一句话，起不到任何约束作用。
     * 放进 volatile（不是 stable）是因为它每轮随用户话变化，进 stable 会打断 KV 前缀缓存。
     */
    const soulAcceptanceText = soulDecision?.acceptance
      ? [
          "【验收标准】这一轮交付必须满足下面这几条（收束前我会据此核对；做不到就直说哪条没做到，不要含糊）：",
          soulDecision.acceptance,
        ].join("\n")
      : "";
    const volatileContent = [
      currentWallClockLine(requestNow),
      segments.volatile,
      memoryText,
      skillText,
      extensionText,
      soulAcceptanceText,
      soulPraxisText,
      soulQuestText,
    ]
      .filter((t) => t.trim())
      .join("\n\n");
    // 历史消息加模型可见时间戳（确定性前缀，同一历史每轮生成一致 → KV 前缀缓存不受影响）
    const rawHistory = (this.opts.getHistory?.(sessionId) ?? []).map((m) => ({
      role: m.role,
      content: withWallClockPrefix(m.content, m.ts),
    }));
    // 上下文自动压缩：超预算时把早期消息压成确定性摘要（不额外请求模型，避免"失忆截断"）
    // 上下文窗口只取一次：回合前压缩（历史）与 loop 内压缩（工具轮）必须用同一个口径。
    // 预算按 token 目标反推字符数：中文≈1 字/token，旧实现固定 4 字符/token 会高估预算，
    // 压缩迟迟不触发（中文会话尤其明显）。
    const configuredWindow = this.opts.getContextWindow?.();
    // 自定义供应商/模型经常不填 contextWindow。不能因此关闭 loop 内压缩（否则长工具轮永远不折叠），
    // 用与回合前预算一致的 128k 兜底；已知窗口仍以能力表为准。
    const contextWindow = configuredWindow && configuredWindow > 0 ? configuredWindow : 128_000;
    // 阈值来自设置（0.4~0.9）；回合前压缩比 loop 更早一点，给工具结果留余量。
    const compressRatio = Math.min(0.9, Math.max(0.4, this.opts.getContextCompressRatio?.() ?? 0.75));
    const targetRatio = Math.max(0.35, compressRatio - 0.2);
    // 回合前压缩：Pi 语义的双阈值（reserve 给输出、keepRecent 保近期）+ 只在消息边界切 + 思考不进纪要。
    // 为什么不再按「字符预算」：字符口径对中文会低估 ~3.5 倍，压缩迟迟不触发直到上游 400。
    // reserve/keepRecent 的实际换算在 turnAssembly 里（与 loop 内压缩同一套口径）。
    const userText = `${withWallClockPrefix(input.message, requestNow)}\n\n${volatileContent}`;
    const attachment = imageAttachmentParts(input.message, this.opts.readImageAttachment);
    // 图片附件失败不能静默：明确告诉用户「哪张图没发出去、为什么」，否则会以为模型看图答错。
    for (const skipped of attachment.skipped) {
      emit("progress", { note: `图片附件未发送（${skipped.reason}）：${skipped.path}` });
    }
    // 上一轮成功收尾的实测 input tokens 只作为本轮回合前压缩的触发下界；读出即消费。
    const previousMeasuredInput = this.measuredInputs.begin(sessionId);
    // 工具面只解析一次：预算与执行器/模型可见面共用同一份过滤后的列表。
    const resolvedAllowlist =
      this.opts.getToolAllowlist?.(input.mode, sessionId, userText) ?? this.opts.toolAllowlist;
    const toolSurface = resolveTurnToolSurface(registry, resolvedAllowlist, soulBlocked, this.opts.loopDebug);
    const toolsTokens = toolSurface.tokens;
    const overheadTokens = estimateKnownOverhead(stableContent, userText, attachment.parts);
    const compactionProgress = createCompactionProgressHandlers(emit, contextWindow);
    const turn = assembleTurn({ // 装配与压缩见 turnAssembly（纯拼接不该长在 stream 里）
      stableContent,
      history: rawHistory,
      userText,
      attachment: { parts: attachment.parts },
      contextWindow,
      compressRatio,
      targetRatio,
      toolsTokens,
      overheadTokens,
      ...(previousMeasuredInput && previousMeasuredInput > 0
        ? { measuredInputTokens: previousMeasuredInput }
        : {}),
      ...compactionProgress,
    });
    const messages = turn.messages;

    const controller = new AbortController();
    // signal 只接受真正的 AbortSignal（来自子代理超时）；IPC 传入的普通对象直接忽略，
    // 避免渲染层伪造 { signal: {} } 让 addEventListener 抛错。
    if (input.signal && typeof input.signal.addEventListener === "function") {
      if (input.signal.aborted) controller.abort();
      else input.signal.addEventListener("abort", () => controller.abort(), { once: true });
    }
    this.aborts.set(sessionId, controller);
    const steers = new SteerBus();
    this.steerBuses.set(sessionId, steers);
    const pauseGate = createPauseGate();
    this.pauseGates.set(sessionId, pauseGate);

    // 工具面只解析一次（上面已按同一 allowlist 估算预算），执行器与模型可见面共用。
    const executor = new InternalToolExecutor({
      registry,
      sandbox,
      toolAllowlist: resolvedAllowlist,
      onPermissionRequest: this.opts.onPermissionRequest,
      permissionPolicy: this.opts.permissionPolicy,
      permBus: this.permBus,
      platform,
      agentId: agent?.name ?? "loopsoar",
      sessionId,
      resolveWorkspaceRoot: this.opts.resolveWorkspaceRoot,
      sensitiveAlwaysConfirm: this.opts.sensitiveAlwaysConfirm,
      guardToolCall: this.opts.guardToolCall,
      beforeTool: this.opts.beforeTool,
      afterTool: this.opts.afterTool,
      autoConfirm: input.autonomous === true,
    });

    let outcome: LoopRunStatus = "error";
    let reason = "引擎未运行";
    let finalText = "";
    let usage = { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 };
    /** 本轮最后一个 measured usage 事件里的 input tokens（多轮工具调用只取最后一次）。 */
    let turnMeasuredInput = 0;
    let claims: ClaimFinding[] = [];
    /** 器魂核验快照（验收 / 来源）；缺席表示这一轮没什么可核。 */
    /** 器魂验收结果（null = 这一轮没有可核的标准，或不是代劳轮）。 */
    let soulVerify: ReturnType<typeof verifySoul> | null = null;

    try {
      // 白名单收窄模型可见面：undefined=全部工具，否则只广播名单内的工具（P0-1）
      // 器魂再叠一层：剔除「属于未开启阶段」的工具（与上面的白名单取交集，不是替换）。
      // 装配前预算与模型可见面复用同一份工具 schema；读取失败仍走 loop 的 normal error 路径，
      // 不静默变成「没有工具」。
      if (toolSurface.error) throw toolSurface.error;
      const toolList = toolSurface.tools;

      // 工具面变化写进对话本身（engine/request）：否则模型不知道自己刚失去哪些工具，只能盲重试。
      const surfaceNow = toolList.map((tool) => tool.name);
      const previousSurface = this.toolSurfaces.get(sessionId);
      const surfaceDiff = previousSurface ? diffToolSurface(previousSurface, surfaceNow) : { added: [], removed: [], changed: false };
      const surfaceNote = toolSurfaceNote(surfaceDiff);
      this.toolSurfaces.set(sessionId, surfaceNow);
      if (surfaceDiff.changed) {
        // 说清是哪几个工具（不只数量）：用户才知道是联网工具被收回还是浏览器关闭
        const brief = (n: string[]): string => (n.length <= 6 ? n.join("、") : `${n.slice(0, 6).join("、")} 等 ${n.length} 个`);
        const parts: string[] = [];
        if (surfaceDiff.removed.length > 0) parts.push(`已收回 ${brief(surfaceDiff.removed)}`);
        if (surfaceDiff.added.length > 0) parts.push(`新增 ${brief(surfaceDiff.added)}`);
        emit("progress", {
          note: `工具面变化：${parts.join("；")}（已告知模型，本轮起不再声明收回的工具）`,
          toolSurface: { added: surfaceDiff.added, removed: surfaceDiff.removed },
        });
      }

      // 执行器二次拦截：模型可能凭空造一个没广播的工具名，光过滤清单拦不住。
      // 与 applyDeclarativeLoop 的 gatedExecutor 同构，但只做「这一路没开」这一件事，
      // 不做任何权限判断（权限仍在 InternalToolExecutor 内部那条 fail-closed 链上）。
      const soulGatedExecutor = soulBlocked
        ? {
            invoke: async (toolCall: { id: string; name: string; args: unknown }) => {
              if (soulBlocked!.has(toolCall.name)) {
                return {
                  ok: false,
                  content: `[器魂] 本轮没开「${toolCall.name}」所属的那一路，本次调用被拒绝`,
                  error: "soul-stage-denied",
                };
              }
              return executor.invoke(toolCall);
            },
          }
        : executor;

      const agentLimits = this.opts.getAgentLimits?.() ?? {};

      // 每轮声称核验：可疑声称（「已保存/已生成…」但文件不存在）且整段没用过工具 → ok=false，
      // tool_loop 会注入强制工具轮逼模型实际核实。为什么用 usedAnyTool 门控：已经用过工具说明
      // 模型有动手能力，避免对「工具执行后自然语言总结」的误伤（存在性仍由最终核验兜底）。
      // 三层核验（交付验收 / 来源核验 / 声称核验）的顺序与边界见 soulReview.ts。
      const soulReview = createSoulReview({
        decision: soulDecision,
        hasPlatform: Boolean(platform),
        onError: (note) => emit("progress", { note }),
      });
      const platformRef = platform;
      const verifyRound =
        soulReview && (soulReview.needed || platformRef)
          ? async (info: { round: number; finalText: string; usedAnyTool: boolean }): Promise<{ ok: boolean; note?: string }> => {
              const soulVerdict = soulReview.check(info);
              if (soulVerdict) return soulVerdict;
              if (!platformRef) return { ok: true };
              try {
                const findings = await auditClaims(info.finalText, (p) => platformRef.fs.exists(p));
                const suspicious = findings.filter((f) => f.verified && !f.exists && f.reason !== "跳过 URL/域名残片");
                if (suspicious.length === 0 || info.usedAnyTool) return { ok: true };
                const paths = suspicious.slice(0, 3).map((f) => f.path).join("、");
                return { ok: false, note: `第 ${info.round} 轮声称的文件不存在：${paths}` };
              } catch (err) {
                emit("progress", {
                  note: `声称核验异常（本轮已跳过）：${err instanceof Error ? err.message : String(err)}`,
                });
                return { ok: true };
              }
            }
          : undefined;

      const loopInput = {
        // 器魂建议：拿到此刻的真实积压才说，拿不到就什么都不说（默认空）。
        ...(this.opts.getSoulSignals && this.opts.soulEnabled?.() !== false // 总开关同样管建议：关了还提醒等于开关是假的
          ? {
              // 循环实测的上下文比例优先于壳层估计：它才是真实用量。
              advice: ({ contextRatio }: { contextRatio?: number }) =>
                decideSoulAdvice({
                  ...this.opts.getSoulSignals!(),
                  ...(contextRatio !== undefined ? { contextRatio } : {}),
                }),
            }
          : {}),
        llm,
        tools: () => toolList,
        executeTool: soulGatedExecutor,
        limits: {
          maxRounds: agentLimits.maxRounds,
          maxToolCalls: agentLimits.maxToolCalls,
        },
        repeatToolWarnAt: agentLimits.repeatToolWarnAt,
        repeatToolStopAt: agentLimits.repeatToolStopAt,
        budget: { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
        sink: (event: LoopEvent) => {
          turnMeasuredInput = observeMeasuredInput(event, turnMeasuredInput);
          // 工具循环收尾时会 emit("done")，但 ChatService 在 finally 里还会发一次权威 done
          //（带输出过滤后的 finalText / claims）。这里也映射会让渲染层收到两次 done：
          // 第二次 done 到达时上一条已结算，收尾批次里迟到的 chunk 会被当成**新消息** →
          // 界面上多出一条幽灵回复，且它的空时间线会把真实时间线覆盖掉。done 只认 finally 那次。
          if (event.type === "done") return;
          // LoopEvent → ChatEventType（type 同名，data 原样传递）
          emit(event.type as ChatEventType, event.data);
      if (event.type === "tool_start") {
        const data = event.data as { toolName?: string } | undefined;
        if (data?.toolName) this.opts.onToolCall?.(data.toolName, sessionId);
      }
      if (event.type === "tool") {
        const data = event.data as {
          toolName?: string;
          args?: Record<string, unknown>;
          result?: { ok?: boolean; error?: string };
        } | undefined;
        if (data?.toolName && data.result) {
          this.opts.onToolResult?.({
            toolName: data.toolName,
            sessionId,
            ok: data.result.ok === true,
            ...(data.result.error ? { error: data.result.error } : {}),
            ...(data.args ? { args: data.args } : {}),
          });
        }
      }
        },
        // 工具面提示插在用户消息之前（先读环境再读指令），位置固定 → 不改动历史前缀。
        messages: surfaceNote ? [...messages.slice(0, -1), { role: "user" as const, content: surfaceNote }, messages[messages.length - 1]!] : messages,
        // 视觉能力明确为 false 时才丢弃工具图片；未知能力仍尝试发送（很多自定义供应商不填能力表）。
        ...(this.opts.getModelVision?.() === false ? { toolImages: false } : {}),
        // loop 内上下文压缩：工具轮会在一轮对话里堆大量工具结果，必须每轮请求前检测。
        // 即使模型能力表没填窗口也传兜底窗口，保证压缩真的在 loop 里运行。
        context: { windowTokens: contextWindow, triggerRatio: compressRatio, targetRatio },
        reasoningEffort: input.reasoningEffort,
        maxTokens: this.opts.getMaxOutputTokens?.(),
        steers,
        signal: controller.signal,
        pauseGate,
        // 只读工具同批并行（一批 3 个 file_read 不再排队等 IO）；写/终端/网络/浏览器仍是屏障。
        toolConcurrency: (call) => isConcurrencySafeTool(registry, call.name),
        ...(this.opts.spillToolResult
          ? {
              spillToolResult: (input: { toolCallId: string; toolName: string; text: string }) =>
                this.opts.spillToolResult!({ ...input, sessionId }),
            }
          : {}),
        maxParallelTools: 4,
        verifyRound,
        debug: this.opts.loopDebug,
      } satisfies ToolLoopOpts;
      // Agent-Loop 注入（ADR-0010）：有 runner 走 LoopRegistry（可插拔 + 安全回退），否则内置循环
      const loopOutcome = this.opts.runLoop
        ? await this.opts.runLoop({ ...loopInput, sessionId })
        : await runToolLoop(loopInput);
      this.opts.loopDebug?.("outcome", {
        status: loopOutcome.status,
        reason: loopOutcome.reason,
        finalTextLen: loopOutcome.finalText.length,
        rounds: loopOutcome.usage?.rounds,
        toolCalls: loopOutcome.usage?.toolCalls,
        totalTokens: loopOutcome.usage?.totalTokens,
        wallClockMs: loopOutcome.usage?.wallClockMs,
      });

      outcome = loopOutcome.status;
      // aborted 的底层原因文案（"外部中止信号触发…"）对用户无意义：主动停止是用户动作，
      // 统一改成「已停止」，让 done 事件 / 中断横幅给出人读原因。
      reason = loopOutcome.status === "aborted" ? "用户已停止本轮生成" : loopOutcome.reason;
      finalText = loopOutcome.finalText;
      // 输出过滤（身份边界）：finalText 整体再过滤一次（流式过滤可能因分批而漏边，这里是最终防线）
      if (this.opts.filterOutput !== false && finalText) finalText = applyOutputFilter(finalText);
      // 空正文兜底：任何非正常收束都必须给出可读原因（配合 UI 的中断横幅，避免"莫名空白"）
      if (!finalText.trim()) {
        finalText =
          outcome === "done"
            ? "（模型没有返回文本内容：上游可能异常，已自动重试一次仍为空。请再次发送或切换模型/供应商。）"
            : outcome === "aborted"
              ? "（已停止）"
              : `（任务未完成：${reason}）`;
      }
      usage = loopOutcome.usage;

      // 声称核验：只报告「声称存在但实际不存在」的可疑项。
      // 用户已停止时跳过：核验要为每个声称做文件存在性 IO，会拖慢进入 done 收尾（UI 要等 done 才收敛）。
      if (platform && finalText && outcome !== "aborted") {
        try {
          const findings = await auditClaims(finalText, (p) => platform.fs.exists(p));
          claims = findings.filter((f) => f.verified && !f.exists && f.reason !== "跳过 URL/域名残片");
        } catch (err) {
          emit("progress", { note: `声称核验异常（已跳过）：${err instanceof Error ? err.message : String(err)}` });
        }
      }
      // 器魂验收的最终快照：即使强制修正轮已用完，也要把「哪几条没过、依据是什么」交给 UI，
      // 否则用户只看到一句"做完了"，不知道其实没达标。
      // 最终快照：强制修正轮用完后仍不合规时也要让用户看见（不能只显示"做完了"）。
      if (soulReview && finalText && outcome !== "aborted") soulVerify = soulReview.snapshot(finalText);
    } catch (err) {
      // 中止引发的中断（例如收尾阶段被 abort 打断的 IO）也按 aborted 收束，不当成编排异常
      if (controller.signal.aborted) {
        outcome = "aborted";
        reason = "用户已停止本轮生成";
        if (!finalText.trim()) finalText = "（已停止）";
      } else {
        reason = `编排异常：${err instanceof Error ? err.message : String(err)}`;
        emit("error", reason);
      }
    } finally {
      // 只清理「本次流」的控制器：同一会话可能已经开始了新流（停止后的排队续发），
      // 老流收尾不能把新流的控制器删掉 —— 否则新流再点停止会返回 false、永远停不下来。
      if (this.aborts.get(sessionId) === controller) this.aborts.delete(sessionId);
      if (this.pauseGates.get(sessionId) === pauseGate) this.pauseGates.delete(sessionId);
      // 成功轮把「最后一次请求」的真实 input 留给下一轮；aborted 等不完整测量不记。
      this.measuredInputs.finish(sessionId, outcome, turnMeasuredInput);
      /**
       * 转向总线也要随本轮一起清理。
       *
       * 不清的后果：这一轮结束后 bus 仍然留在 Map 里，于是 steer() 认为"有运行中的回合"
       * 而接受插话（返回 accepted:true），可指令永远不会被注入——用户看到的是
       * "投递成功但它没听见"。清理后 steer 会正确回 no-running，前端把文本放回输入框。
       */
      if (this.steerBuses.get(sessionId) === steers) this.steerBuses.delete(sessionId);
      /**
       * 收尾：把流式过滤器里剩下的尾巴补发。
       *
       * 这是**主路径**，不是兜底：createStreamFilter 按整行输出，
       * 而思考几乎从不带换行、正文最后一句也常常没有——两者都会留在这里。
       * 因此这里必须同时做三件事：
       *   1. 推给 HTTP sink（否则最后一段丢字）；
       *   2. **镜像进内核日志**（否则事件日志里一条 assistant/reasoning 都没有，
       *      桌面端和移动端都看不到思考过程——这就是"没有思考内容"的根因）；
       *   3. 按「最后一段流是哪一种」决定顺序（正文尾巴不能被插到推理前面）。
       */
      // 收尾 flush 走同一条管道：思考几乎从不带换行、正文最后一句也常常没有，
      // 它们都躺在过滤器的缓冲里——这是主路径，不是兜底。
      pipeline.flushAll();
      // 先把已缓冲的增量全部推出，再推 done：否则 UI 会先收到 done、随后才收到迟到 chunk
      //（那条 chunk 会在 activeId 已清空后新建一条幽灵消息）。
      batcher.flushNow();
      emit("done", { status: outcome, reason, finalText, usage, claims, ...(soulVerify ? { verify: soulVerify } : {}) });
      batcher.close();
      // 求索闭环：查到的关掉、没查到的攒着（否则每轮都在问同一件事）。
      reportQuestOutcome({
        terms: soulQuestTerms,
        ok: soulVerify?.ok,
        outcome,
        ...(this.opts.onSoulQuestOutcome ? { onOutcome: this.opts.onSoulQuestOutcome } : {}),
        onError: (message) => this.opts.loopDebug?.("soul-quest-outcome", message),
      });
    }

    const result: ChatStreamResult = { status: outcome, reason, finalText, usage, chunks, claims };
    try {
      this.opts.onTurnEnd?.({ sessionId, userText: input.message, result });
    } catch {
      // 扩展事件失败不影响本轮聊天
    }
    // 旁路回调：自动技能候选等失败不能影响本轮聊天结果
    try {
      this.opts.onTurnComplete?.({ sessionId, userText: input.message, result });
    } catch {
      // 忽略：候选生成属于尽力而为
    }
    return result;
  }

  /**
   * 投递一条运行中引导：进入该会话的 SteerBus，模型在下一个轮次边界注入。
   * 返回结构化结果供 UI 区分「已投递」/「排队等下一轮」（no-running/full 保留待发卡）。
   */
  steer(sessionId: string | undefined, text: string, steerId?: string): SteerDeliveryResult {
    const trimmed = text.trim();
    const id = steerId?.trim() || `steer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    if (!trimmed) return { accepted: false, steerId: id, reason: "empty" };
    // 未指定会话时：若只有一个运行中的会话，默认投给它（UI 通常只有一个活动流）
    const fallbackId = this.steerBuses.size === 1 ? [...this.steerBuses.keys()][0] : undefined;
    const target = sessionId && this.steerBuses.has(sessionId) ? sessionId : (fallbackId ?? "");
    const bus = target ? this.steerBuses.get(target) : undefined;
    if (!bus) return { accepted: false, steerId: id, reason: "no-running" };
    const result = bus.push({ id, text: trimmed, kind: "user", createdAt: Date.now() });
    if (result === "full") return { accepted: false, steerId: id, reason: "full" };
    /**
     * 这里**不写内核事件**。
     *
     * 记账发生在真正注入的那一刻（tool_loop 在轮次边界 drain 后 emit "steer"，
     * 由 stream 监听器转成 kernelSession.steer）。两边都写就会在时间线里出现两张
     * 一模一样的「引导」卡——用户在真机上看到的正是这个。
     * 待发阶段的可见性由前端自己的待发状态负责，不该冒充"已经注入"。
     */
    return { accepted: true, steerId: id };
  }

  /** 撤销一条尚未注入的引导（待发卡的「修改 / 撤销删除」）；返回是否确实撤销。 */
  steerCancel(sessionId: string | undefined, steerId: string): boolean {
    const fallbackId = this.steerBuses.size === 1 ? [...this.steerBuses.keys()][0] : undefined;
    const target = sessionId && this.steerBuses.has(sessionId) ? sessionId : (fallbackId ?? "");
    const bus = target ? this.steerBuses.get(target) : undefined;
    if (!bus || !steerId.trim()) return false;
    return bus.take(steerId) !== undefined;
  }

  /** 当前挂起确认数（界面状态条/测试用）。 */
  pendingPermissionCount(): number {
    return this.permBus.size;
  }

  /**
   * 挂起确认的完整快照（重连/新端接入用）。
   *
   * 为什么必须有：窗口刷新、独立小窗打开、移动端连上时，用户的确认弹窗已经"消失"，
   * 而工具调用仍在等——没有这个接口，用户只能等超时（等一个自己从没看见的弹窗）。
   */
  pendingPermissions(): PendingApproval[] {
    return this.permBus.pending();
  }
}
