/**
 * 工具循环核心（§4.1 tool_loop）
 * 框架核心：轮次循环 + 四闸预算检查 + 心跳 + 静默超时 + 转向注入 + 无进度检测 + 中断支持。
 * 权限判定和工具执行交给外部 ToolExecutor（loop 只负责编排）；
 * 使用 BudgetUsage 追踪四维度消耗，使用 EventSink 发送循环事件，
 * 使用 SteerBus 在轮次边界注入转向提示。
 * 为什么：纯编排层让安全控制（预算、超时、进度检测）与具体工具实现解耦，便于独立测试和替换实现。
 */

import { BudgetUsage, budgetReason, clampLimits } from "./budget.js";
import { ADVICE_MAX_ITEMS, dedupeAdvice, renderAdvice, type AdviceItem } from "./soul/advice.js";
import { compressForLoop, estimateMessagesTokens, estimateTokens, estimateToolsTokens } from "./contextCompress.js";
import { LoopEvent, EventSink } from "./events.js";
import { BUDGET_HARD, LOOP_HEALTH, HEARTBEAT_MS } from "loopsoar-contracts/security-policy";
import { LlmClient, LlmRequest, type LlmMessage } from "./llm/index.js";
import { SteerBus } from "./steerBus.js";
import { NoProgressTracker, RepeatGuard, ToolCallIdRegistry } from "./engine/policy.js";
import {
  RESEARCH_TOOLS,
  ResearchSaturation,
  saturationDirective,
  type ResearchVerdict,
} from "./engine/researchSaturation.js";
import { runToolBatch } from "./engine/toolBatch.js";
import { DEFAULT_TOOL_OUTPUT_MAX_CHARS, clipToolOutput, planRoundToolResultBudget } from "./engine/toolOutput.js";
import { SafeReadCache } from "./engine/readCache.js";
import type { ToolResult } from "./tools/registry.js";
export type { ToolResult } from "./tools/registry.js";

// 工具调用描述：由 LLM 输出的 tool_call chunk 解析而来。
export interface ToolCall {
  id: string;
  name: string;
  args: unknown;
}

// 工具执行器接口：外部实现负责权限判定（如 sandbox.checkPermission）和实际工具调用，
// loop 层只调用 invoke，不直接接触 node 内建模块或具体实现。
export interface ToolExecutor {
  invoke(toolCall: ToolCall): Promise<ToolResult>;
}

/**
 * 运行控制门（暂停/恢复）：
 *   · pause() 只置状态，不打断正在执行的工具；
 *   · wait(signal) 在暂停期间挂起，恢复后 resolve；中止信号会 reject，避免「停止」被暂停卡住；
 *   · 门本身不持有定时器/进程，可安全跨层传递。
 */
export interface PauseGate {
  isPaused(): boolean;
  pause(): void;
  resume(): void;
  wait(signal?: AbortSignal): Promise<void>;
}

export function createPauseGate(): PauseGate {
  let paused = false;
  let waiters: Array<() => void> = [];
  return {
    isPaused: () => paused,
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
      const pending = waiters;
      waiters = [];
      for (const resolve of pending) resolve();
    },
    wait: (signal?: AbortSignal) => {
      if (!paused) return Promise.resolve();
      if (signal?.aborted) return Promise.reject(new Error("loop-aborted"));
      return new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          waiters = waiters.filter((item) => item !== done);
          signal?.removeEventListener("abort", onAbort);
          reject(new Error("loop-aborted"));
        };
        const done = (): void => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        };
        waiters.push(done);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
  };
}

// 工具循环选项
export interface ToolLoopOpts {
  llm: LlmClient;                                 // LLM 流式客户端
  tools: () => readonly { name: string; description: string; parameters: unknown }[]; // 可用工具清单
  executeTool: ToolExecutor;                        // 工具执行器（依赖注入）
  limits: { maxRounds?: number; maxToolCalls?: number; maxTotalTokens?: number; maxWallClockMs?: number };
  budget: BudgetUsage;                               // 初始预算使用量
  sink: EventSink;                                   // 事件沉降
  heartbeatMs?: number;                              // 心跳间隔（默认用 LOOP_HEALTH.HEARTBEAT_MS）
  /** 相同工具+参数的提醒阈值（默认 5；达到后向模型回灌防循环提示）。 */
  repeatToolWarnAt?: number;
  /** 相同工具+参数的停止阈值（默认 30；太大会浪费额度，太小会打断正常重试）。 */
  repeatToolStopAt?: number;
  steers: SteerBus;                                  // 转向总线
  signal?: AbortSignal;                              // 外部中止信号
  /** 暂停门：工具/轮次边界等待用户恢复；缺省不暂停。 */
  pauseGate?: PauseGate;
  /** loop 阶段关闭后被禁用的工具（模型不可见 + 执行器二次拦截）。 */
  blockedTools?: readonly string[];
  /**
   * 工具并发判定：true 表示该调用可与其他并发安全调用同批并行（缺省 false = 全串行，行为不变）。
   * 判定应由调用方按**工具声明的权限类别**给出（只读才安全），不要按工具名猜。
   */
  toolConcurrency?: (call: ToolCall) => boolean;
  /**
   * 是否复用同一 run 内并发安全（纯读）工具的成功结果（默认 true）。
   * 任何非并发安全工具执行前会清空缓存（写后读不得复用旧结果）；设为 false 可完全关闭。
   */
  reuseSafeReads?: boolean;
  /** 单批并发上限（默认 4；1 = 串行）。 */
  maxParallelTools?: number;
  /**
   * 工具结果过长时的落盘回调（宿主注入）：返回可读路径（写进截断标注），失败/未注入则不落盘。
   * 内核不做 IO，但**必须**让「完整内容在哪」可追溯，否则截断就是静默丢数据。
   */
  spillToolResult?: (input: { toolCallId: string; toolName: string; text: string }) => string | undefined;
  noProgressRounds?: number;                         // 无进度检测阈值（默认 5 轮）
  /**
   * 检索饱和判定参数：换句话问同一件事 / 返回同一批来源都算"没进展"。
   * nearDuplicateRatio 默认 0.8，stopAfter 默认 2（连续两次无增量就停检索）。
   */
  researchSaturation?: { nearDuplicateRatio?: number; stopAfter?: number };
  /** 调用方已组装好的消息（系统提示/记忆/技能/历史）；不传则用默认执行提示。 */
  messages?: LlmMessage[];
  /**
   * 上下文预算（loop 内压缩）：提供 windowTokens 后，每轮 LLM 请求前按 token 估算检测，
   * 超阈值就把早期消息压成滚动纪要（contextCompress.compressForLoop）。
   * 为什么必须在 loop 里：一轮对话内部会追加大量工具结果，只在回合开始前压缩挡不住
   * —— 工具轮跑到一半就把上下文撑爆，上游 400 或静默截断。
   */
  context?: {
    /** 模型上下文窗口（tokens）。 */
    windowTokens: number;
    /** 触发压缩的占比（占窗口，默认 0.75）。 */
    triggerRatio?: number;
    /** 压缩目标占比（默认 0.55）。 */
    targetRatio?: number;
    /** 原样保留的最近消息条数（默认 12）。 */
    keepRecent?: number;
    /** 保留下限（默认 4）。 */
    minKeepRecent?: number;
    /** 纪要每行的字符数（默认 200）。 */
    summaryItemChars?: number;
  };
  /**
   * 工具结果里的图片是否回灌给模型（默认 true）。
   * 模型明确不支持视觉时由调用方传 false：否则图片被上游静默丢弃，模型「看不见图」却无从得知。
   */
  toolImages?: boolean;
  /** 推理等级（透传厂商；不支持则忽略）。 */
  reasoningEffort?: string;
  /** 模型能力推导的最大输出（tokens）；undefined = 不传，交给上游默认。 */
  maxTokens?: number;
  /**
   * 每轮声称核验（可选）：某轮无工具调用且模型准备收束（sawDone）时调用。
   * 为什么：只在最终收束时核验，「已保存」的假完成已经先呈现给用户了；每轮核验能在收束前
   * 逼模型用工具实际核实（ok=false 注入强制工具轮）。
   */
  /**
   * 器魂的「建议」环节：本轮第一次请求前取一批**可忽略**的提醒。
   *
   * 为什么由循环来问、而不是 ChatService 一次性拼进提示词：
   * 建议依赖"现在"的状态（规则候选积压、上下文占用），而这些状态在轮次之间会变；
   * 放在循环里问，才能保证"拿到的就是此刻真实的积压"。
   *
   * 约定：返回空数组 = 什么都不说（默认行为）。抛错也当空——提醒不该拖垮任务。
   */
  advice?: (info: { round: number; contextRatio?: number }) => Promise<readonly AdviceItem[]> | readonly AdviceItem[];
  verifyRound?: (info: {
    /** 本轮序号（从 1 开始）。 */
    round: number;
    /** 截至本轮累计的模型正文（核验窗口）。 */
    finalText: string;
    /** 整段运行至此是否调用过工具（用于区分「纯口嗨」与「已做过操作」）。 */
    usedAnyTool: boolean;
  }) => Promise<{ ok: boolean; note?: string }>;
  /** 声称核验失败后最多注入几次强制工具轮（默认 2；0=不强制，只记录 progress）。 */
  maxVerifyForcedRounds?: number;
  /**
   * 上游因输出长度上限截断（finishReason="length"）时最多自动续写几次（默认 8；0=不续写）。
   * 为什么需要：很多 OpenAI 兼容上游默认 max_tokens 很小，长回复会被截断在半句；
   * 自动续写把同一助手消息续完整，用户不必手动「继续」。
   */
  maxLengthContinuations?: number;
  /** 空正文自动重问上限（默认 1；0 = 关闭）。 */
  maxEmptyResponseRetries?: number;
  /**
   * 长等待工具名单（默认 ["ask_user", "screen_operate"]）。
   * 为什么单独豁免：选择题授权可能等待真人几分钟，按普通工具静默超时（90s）会被误杀。
   */
  longRunningTools?: readonly string[];
  /** 长等待工具的超时（默认 600000 = 10 分钟，与 ask_user 默认等待时长一致）。 */
  longRunningTimeoutMs?: number;
  /** 普通工具静默超时覆盖（默认 LOOP_HEALTH.silentTimeoutMs；自定义 loop 可收紧，测试可缩短）。 */
  silentTimeoutMs?: number;
  /**
   * 调试日志回调（替代直接读 process.env.LOOPSOAR_LOOP_DEBUG）：
   * 由装配层（Node/壳层）决定是否开启；core 不再感知环境变量。
   */
  debug?: (event: string, detail?: unknown) => void;
}

// 工具循环产出：包含最终状态、归因文案、累积文本、最终预算使用量。
export interface ToolLoopOutcome {
  status: "done" | "budget" | "aborted" | "silent" | "no-progress" | "error";
  reason: string;
  finalText: string;
  usage: BudgetUsage;
}

/**
 * 运行工具循环。每轮流程：
 * 1. 检查外部中止信号
 * 2. 更新墙钟时间并执行预算四闸检查（命中即收束并附「已收集信息」文案）
 * 3. 在轮次边界注入转向提示（SteerBus.drain）
 * 4. 构造 LLM 请求（包含系统提示、工具清单、转向提示）
 * 5. 流式调用 LLM，处理 text/reasoning/tool_call/usage/done/error
 * 6. 工具调用期间：定时发送心跳事件；若执行超过静默超时则中止并返回 silent
 * 7. 每轮结束检查无进度死循环（连续无实质进度轮数达到阈值即中止）
 */
export async function runToolLoop(opts: ToolLoopOpts): Promise<ToolLoopOutcome> {
  const {
    llm,
    tools,
    executeTool,
    limits,
    budget: initialBudget,
    sink,
    heartbeatMs = HEARTBEAT_MS,
    steers,
    signal,
    noProgressRounds: configuredNoProgressRounds,
  } = opts;

  const clamped = clampLimits(limits);
  const repeatWarnAt = Math.max(2, Math.floor(opts.repeatToolWarnAt ?? 5));
  const repeatStopAt = Math.max(repeatWarnAt + 1, Math.floor(opts.repeatToolStopAt ?? 30));
  const maxRounds = clamped.maxRounds;
  const maxToolCalls = clamped.maxToolCalls;
  const maxWallClockMs = clamped.maxWallClockMs;

  const usage: BudgetUsage = { ...initialBudget };
  const startTime = Date.now();
  const npr = configuredNoProgressRounds ?? LOOP_HEALTH.noProgressRounds;
  const noProgress = new NoProgressTracker(npr);
  /**
   * 检索饱和跟踪器：判"这次检索有没有带来新信息"。
   * 与 no-progress 的分工——那边看"有没有成功调用工具"，这边看"信息有没有增量"。
   * 没有它，模型换个说法连搜八轮也一路被算作"有进度"。
   */
  const research = new ResearchSaturation(opts.researchSaturation ?? {});
  /** 是否已经因为检索饱和下过"停止检索"的指令（一次就够，重复说等于刷屏）。 */
  let researchBlocked = false;
  /** 最近一次检索的判定：决定停止指令里怎么解释"为什么停"。 */
  let lastResearchVerdict: Exclude<ResearchVerdict, "not-research" | "fresh"> = "repeat-query";
  /** 已注入的强制工具轮次数（verifyRound 未通过时累计，受 maxVerifyForcedRounds 封顶）。 */
  let forcedVerifyRounds = 0;
  const maxVerifyForcedRounds = Math.max(0, Math.floor(opts.maxVerifyForcedRounds ?? 2));
  /** 已自动续写次数（上游 finish_reason=length 截断时累计，受 maxLengthContinuations 封顶）。 */
  let lengthContinuations = 0;
  const maxLengthContinuations = Math.max(0, Math.floor(opts.maxLengthContinuations ?? 8));
  /**
   * 空正文自动重问次数：上游偶尔只回思考/空包（免费模型、过载时常见），
   * 直接收束会让用户只看到「（模型没有返回文本内容）」。整轮最多重问 1 次。
   */
  let emptyResponseRetries = 0;
  const maxEmptyResponseRetries = Math.max(0, Math.floor(opts.maxEmptyResponseRetries ?? 1));
  /** 长等待工具集合：默认 ask_user / screen_operate（真人回答耗时不可控）。 */
  const longRunningTools = new Set(opts.longRunningTools ?? ["ask_user", "screen_operate"]);
  const longRunningTimeoutMs = opts.longRunningTimeoutMs ?? 600_000;
  // 普通工具的「静默超时」默认不再硬杀：大型任务里工具可能长时间无输出（页面/脚本/网络等待），
  // 用户要求交给 Agent/工具自身决定。显式传 silentTimeoutMs 的调用方（测试/自定义 loop）仍生效。
  // 90s 只作为慢工具提示（心跳带 slow 标记），不中止本轮。
  const normalSilentTimeoutMs = opts.silentTimeoutMs ?? 0;
  const silentWarnMs = LOOP_HEALTH.silentWarnMs;

  let finalText = "";
  let seq = 0;
  /** 上下文仍超预算的告警只发一次：每轮重复提示会刷屏，掩盖真正的新信息。 */
  let contextOverBudgetWarned = false;
  /** 「模型不支持视觉、图片未发送」的提示同样只发一次。 */
  let toolImagesSkippedWarned = false;
  /** 多轮工具对话上下文（首轮由 opts.messages 初始化，之后累积 assistant/tool 消息） */
  let conversation: LlmMessage[] | null = null;
  /** 防循环：相同工具+参数的计数（策略见 engine/policy.ts，语义与内联实现逐字一致） */
  const repeatGuard = new RepeatGuard({ warnAt: repeatWarnAt, stopAt: repeatStopAt });
  /** 工具调用 ID 规范化：空/重复 id 按 run 内唯一生成，保证 assistant/tool 配对与 UI 卡片不串。 */
  const toolCallIds = new ToolCallIdRegistry();
  /** 安全只读工具结果缓存：纯读重复调用不重跑；任何非纯读调用前清空。 */
  const readCache = new SafeReadCache();
  const reuseSafeReads = opts.reuseSafeReads !== false;
  /** 上下文压力收紧工具结果预算的提示只发一次。 */
  let toolBudgetPressureWarned = false;
  /** 本轮已登记、尚未执行的工具调用（收齐后按并发安全分组执行）。 */
  const pendingCalls: ToolCall[] = [];
  /** 本轮每个待执行调用的防循环判定（preflight 按源序计算，回灌时套用）。 */
  const repeatNotes = new Map<string, { count: number; warn: boolean; stop: boolean }>();
  /**
   * 某个工具触发静默超时（批执行里无法直接 return，收敛后统一收束）；info=null 表示未超时。
   * 为什么用 holder 对象而不是 let 变量：赋值发生在 execute 回调里，
   * TS 的控制流分析看不到闭包内赋值，会把使用点窄化成 never。
   */
  const silentState: { info: { tool: string; ms: number } | null } = { info: null };
  /** 回灌给模型的单条工具结果上限（首尾保留；完整内容仍在 UI 工具卡 / 宿主落盘文件中） */
  const MAX_TOOL_RESULT_IN_CONTEXT = DEFAULT_TOOL_OUTPUT_MAX_CHARS;
  /** 工具图片回灌上限：只带 1 张、解码后约 1.5MB，防止截图轮次把上下文打爆。 */
  const MAX_TOOL_IMAGES_PER_ROUND = 1;
  const MAX_TOOL_IMAGE_BYTES = 3_000_000;

  const emit = (type: LoopEvent["type"], data: unknown): void => {
    sink({ seq: seq++, type, data, ts: Date.now() });
  };

  // 外部中止信号监听：一旦触发，立即停止当前轮次并返回 aborted。
  const abortController = new AbortController();
  /**
   * 可等待的中止信号：LLM 读取（上游迟迟没有 chunk 时）与工具执行（工具还在跑时）都与它竞速。
   * 为什么需要：只轮询 `abortController.signal.aborted` 的话，检查点只有「下一个 chunk 到达」和
   * 「下一轮开始 / 工具返回」，上游卡住或长任务工具在跑时点「停止」根本不生效 ——
   * 用户看到的是「点了没反应 + 界面一直显示思考中」。
   */
  let abortWaiter: { reject: (reason: unknown) => void } | null = null;
  const abortPromise = new Promise<never>((_, reject) => {
    abortWaiter = { reject };
  });
  // 没参与竞速时它也会在停止时 reject：挂一个空 catch，避免 unhandled rejection
  void abortPromise.catch(() => {});
  const waitAbort = (): Promise<never> => abortPromise;
  const onExternalAbort = (): void => {
    abortController.abort();
    abortWaiter?.reject(new Error("loop-aborted"));
  };
  if (signal) {
    // 已经中止（stop 早于循环启动的竞态）：直接生效，不能指望后续 abort 事件
    if (signal.aborted) onExternalAbort();
    else signal.addEventListener("abort", onExternalAbort, { once: true });
  }

  const blockedTools = new Set(opts.blockedTools ?? []);
  /** 暂停是「边界暂停」：当前工具跑完再等，避免半截操作破坏页面状态。 */
  const waitForPause = async (): Promise<void> => {
    if (!opts.pauseGate) return;
    await Promise.race([opts.pauseGate.wait(abortController.signal), waitAbort()]);
  };

  try {
    /** 本轮已说过的建议 key（跨轮去重：同一件事只说一次）。 */
    const advisedKeys = new Set<string>();
    /** 上一轮结束时的上下文占用（0–1）；没有实测时保持 null，不猜。 */
    let lastContextRatio: number | null = null;
    /** 本轮压缩估算出的占用比例（0–1）；未估算时为 undefined。 */
    let roundRatio: number | undefined;
    for (let round = 0; round < maxRounds; round++) {
      await waitForPause();
      // 外部中止检查
      if (abortController.signal.aborted) {
        return {
          status: "aborted",
          reason: "外部中止信号触发，工具循环被终止",
          finalText,
          usage,
        };
      }

      // 墙钟时间更新
      usage.wallClockMs = Date.now() - startTime;

      // 四闸检查：每轮开始执行预算检查，命中任一闸即收束并附「已收集信息」文案
      const budgetStop = budgetReason(usage, limits);
      if (budgetStop) {
        return {
          status: "budget",
          reason: budgetStop,
          finalText,
          usage,
        };
      }

      // 轮次计数（每轮递增，第一轮从 1 开始）
      usage.rounds = round + 1;

      // 引导注入（轮次边界）：取走运行中插入的引导 → 先发 steer 事件（UI 据此把待发卡折进思考历程），
      // 再把文案作为一条 user 消息注入本轮对话（模型下一轮看到，不打断当前输出）。
      const steerItems = steers.drain();
      let steerPrompt = "";
      if (steerItems.length > 0) {
        emit("steer", {
          items: steerItems.map((it) => ({
            id: it.id,
            text: it.text,
            kind: it.kind ?? "user",
            fromName: it.fromName,
          })),
        });
        steerPrompt = `\n用户在你运行期间插入了下面的请求（把它们当作本轮新增的指令一并考虑）：\n${steerItems
          .map((it) => `- ${it.text}`)
          .join("\n")}\n`;
      }

      // 无进度检测预热：每轮开始记录当前进度状态（用于后续判断）
      let roundHadTextProgress = false;
      let roundHadToolProgress = false;
      let roundText = "";
      let roundReasoning = "";
      let roundReasoningSignature = "";
      let sawDone = false;
      let roundFinishReason: string | undefined;
      /** 有签名的 thinking 才能回灌给 Anthropic；其它厂商/无签名数据不带，避免 400。 */
      const reasoningFields = (): Pick<LlmMessage, "reasoning" | "reasoningSignature"> =>
        roundReasoning && roundReasoningSignature
          ? { reasoning: roundReasoning, reasoningSignature: roundReasoningSignature }
          : {};
      pendingCalls.length = 0;
      repeatNotes.clear();
      const roundToolCalls: {
        id: string;
        name: string;
        args: unknown;
        result: { ok: boolean; content?: string; error?: string; images?: { mime: string; base64: string }[] };
      }[] = [];

      // 多轮工具对话上下文（工具结果必须回灌，否则模型"失忆" → 回答截断/重复调用）
      if (!conversation) {
        conversation = opts.messages
          ? [...opts.messages]
          : [
              { role: "system", content: "你是 Loopsoar 平台的执行引擎，按诚实协议执行任务，必要时调用工具。" },
              { role: "user", content: "继续执行任务。如有需要调用工具，请直接给出工具调用指令；如已完成，请说明并总结结果。" },
            ];
      }
      if (steerPrompt) {
        conversation = [
          ...conversation,
          { role: "user", content: `【运行中插入的指令】${steerPrompt}` },
        ];
      }
      // 本轮要发出去的消息（非空引用）：压缩可能替换它，同时写回 conversation 供下一轮使用。
      roundRatio = undefined;
      let roundMessages: LlmMessage[] = conversation ?? [];
      conversation = roundMessages;
      const toolList = tools().filter((tool) => !blockedTools.has(tool.name));
      // 上下文预算检查（每轮请求前）：估算 = 消息 + 工具 schema（工具面本身可能上万 token）。
      // 超阈值 → 折叠早期消息；每轮都上报一次 context 快照，UI 进度环随 loop 实时推进。
      if (opts.context && opts.context.windowTokens > 0) {
        /**
         * 压缩前的"开始"播报。
         *
         * 为什么要在动手**之前**单独报一次：压缩是同步的，压完再报就只有"结束"一个节点，
         * 用户在思考历程里看不到"这一轮为什么忽然变短了"。先用与 compressForLoop 同一套口径
         * 估算一次是否越线，越线就先落一条 start —— 与 bash 工具「运行中 → 完成」同形。
         */
        {
          const triggerRatio = Math.min(0.98, Math.max(0.3, opts.context.triggerRatio ?? 0.75));
          const estimated = estimateMessagesTokens(roundMessages) + estimateToolsTokens(toolList);
          if (estimated > opts.context.windowTokens * triggerRatio && roundMessages.length > 2) {
            emit("progress", {
              compactionPhase: "start",
              beforeTokens: estimated,
              windowTokens: opts.context.windowTokens,
            });
          }
        }
        const compression = compressForLoop<LlmMessage>(roundMessages, {
          contextWindowTokens: opts.context.windowTokens,
          ...(opts.context.triggerRatio !== undefined ? { triggerRatio: opts.context.triggerRatio } : {}),
          ...(opts.context.targetRatio !== undefined ? { targetRatio: opts.context.targetRatio } : {}),
          ...(opts.context.keepRecent !== undefined ? { keepRecent: opts.context.keepRecent } : {}),
          ...(opts.context.minKeepRecent !== undefined ? { minKeepRecent: opts.context.minKeepRecent } : {}),
          ...(opts.context.summaryItemChars !== undefined ? { summaryItemChars: opts.context.summaryItemChars } : {}),
          toolsTokens: estimateToolsTokens(toolList),
        });
        if (compression.compressed) {
          roundMessages = compression.messages;
          conversation = roundMessages;
          emit("progress", {
            note: `${compression.summary}；剩余窗口约 ${Math.max(0, Math.round((1 - compression.stats.ratio) * 100))}%`,
            compressed: true,
            compactionPhase: "end",
            dropped: compression.droppedCount,
            beforeTokens: compression.beforeTokens,
            afterTokens: compression.afterTokens,
            ...(compression.stillOverBudget ? { stillOverBudget: true } : {}),
          });
        }
        if (compression.stillOverBudget && !contextOverBudgetWarned) {
          contextOverBudgetWarned = true;
          emit("progress", {
            note:
              "上下文仍超出模型窗口（压缩后约 " +
              compression.stats.usedTokens +
              " tokens / 窗口 " +
              compression.stats.windowTokens +
              "）：工具结果可能被上游截断，建议 /compact 或新建会话",
            contextOverBudget: true,
          });
        }
        // 记住本轮的占用：建议环节要用它判断"上下文快满了"。
        lastContextRatio = compression.stats.ratio;
        roundRatio = compression.stats.ratio;
        emit("progress", {
          context: {
            used: compression.stats.usedTokens,
            cap: compression.stats.windowTokens,
            pct: Math.min(100, Math.round(compression.stats.ratio * 100)),
            source: "estimated",
          },
        });
      }
      /**
       * 建议环节：只在第一轮、**压缩之后**注入一次。
       *
       * 为什么必须在压缩之后：判断"上下文快满"要的正是本轮估算出的占用比例；
       * 放在压缩之前时这个数字还不存在（第一轮更是从来没有过），
       * 于是那条最有用的提醒实际上永远发不出来——写好了但不可触发，等于没写。
       *
       * 为什么不每轮注入：提醒是背景噪音，每轮都说等于刷屏，还会把上下文撑大；
       * 更糟的是模型会把重复提醒当成"任务没推进"，于是无谓地再调一次工具。
       * 已说过的 key 记在 `advisedKeys` 里，跨轮去重。
       */
      if (opts.advice && round === 0) {
        try {
          // 本轮实测/估算优先；都没有才退回上一轮的值（null 时不猜，直接不传）。
          const contextRatio = roundRatio ?? lastContextRatio ?? undefined;
          const items = dedupeAdvice(
            (await opts.advice({ round, ...(contextRatio !== undefined ? { contextRatio } : {}) })) ?? [],
            advisedKeys,
          );
          const fresh = items.slice(0, ADVICE_MAX_ITEMS);
          if (fresh.length > 0) {
            for (const item of fresh) advisedKeys.add(item.key);
            const text = renderAdvice(fresh);
            if (text) {
              // 注入到**这一轮真正要发的消息**上：写到 conversation 会被本轮压缩当成早期消息折叠掉。
              roundMessages = [...roundMessages, { role: "user", content: text }];
              conversation = roundMessages;
              // 事件里带结构化条目：UI 可以只显示一句"器魂有 N 条提示"，不必展开全文。
              emit("progress", { note: `小芽提示 ${fresh.length} 条（可忽略）`, advice: fresh });
            }
          }
        } catch (err) {
          // 建议是旁路：取不到就不提，绝不能因此中断任务。
          opts.debug?.("advice-error", err instanceof Error ? err.message : String(err));
        }
      }
      const request: LlmRequest = {
        messages: roundMessages,
        tools: toolList,
        // max_tokens 由模型能力推导（ChatService 注入 getMaxOutputTokens）；未配置时不传，
        // 交给上游默认。长度上限仍由 finish_reason=length 的同轮续写兜底（ADR-0045/0047）。
        maxTokens: opts.maxTokens,
        reasoningEffort: opts.reasoningEffort,
        signal: abortController.signal,
      };

      // 流式调用 LLM：手动迭代 + 与中止信号竞速。
      // 为什么不用 for-await：for-await 只在「下一个 chunk 到达」后才轮到循环体里的中止检查；
      // 上游卡住（长时间无 chunk）时用户点「停止」不会立即生效，UI 会一直显示「思考中」。
      const stream = llm.invoke(request)[Symbol.asyncIterator]();
      try {
        for (;;) {
          const step = await Promise.race([stream.next(), waitAbort()]);
          if (step.done) break;
          const chunk = step.value;
          if (abortController.signal.aborted) {
            return {
              status: "aborted",
              reason: "LLM 调用期间收到外部中止信号",
              finalText,
              usage,
            };
          }

          switch (chunk.kind) {
            case "text": {
              const textContent = chunk.text ?? "";
              emit("chunk", { text: textContent });
              finalText += textContent;
              roundText += textContent;
              if (textContent.trim().length > 0) {
                roundHadTextProgress = true;
              }
              break;
            }

            case "reasoning": {
              const reasoningText = chunk.text ?? "";
              if (reasoningText) roundReasoning += reasoningText;
              if (chunk.signature) roundReasoningSignature = chunk.signature;
              if (reasoningText) emit("reasoning", { text: reasoningText });
              break;
            }

            case "tool_call": {
              opts.debug?.("tool_call", (chunk as { toolCall?: { name?: string } }).toolCall?.name);
              const tc = chunk as { kind: "tool_call"; toolCall: { id: string; name: string; args: unknown } };
              // 只登记、不执行：一轮里的全部调用先收齐，再按「并发安全分组」执行（见下方工具批）。
              // 为什么必须收齐：串行执行让 3 个只读工具排队等 IO；边收边执行又无法保证结果顺序。
              // id 为空/重复/跨轮复用会撞配对与工具卡 → 先规范化为 run 内唯一 id。
              const callId = toolCallIds.reserve(tc.toolCall.id, round + 1, pendingCalls.length);
              const callName = typeof tc.toolCall.name === "string" ? tc.toolCall.name.trim() : "";
              pendingCalls.push({ id: callId, name: callName, args: tc.toolCall.args });
              if (chunk.tokens !== undefined) usage.totalTokens += chunk.tokens;
              emit("tool_start", { toolCallId: callId, toolName: callName, args: tc.toolCall.args });
              break;
            }

            case "usage": {
              usage.totalTokens += chunk.tokens ?? 0;
              if (chunk.inputTokens !== undefined) usage.inputTokens = (usage.inputTokens ?? 0) + chunk.inputTokens;
              if (chunk.outputTokens !== undefined) usage.outputTokens = (usage.outputTokens ?? 0) + chunk.outputTokens;
              // 上游实测 prompt token 是最权威的上下文占用：有它就用它覆盖估算值
              //（旧 UI 只按可见正文文字 / 4 估算，中文低估 ~3.5 倍，进度环长期失真）。
              if (chunk.inputTokens !== undefined && chunk.inputTokens > 0 && opts.context && opts.context.windowTokens > 0) {
                // 上游实测的 prompt token 比估算准：用它覆盖比例。
                lastContextRatio = chunk.inputTokens / opts.context.windowTokens;
                emit("progress", {
                  context: {
                    used: chunk.inputTokens,
                    cap: opts.context.windowTokens,
                    pct: Math.min(100, Math.round((chunk.inputTokens / opts.context.windowTokens) * 100)),
                    source: "measured",
                  },
                });
              }
              break;
            }

            case "done": {
              sawDone = true;
              roundFinishReason = chunk.finishReason;
              break;
            }

            case "error": {
              const msg = chunk.message ?? "LLM 流返回未知错误";
              emit("error", { message: msg, fatal: true });
              return {
                status: "error",
                reason: msg,
                finalText,
                usage,
              };
            }

            default:
              // 未知 chunk 类型：安全忽略（fail-closed：不抛异常而是继续）
              break;
          }
        }
      } catch (llmErr) {
        // 用户主动中止：归一为 aborted（不 emit error —— 否则 UI 会当成真实失败弹红字）
        if (abortController.signal.aborted) {
          return {
            status: "aborted",
            reason: "LLM 调用期间收到外部中止信号",
            finalText,
            usage,
          };
        }
        // LLM 流调用异常：记录为 error 事件并返回 error 状态
        const msg = llmErr instanceof Error ? llmErr.message : String(llmErr);
        emit("error", { message: msg, fatal: true });
        return {
          status: "error",
          reason: `LLM 流调用异常：${msg}`,
          finalText,
          usage,
        };
      } finally {
        // 关闭上游流（等价于 for-await 提前 break 时的 IteratorClose：释放 SSE 连接/定时器）。
        // 注意：不 await —— 未实现中止的客户端可能让生成器卡在内部 await 上，
        // await return() 会把「立即返回」又拖成无限等待（正是本次要修的问题）。
        void Promise.resolve(stream.return?.(undefined)).catch(() => {});
      }

      // ── 工具批：preflight → 并发 → 按源序回灌 ──
      // 三条不变式：① 结果进上下文永远按模型源序；② 事件按完成序发（UI 可先刷先完成的卡）；
      // ③ 写类/长等待工具是并发屏障（planGroups 保证它们看不到「后面那个读操作跑了一半」）。
      if (pendingCalls.length > 0) {
        await waitForPause();
        if (abortController.signal.aborted) {
          return { status: "aborted", reason: "工具开始前收到外部中止信号", finalText, usage };
        }
        // 执行前预算闸：模型流期间 token/墙钟可能已经越线（此时下一轮必定以 budget 收束，
        // 再执行工具只会产生无人接收的副作用）。这里先把本轮调用以「未执行」收尾，再按预算结束。
        usage.wallClockMs = Date.now() - startTime;
        let preToolBudgetStop: string | null = null;
        if (usage.totalTokens >= clamped.maxTotalTokens) {
          preToolBudgetStop = `预算收束（Token 闸）：已用 ${usage.totalTokens} Tokens，达上限 ${clamped.maxTotalTokens}。本轮工具调用未执行；已收集信息，建议基于现有结果继续或结束。`;
        } else if (usage.wallClockMs >= clamped.maxWallClockMs) {
          preToolBudgetStop = `预算收束（墙钟时间闸）：已用 ${usage.wallClockMs} ms，达上限 ${clamped.maxWallClockMs}。本轮工具调用未执行；已收集信息，建议基于现有结果继续或结束。`;
        }
        if (preToolBudgetStop) {
          for (const call of pendingCalls) {
            emit("tool", {
              toolCallId: call.id,
              toolName: call.name,
              args: call.args,
              result: {
                ok: false,
                content: "[未执行] 预算已用尽，工具未执行（避免产生无人接收的副作用）。",
                error: "budget-stop",
              },
            });
          }
          return { status: "budget", reason: preToolBudgetStop, finalText, usage };
        }
        // 截断的工具参数一律不执行：残缺 JSON 生成的调用几乎必然是错的，
        // 执行它等于让模型基于假结果继续（Pi 的「截断即失败」）。
        // 只要上游因长度上限收尾，本轮工具参数就可能是不完整的。续写次数是否还有额度只影响
        // 后面要不要自动续写，绝不能反过来让截断调用在额度用尽后被执行。
        const truncatedRound = roundFinishReason === "length" || roundFinishReason === "max_tokens";
        // 截断重试必须有界：与「正文续写」共用同一个计数器，否则模型可以每轮截断一次无限重发。
        if (truncatedRound) {
          lengthContinuations += 1;
          emit("progress", {
            note: `工具调用参数被上游长度上限截断，本轮调用已丢弃并要求重发（第 ${lengthContinuations}/${maxLengthContinuations} 次）…`,
          });
        }
        const isConcurrencySafeCall = (call: ToolCall): boolean => {
          if (truncatedRound) return false;
          if (blockedTools.has(call.name) || longRunningTools.has(call.name)) return false;
          try {
            return opts.toolConcurrency?.(call) === true;
          } catch {
            return false;
          }
        };
        const batch = await runToolBatch({
          calls: pendingCalls,
          signal: abortController.signal,
          maxParallel: Math.max(1, Math.floor(opts.maxParallelTools ?? 4)),
          isConcurrencySafe: isConcurrencySafeCall,
          preflight: (call) => {
            // 拒绝的调用不执行，也不该消耗防循环计数（否则被拒的截断/封禁调用会误触停止）。
            if (truncatedRound) {
              return { ok: false, content: "[未执行] 本轮工具参数被上游长度上限截断，已丢弃；请重新发起完整调用。", error: "truncated-args" };
            }
            if (blockedTools.has(call.name)) {
              return {
                ok: false,
                content: `[Loop 阶段] 工具 ${call.name} 所属阶段已关闭，本次调用被拒绝`,
                error: "loop-stage-denied",
              };
            }
            if (!call.name) {
              return {
                ok: false,
                content: "[未执行] 工具名为空（模型返回了不完整的工具调用），请重新发起完整调用。",
                error: "invalid-tool-name",
              };
            }
            // 防循环判定按源序在这里算：与旧实现「每次执行后计数」同义，但不再依赖执行时序。
            const note = repeatGuard.note(call.name, call.args);
            repeatNotes.set(call.id, note);
            // 达到停止阈值的那一次调用也不执行：否则边界的写操作已经产生副作用才报 no-progress。
            if (note.stop) {
              return {
                ok: false,
                content: `[未执行] 工具 ${call.name} 以相同参数已调用 ${note.count} 次，触发防循环停止。`,
                error: "repeat-loop-stop",
              };
            }
            return { ok: true };
          },
          execute: async (call) => {
            // 只读复用：同 run 内相同只读工具+参数直接复用成功结果；写/终端/浏览器等
            // 非纯读调用执行前先清空缓存，避免写后仍读到旧内容。
            const canReuseRead = reuseSafeReads && isConcurrencySafeCall(call);
            if (!canReuseRead) readCache.invalidate();
            if (canReuseRead) {
              const cached = readCache.lookup(call.name, call.args);
              if (cached) {
                return {
                  ok: true,
                  content: `${cached.content}\n[缓存命中] 相同工具与参数此前已成功执行，且之后没有写操作；以上为当时结果。若需最新内容，请先执行写/刷新操作或调整参数。`,
                  ...(cached.error ? { error: cached.error } : {}),
                };
              }
            }
            const heartbeatInterval = setInterval(() => {
              if (!abortController.signal.aborted) emit("heartbeat", { silentMs: heartbeatMs });
            }, heartbeatMs);
            const isLongRunningTool = longRunningTools.has(call.name);
            const silentTimeoutMs = isLongRunningTool ? longRunningTimeoutMs : normalSilentTimeoutMs;
            let silentTimer: NodeJS.Timeout | undefined;
            let warnTimer: NodeJS.Timeout | undefined;
            try {
              const races: Array<Promise<ToolResult>> = [
                executeTool.invoke(call).catch((err) => ({
                  ok: false,
                  content: "",
                  error: err instanceof Error ? err.message : String(err),
                } as ToolResult)),
                waitAbort(),
              ];
              if (silentTimeoutMs > 0) {
                races.push(new Promise<ToolResult>((_, reject) => {
                  silentTimer = setTimeout(() => {
                    silentState.info = { tool: call.name, ms: silentTimeoutMs };
                    reject(new Error("静默超时：工具执行超过安全静默时间"));
                  }, silentTimeoutMs);
                  silentTimer.unref?.();
                }));
              }
              // 慢工具提示：只发事件，不中止；让用户看到「Agent 还在等」。
              warnTimer = setTimeout(() => {
                if (!abortController.signal.aborted) {
                  emit("heartbeat", { silentMs: silentTimeoutMs || silentWarnMs, slow: true, tool: call.name });
                }
              }, silentWarnMs);
              warnTimer.unref?.();
              const result = await Promise.race(races);
              if (canReuseRead && result.ok) readCache.store(call.name, call.args, result);
              return result;
            } catch (err) {
              // 中止与旧实现同一文案：UI 的「已停止」横幅与工具卡靠这个值收敛，
              // 换成底层 "loop-aborted" 会让用户看到一条莫名其妙的红色错误。
              if (abortController.signal.aborted) return { ok: false, content: "", error: "已停止" };
              throw err;
            } finally {
              if (silentTimer) clearTimeout(silentTimer);
              if (warnTimer) clearTimeout(warnTimer);
              clearInterval(heartbeatInterval);
            }
          },
          onResult: (entry) => {
            if (!entry.executed) return;
            // 图片只走模型上下文；UI 工具卡不需要 base64（避免 1.5MB 级 IPC 载荷）。
            emit("tool", {
              toolCallId: entry.call.id,
              toolName: entry.call.name,
              args: entry.call.args,
              result: { ok: entry.result.ok, content: entry.result.content, error: entry.result.error },
            });
          },
        });

        // preflight 拒绝 / 未启动的调用也发 tool 事件：tool_start 已发，必须让 UI 卡片落定，
        // 否则截断参数 / 封禁工具 / 空工具名会永远显示「执行中」。
        for (const entry of batch.results) {
          if (!entry.executed) {
            emit("tool", {
              toolCallId: entry.call.id,
              toolName: entry.call.name,
              args: entry.call.args,
              result: { ok: entry.result.ok, content: entry.result.content, error: entry.result.error },
            });
          }
        }
        // 中止优先：工具恰好在中止前落定（竞速落败）时也不能继续本轮/下一轮。
        if (abortController.signal.aborted) {
          return { status: "aborted", reason: "工具执行期间收到外部中止信号", finalText, usage };
        }
        if (silentState.info) {
          emit("heartbeat", { silentMs: silentState.info.ms });
          return {
            status: "silent",
            // 归因必须用**实际生效**的那个超时（长等待工具走 longRunningTimeoutMs，报告成普通超时会误导排查）。
            reason: `安全模式触发条件：工具执行静默超时（${silentState.info.tool} 超过 ${silentState.info.ms}ms）`,
            finalText,
            usage,
          };
        }

        // 源序回灌 + 防循环/预算判定（语义与旧实现一致，只是不再与执行时序耦合）。
        for (const entry of batch.results) {
          const call = entry.call;
          let toolResult: ToolResult = entry.result;
          const repeatNote = repeatNotes.get(call.id);
          if (repeatNote?.stop) {
            emit("progress", { note: `工具 ${call.name} 相同参数已调用 ${repeatNote.count} 次，触发防循环停止` });
            return {
              status: "no-progress",
              reason: `工具 ${call.name} 以相同参数连续调用 ${repeatNote.count} 次，触发防循环停止。`,
              finalText,
              usage,
            };
          }
          if (entry.executed) {
            usage.toolCalls += 1;
            const note = repeatNote;
            if (note?.warn && toolResult.ok) {
              toolResult = {
                ok: toolResult.ok,
                content: `${toolResult.content}
[防循环提示] 该工具与参数已重复调用第 ${note.count} 次；若结果没有变化，请停止重复并直接给出结论。`,
                error: toolResult.error,
              };
            }
            /**
             * 检索类工具：成功 ≠ 有进展。
             * 换句话问同一件事（repeat-query）或返回同一批来源（repeat-result）都算原地打转，
             * 此时**不**计入 roundHadToolProgress —— 让 no-progress 与饱和判定对齐，
             * 而不是被"每次调用都成功"永久清零。
             */
            let researchVerdict: ResearchVerdict = "not-research";
            if (toolResult.ok && RESEARCH_TOOLS.has(call.name)) {
              const observation = research.observe(call.name, call.args, toolResult.content ?? "");
              researchVerdict = observation.verdict;
              if (observation.verdict === "repeat-query" || observation.verdict === "repeat-result") {
                lastResearchVerdict = observation.verdict;
                toolResult = {
                  ok: toolResult.ok,
                  content: `${toolResult.content ?? ""}\n[检索提示] ${
                    observation.verdict === "repeat-query"
                      ? `这次查询与之前的「${observation.similarTo ?? ""}」几乎是同一个问题`
                      : "这次返回的来源与之前完全相同"
                  }，没有带来新信息。请基于已有结果作答，不要再换说法重搜。`,
                  error: toolResult.error,
                };
              }
            }
            if (toolResult.ok && researchVerdict !== "repeat-query" && researchVerdict !== "repeat-result") {
              roundHadToolProgress = true;
            }
          }
          // 未执行（preflight 拒绝/截断/中止）也要进上下文：assistant(tool_calls) 与 tool 结果必须配对，
          // 否则下一次请求会被上游直接 400。
          roundToolCalls.push({
            id: call.id,
            name: call.name,
            args: call.args,
            result: {
              ok: toolResult.ok,
              content: toolResult.content,
              error: toolResult.error,
              ...(toolResult.images ? { images: toolResult.images } : {}),
            },
          });
        }

        if (usage.toolCalls >= maxToolCalls) {
          return {
            status: "budget",
            reason: `工具调用已达上限 ${maxToolCalls}。已收集信息。若确实需要更多调用，可在「设置 → 通用 → 工具调用上限」调大（硬上限 ${BUDGET_HARD.maxToolCalls}）。`,
            finalText,
            usage,
          };
        }
      }

      // 本轮产生过工具调用：把 assistant(tool_calls) 与工具结果回灌，进入下一轮
      opts.debug?.("round done", { round, sawDone, tools: roundToolCalls.length, text: roundText.length, finishReason: roundFinishReason });
      if (roundToolCalls.length > 0) {
        const imageResults = roundToolCalls
          .flatMap((call) => (call.result.ok ? (call.result.images ?? []) : []))
          .filter((img) => img.base64.length * 0.75 <= MAX_TOOL_IMAGE_BYTES);
        // 模型不支持视觉：宁可不发（避免上游 400/静默丢弃），但必须让用户看见原因。
        if (opts.toolImages === false && imageResults.length > 0 && !toolImagesSkippedWarned) {
          toolImagesSkippedWarned = true;
          emit("progress", {
            note: "工具产生了截图/图片，但图片未发送：当前模型不支持视觉，或「设置 · 通用 → 图片输入」已关闭。",
            imageSkipped: true,
          });
        }
        const toolImages = opts.toolImages === false ? [] : imageResults.slice(0, MAX_TOOL_IMAGES_PER_ROUND);
        const rawToolResults = roundToolCalls.map((call) => {
          // 失败也要保留人读原因：error 只是机器码（denied / NAV_FAILED），
          // 真正的「为什么失败、下一步怎么办」在 content 里，丢掉它模型只会盲重试。
          const readable = (call.result.content ?? "").trim();
          const code = (call.result.error ?? "").trim();
          return call.result.ok
            ? readable
            : `[工具失败] ${readable || code || "未知错误"}${code && !readable.includes(code) ? ` (${code})` : ""}`;
        });
        // 上下文压力感知：有 context 时按当前已用 token 与目标占比分配本轮每条结果上限；
        // 没有 context 时保持旧的固定 20k 上限（完全向后兼容）。
        const roundToolBudget = planRoundToolResultBudget({
          rawTexts: rawToolResults,
          defaultMaxChars: MAX_TOOL_RESULT_IN_CONTEXT,
          ...(opts.context && opts.context.windowTokens > 0
            ? {
                windowTokens: opts.context.windowTokens,
                ...(opts.context.triggerRatio !== undefined ? { triggerRatio: opts.context.triggerRatio } : {}),
                ...(opts.context.targetRatio !== undefined ? { targetRatio: opts.context.targetRatio } : {}),
                usedTokens:
                  estimateMessagesTokens(conversation ?? []) + estimateToolsTokens(toolList) + estimateTokens(roundText) + 16,
              }
            : {}),
        });
        if (roundToolBudget.tightened && !toolBudgetPressureWarned) {
          toolBudgetPressureWarned = true;
          emit("progress", {
            note: `本轮工具结果预计占用较多上下文，已按剩余窗口收紧回灌（目标 ${Math.round(
              (opts.context?.targetRatio ?? 0.55) * 100,
            )}%）。完整内容见工具卡片或落盘文件。`,
            toolBudgetTightened: true,
          });
        }
        conversation = [
          ...conversation,
          {
            role: "assistant",
            content: roundText,
            ...reasoningFields(),
            tool_calls: roundToolCalls.map((call) => ({ id: call.id, name: call.name, args: call.args })),
          },
          ...roundToolCalls.map((call, index) => {
            const raw = rawToolResults[index] ?? "";
            const maxChars = roundToolBudget.maxChars[index] ?? MAX_TOOL_RESULT_IN_CONTEXT;
            // 首尾保留：工具输出里的结论常在尾部（失败原因、测试汇总、退出前的报错），
            // 只切开头会让模型"看不到却以为看全了"。溢出可选落盘，路径写进省略标注。
            let spillPath: string | undefined;
            if (raw.length > maxChars && opts.spillToolResult) {
              try {
                spillPath = opts.spillToolResult({ toolCallId: call.id, toolName: call.name, text: raw }) ?? undefined;
              } catch {
                spillPath = undefined;
              }
            }
            const clipped = clipToolOutput(raw, {
              maxChars,
              ...(spillPath ? { spillPath } : {}),
            }).text;
            return { role: "tool" as const, tool_call_id: call.id, content: clipped };
          }),
          /**
           * 检索饱和 → 注入"停止检索、立即作答"的指令，并封掉检索类工具。
           *
           * 为什么必须在**这一轮的工具结果之后**立刻注入：等它自己发现"搜不出新东西"往往还要再绕两三轮，
           * 而用户看到的正是那几轮空转。指令里同时给出"没查到就如实说"的出路，
           * 避免它为了凑结论而编造。
           */
          ...(research.shouldStop() && !researchBlocked
            ? (() => {
                researchBlocked = true;
                for (const tool of RESEARCH_TOOLS) blockedTools.add(tool);
                emit("progress", {
                  note: `检索连续 ${research.streak()} 次没有新信息，已停止检索并要求直接作答`,
                });
                return [
                  { role: "user" as const, content: saturationDirective(research.streak(), lastResearchVerdict) },
                ];
              })()
            : []),
          ...(toolImages.length > 0
            ? [
                {
                  role: "user" as const,
                  content: [
                    { type: "text" as const, text: "工具返回了图片，已附在下方；请结合图片继续判断。" },
                    ...toolImages.map((img) => ({ type: "image" as const, mime: img.mime, base64: img.base64 })),
                  ],
                },
              ]
            : []),
        ];
      } else if (sawDone) {
        // 引导续轮（移植 slime A-1061⑥）：模型只出正文、没有工具轮，本轮即将收尾；
        // 若运行中还有插入的引导，取走并在**同一轮**继续跑 —— 不另起用户消息、不打断当前输出，
        // UI 会把这批引导折进当前 assistant 的思考历程（chat:steer:applied → 「引导」卡）。
        const lateSteers = steers.drain();
        if (lateSteers.length > 0) {
          emit("steer", {
            items: lateSteers.map((it) => ({
              id: it.id,
              text: it.text,
              kind: it.kind ?? "user",
              fromName: it.fromName,
            })),
          });
          conversation = [
            ...conversation,
            { role: "assistant", content: roundText, ...reasoningFields() },
            {
              role: "user",
              content: `\n【运行中插入的指令】\n用户在你运行期间插入了下面的请求（把它们当作本轮新增的指令一并考虑）：\n${lateSteers
                .map((it) => `- ${it.text}`)
                .join("\n")}\n`,
            },
          ];
          continue;
        }
        // 上游长度截断自动续写（修复「长回复断在半句」的真实根因）：
        // 许多 OpenAI 兼容上游默认 max_tokens 远小于模型上限，正常长回答会在半句话被 finish_reason="length" 截断；
        // 旧实现丢弃 finish_reason，UI 看起来就是「消息被截断」。这里把已产出的正文回灌，让模型接着写，
        // 同一助手消息由 UI 继续拼接，用户无感。
        /**
         * 需要"接着写"的两种收尾：
         *   · length / max_tokens —— 上游长度上限（老问题）；
         *   · interrupted        —— 流被网络掐断，但已经写出来的正文还在（手机上的高频故障）。
         * 两者用同一条续写路径，只是给用户的解释不同。
         */
        const needsContinuation =
          roundFinishReason === "length" || roundFinishReason === "max_tokens" || roundFinishReason === "interrupted";
        if (needsContinuation && lengthContinuations < maxLengthContinuations) {
          lengthContinuations += 1;
          opts.debug?.("length continuation", {
            round,
            count: lengthContinuations,
            roundTextLen: roundText.length,
            finishReason: roundFinishReason,
          });
          emit("progress", {
            note:
              roundFinishReason === "interrupted"
                ? `连接中断，已保留输出并自动续接（第 ${lengthContinuations}/${maxLengthContinuations} 次）…`
                : `输出达到上游长度上限，自动续写（第 ${lengthContinuations}/${maxLengthContinuations} 次）…`,
          });
          conversation = [
            ...conversation,
            { role: "assistant", content: roundText, ...reasoningFields() },
            {
              role: "user",
              content: "请紧接上文继续输出未完成的内容：不要重复已写内容，不要重新开头，不要总结。",
            },
          ];
          continue;
        }
        // 续写预算用尽但上游仍以长度上限结束：绝不能静默截断。
        // 追加明确标记（进入 finalText / 持久化 / 复制）+ 进度提示，用户一眼能看出「这里是被截断的」。
        if (needsContinuation) {
          const marker =
            roundFinishReason === "interrupted"
              ? `\n\n（连接多次中断，已自动续接 ${maxLengthContinuations} 次仍未完成；可以再发一次"继续"）`
              : `\n\n（输出因上游长度上限中断，已自动续写 ${maxLengthContinuations} 次仍未结束）`;
          emit("progress", {
            note:
              roundFinishReason === "interrupted"
                ? `连接反复中断且自动续接次数用尽（${maxLengthContinuations} 次），已在末尾标注原因`
                : `输出达到上游长度上限且自动续写次数用尽（${maxLengthContinuations} 次），已在末尾标注截断原因`,
          });
          emit("chunk", { text: marker });
          finalText += marker;
        }
        // 上游内容安全过滤掐断：同样不能静默，给用户一个可见原因。
        if (roundFinishReason === "content_filter") {
          emit("progress", { note: "上游内容安全过滤截断了回复（finish_reason=content_filter）" });
        }
        // 空正文自动重问：本轮没有任何正文、没有工具调用（纯思考/空包）→ 补一条明确的
        // user 提示再请求一次，避免把「（模型没有返回文本内容）」直接甩给用户。
        // 放在 length/content_filter 之后：那些情况已有各自的续写/提示路径。
        if (!roundText.trim() && roundToolCalls.length === 0 && emptyResponseRetries < maxEmptyResponseRetries) {
          emptyResponseRetries += 1;
          emit("progress", { note: "模型本轮没有返回正文，正在自动重试一次…" });
          conversation = [
            ...conversation,
            {
              role: "user",
              content:
                "（系统提示）你上一轮没有输出任何正文，只输出了思考过程或空内容。请直接给出针对用户最近问题的最终正文回答，不要只输出思考过程，也不要再次调用工具。",
            },
          ];
          // 空包不是「无进度死循环」，清零计数避免被 no-progress 误杀。
          noProgress.progress();
          continue;
        }
        // 中止优先于核验：用户已点停止就不再为收束做额外的核验 IO
        if (abortController.signal.aborted) {
          return {
            status: "aborted",
            reason: "LLM 调用期间收到外部中止信号",
            finalText,
            usage,
          };
        }
        // 每轮声称核验（可选）：模型准备收束但本轮没调工具 → 先核验它的「已完成」声称。
        // 为什么在这里拦：等最终收束后再核验，用户已经看到「已保存/已完成」的假完成了；
        // 核验未通过就注入一条 user 提示，逼模型用工具实际核实（最多 maxVerifyForcedRounds 次）。
        let verifyFailed = false;
        let verifyNote = "";
        if (opts.verifyRound) {
          try {
            const verdict = await opts.verifyRound({
              round: round + 1,
              finalText,
              usedAnyTool: usage.toolCalls > 0,
            });
            verifyFailed = verdict.ok === false;
            verifyNote = verdict.note ?? "声称与事实不符";
          } catch (err) {
            // 核验器自身异常：不阻断收束（避免核验故障误伤正常完成），但必须可见
            emit("progress", {
              note: `声称核验异常（本轮已跳过）：${err instanceof Error ? err.message : String(err)}`,
            });
          }
        }
        // 核验期间收到中止：不再收束/续轮，直接以 aborted 结束
        if (abortController.signal.aborted) {
          return {
            status: "aborted",
            reason: "LLM 调用期间收到外部中止信号",
            finalText,
            usage,
          };
        }
        // 核验 await 期间到达的 steer：模型此刻已准备 done，若不在这里再 drain 一次就会被直接丢掉。
        // 与本轮开始处的边界注入同语义：先发 steer 事件，再把用户请求作为新消息继续下一轮。
        const racingSteers = steers.drain();
        if (racingSteers.length > 0) {
          emit("steer", {
            items: racingSteers.map((it) => ({
              id: it.id,
              text: it.text,
              kind: it.kind ?? "user",
              fromName: it.fromName,
            })),
          });
          conversation = [
            ...conversation,
            { role: "assistant", content: roundText, ...reasoningFields() },
            {
              role: "user",
              content: `\n【运行中插入的指令】\n用户在你运行期间插入了下面的请求（把它们当作本轮新增的指令一并考虑）：\n${racingSteers
                .map((it) => `- ${it.text}`)
                .join("\n")}\n`,
            },
          ];
          noProgress.progress();
          continue;
        }
        if (verifyFailed) {
          if (forcedVerifyRounds < maxVerifyForcedRounds) {
            forcedVerifyRounds += 1;
            emit("progress", {
              note: `声称核验未通过（${verifyNote}），注入强制工具轮 ${forcedVerifyRounds}/${maxVerifyForcedRounds}`,
              verify: true,
            });
            // 把模型的收束正文与本轮核验结论一起回灌，模型才知道「哪句话没被采信」
            conversation = [
              ...conversation,
              { role: "assistant", content: roundText, ...reasoningFields() },
              {
                role: "user",
                content: `声称核验未通过：${verifyNote}，请先用工具实际核实再收束`,
              },
            ];
            // 强制轮是有效推进：清零无进度计数，避免被误判成死循环
            noProgress.progress();
            continue;
          }
          emit("progress", {
            note: `声称核验未通过，但强制工具轮已达上限（${maxVerifyForcedRounds}），按现有结果收束`,
          });
        }
        emit("done", { finalText });
        return {
          status: "done",
          reason: verifyFailed
            ? `LLM 返回 done，任务完成（声称核验未通过，强制工具轮已达上限 ${maxVerifyForcedRounds}）`
            : "LLM 返回 done，任务完成",
          finalText,
          usage,
        };
      }

      // 无进度检测（no-progress 死循环检测）：连续无实质进展的轮次达到阈值则中止
      const hadProgressThisRound = roundHadTextProgress || roundHadToolProgress;
      if (hadProgressThisRound) {
        noProgress.progress();
      } else {
        noProgress.idle();
        if (noProgress.exceeded()) {
          // 字段名必须是 note：渲染层只读 note（旧写 message 会让用户看不到停止原因）。
          emit("progress", { note: `连续 ${npr} 轮无实质进度，触发安全停止` });
          return {
            status: "no-progress",
            reason: `连续 ${npr} 轮无实质进度（无文本输出或工具结果变化），触发安全停止。已收集信息。`,
            finalText,
            usage,
          };
        }
      }

      // 墙钟时间上限检查：每轮结束时检查（已在下一轮开始时通过 budgetReason 检查，这里作为双重保险）
      usage.wallClockMs = Date.now() - startTime;
      if (usage.wallClockMs >= maxWallClockMs) {
        return {
          status: "budget",
          reason: `墙钟时间已达上限 ${maxWallClockMs} ms。已收集信息。`,
          finalText,
          usage,
        };
      }
    }

    // 轮次用尽：所有轮次用完但未触发任何收束条件，按 budget 状态返回
    return {
      status: "budget",
      // 可操作文案：用户看到这句才知道该去调设置，而不是以为任务失败
      reason: `轮次已达上限 ${maxRounds}。已收集信息。若这是长任务、确实需要更多轮次，可在「设置 → 通用 → 轮次上限」调大（硬上限 ${BUDGET_HARD.maxRounds}），或把批量操作合并成一次工具调用以减少往返。`,
      finalText,
      usage,
    };
  } catch (err) {
    // 中止导致的中断（例如上游 abort 后抛出的异常）也归为 aborted，而不是 error
    if (abortController.signal.aborted) {
      return {
        status: "aborted",
        reason: "外部中止信号触发，工具循环被终止",
        finalText,
        usage,
      };
    }
    // 最外层异常捕获：任何未被内部捕获的异常都转为 error 状态，保证不崩溃（fail-closed）
    const msg = err instanceof Error ? err.message : String(err);
    return {
      status: "error",
      reason: `工具循环运行异常：${msg}`,
      finalText,
      usage,
    };
  } finally {
    // 解绑外部信号监听（长生命周期 signal 上不能留悬挂监听器）
    if (signal) signal.removeEventListener("abort", onExternalAbort);
  }
}
