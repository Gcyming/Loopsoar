/**
 * chat 域：流式对话（真实 ChatService）+ 会话持久化 + 记忆自动汇总 + 历史读取。
 * 事件映射：ChunkItem.meta.type → chat:stream:<type>；perm:respond 结算挂起确认；chat:stop 中止。
 */
import type { ChatService } from "loopsoar-services/chat";
import { handleTrusted, type TrustedIpcDeps } from "../trustedIpc.js";
import type { MemoryService } from "../memoryService.js";
import type { SessionStore } from "../sessionStore.js";
import type { RestoreResult } from "../checkpointStore.js";
import { runExternalTurn } from "./chatExternal.js";

export interface ChatDeps extends TrustedIpcDeps {
  chatService: ChatService;
  push(event: string, payload: unknown): void;
  memory?: MemoryService;
  /** 规则候选：从用户消息中识别硬约束，交给人确认；未注入时静默跳过。 */
  ruleLearning?: {
    observe(input: { sessionId: string; workspaceId?: string; message: string }): { added: number; repeated: number } | Promise<{ added: number; repeated: number }>;
  };
  sessions?: SessionStore;
  /** 是否自动从会话抽取记忆（来自「通用」偏好）。 */
  shouldAutoCapture?: () => boolean;
  /** 产物卡撤销：恢复一个回合检查点内的文件写入。 */
  restoreFiles?: (sessionId: string, checkpointId: string) => RestoreResult | Promise<RestoreResult>;
  /** 当前生成本轮回复的供应商/模型（流开始瞬间快照，避免中途切换污染历史）。 */
  getModelInfo?: () => { provider?: string; model?: string } | undefined;
  /** 新建会话归属的当前工作区。 */
  getActiveWorkspaceId?: () => string | null;
  /** 默认工作区（新会话首次对话时自动认领）。 */
  getDefaultWorkspaceId?: () => string | null;
  /** 会话被打开/新建（壳层据此切换浏览器标签"文件夹"）。可等待：返回前完成标签组切换。 */
  onSessionOpened?: (sessionId: string, requestedWorkspaceId?: string | null) => void | Promise<void>;
  /** 删除会话前清理它的 worktree（会话文件删除后拿不到路径）。 */
  onSessionDeleting?: (sessionId: string) => void | Promise<void>;
  /** 会话被删除（壳层据此销毁对应标签组并切到 nextId）。 */
  onSessionDeleted?: (sessionId: string, nextSessionId: string | null) => void | Promise<void>;
  /**
   * 一轮对话开始 / 结束（含异常与用户停止）。
   *
   * 为什么放在壳层而不是渲染层：接管锁的对象是**网页**，归属会话；后台会话、独立小窗、
   * 甚至没有窗口的时候 Agent 都可能跑起来。渲染层只知道自己那一个会话的 busy，
   * 用它决定锁不锁会在「后台会话仍在跑」时漏锁、在「切走会话」时锁错对象。
   */
  onTurnStarted?: (sessionId: string) => void;
  onTurnSettled?: (sessionId: string) => void;
  /**
   * 当前生效的智能体（含连接方式）：返回 cliKind 时，这一轮改由外部 CLI 子进程执行。
   * 为什么是「每轮现取」而不是装配期快照：用户可能在设置里刚把连接方式从内置改成
   * Claude Code，下一轮就该生效，不需要重启应用。
   */
  getExternalAgent?: () => import("loopsoar-core/agentProfile").AgentProfile | null;
  /** 外部 CLI 的工作目录（缺省 = 会话工作区根）。 */
  resolveCwd?: (sessionId: string) => string | undefined;
  /** 会话已记住的外部 CLI session id（续接用）。 */
  getExternalSession?: (sessionId: string) => string | undefined;
  /** 记住外部 CLI session id（下一轮续接）。 */
  setExternalSession?: (sessionId: string, externalSessionId: string) => void;
  /** 外部 CLI 单轮超时（默认 10 分钟）。 */
  externalTimeoutMs?: number;
  /**
   * 会话历史（按会话取）。外部 CLI 首次接管时用它生成交接上下文 ——
   * 不同进程之间没有共享的对话状态，不带过去它就只能从零开始。
   */
  getSessionHistory?: (sessionId: string) => { role: "user" | "assistant"; text: string; ts?: number }[];
}

/** 错误清洗：解开多层 JSON 转义，提取 error.message，去控制字符并截断。 */
export function sanitizeErrorMessage(raw: string): string {
  let text = String(raw ?? "");
  for (let i = 0; i < 3; i += 1) {
    if (!text.includes('\\"') && !text.includes("\\n")) break;
    text = text
      .replace(/\\"/g, '"')
      .replace(/\\n/g, " ")
      .replace(/\\t/g, " ")
      .replace(/\\\\/g, "\\");
  }
  const tryExtract = (obj: unknown): string | null => {
    if (!obj || typeof obj !== "object") return null;
    const o = obj as Record<string, unknown>;
    const direct = o.message ?? o.error;
    if (typeof direct === "string") return direct;
    if (direct && typeof direct === "object") {
      const nested = (direct as Record<string, unknown>).message;
      if (typeof nested === "string") return nested;
    }
    return null;
  };
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const extracted = tryExtract(JSON.parse(text.slice(start, end + 1)));
      if (extracted) text = extracted;
    } catch {
      // 保留原文
    }
  }
  text = text.replace(/\s+/g, " ").trim();
  return text.length > 320 ? `${text.slice(0, 320)}…` : text;
}

/** 生成中的会话：UI 的 saveTimeline 可能早于会话落库到达（done 事件先于 sessions.append），先暂存。 */
const activeStreams = new Set<string>();
/**
 * 「运行中被删除」的会话：回合结束时必须跳过 sessions.append —— 否则 append 会按
 * `current ?? {新会话}` 重建并写回索引，用户刚删掉的会话会带着最后一轮“复活”。
 */
const deletedSessions = new Set<string>();
/** 运行中被删除时清掉墓碑（会话 id 不复用；清掉避免集合无限增长）。 */
function takeTombstone(sessionId: string): boolean {
  return deletedSessions.delete(sessionId);
}
const stagedTimelines = new Map<string, unknown[]>();
/**
 * 外部 CLI 轮次的取消句柄：stop 时要能杀掉子进程树（它不听 ChatService 的 abort），
 * 并且**立刻**向界面交付唯一的终态，而不是等子进程/协议响应回来。
 *
 * 句柄要留到 runner 真正结算（`.finally`）才从表里删除：取消后的迟到输出靠
 * `terminal` 挡住，旧异步的收尾靠回合令牌挡住，不能误删新回合的控制器或忙碌态。
 */
interface ExternalTurnHandle {
  controller: AbortController;
  /** 已请求停止（重复 stop 仍是幂等的 stopped:true）。 */
  stopped: boolean;
  /** 本轮已交付终态（或已失效）：后续 sink 输出一律丢弃。 */
  terminal: boolean;
  /** runner 已结束并完成清理。 */
  finished: boolean;
  stop: () => void;
}
const externalAborts = new Map<string, ExternalTurnHandle>();
/** 已停止的最近回合：runner 结算清理后，重复点击停止仍回答 stopped:true，直到同一会话开始新回合。 */
const stoppedExternalTurns = new Map<string, ExternalTurnHandle>();
/** 每个会话最近开始的回合令牌：旧异步的收尾只能清理自己那一轮。 */
const currentTurnTokens = new Map<string, object>();
function abortExternalTurn(sessionId: string): boolean {
  const external = externalAborts.get(sessionId);
  if (external) {
    if (!external.terminal) {
      external.stopped = true;
      stoppedExternalTurns.set(sessionId, external);
      external.stop();
    }
    return true;
  }
  // 已终态的停止保持幂等：界面重复点击不再收到 stopped:false（那会被展示成「没有正在运行的回复」）。
  return stoppedExternalTurns.has(sessionId);
}
/**
 * 生成中的会话 → 已流出的正文累积。
 * 用于「应用退出/崩溃前」把已生成内容落盘：否则退出瞬间还在生成的那条回复会整段丢失，
 * 重启后看起来像「回复被截断」。正常结束时由 .then 落库并清除。
 */
const activePartials = new Map<string, string>();

/**
 * 退出前把仍在生成中的回复（已流出的部分）落盘。
 * 由 shutdown 流程调用；调用后清空内存记录，避免重复写入。
 */
export function flushActivePartials(save: (sessionId: string, text: string) => void): void {
  for (const [sessionId, text] of activePartials) {
    try {
      if (text.trim()) save(sessionId, `${text}\n\n（应用退出时本轮回复尚未完成，以上为已生成内容）`);
    } catch (err) {
      console.warn("[Loopsoar] 退出时保存生成中回复失败（已忽略）：", err);
    }
  }
  activePartials.clear();
}

/** 是否有会话正在生成（退出确认用：运行中退出会丢当前回合）。 */
export function hasActiveStreams(): boolean {
  return activeStreams.size > 0;
}

/** 正在生成的会话 id（渲染器崩溃自愈后用它恢复 busy 态，避免重复发送/并发流）。 */
export function activeChatStreamIds(): string[] {
  return [...activeStreams];
}

/** 启动一次流式对话（后台跑，handler 先返回 accepted）。 */
export function startStream(
  deps: ChatDeps,
  payload: {
    message: string;
    sessionId?: string;
    mode?: "build" | "plan";
    reasoningEffort?: string;
    /** 定时任务等无人值守会话：普通工具确认自动放行，敏感步骤拒绝。 */
    autonomous?: boolean;
  },
  hooks?: {
    /** 本轮正常结束（会话已落库）；定时任务据此记运行结果。 */
    onDone?: (result: { sessionId: string; finalText: string }) => void;
    /** 本轮异常中断（已尽力保存部分正文）。 */
    onError?: (result: { sessionId: string; error: string }) => void;
  },
): { accepted: boolean; sessionId: string; error?: string } {
  // 会话解析：显式 > 当前会话 > 新建会话（多会话列表）
  let sessionId = payload.sessionId ?? deps.sessions?.currentId() ?? null;
  if (!sessionId) {
    sessionId =
      deps.sessions?.newSession(null).sessionId ?? `sess-${Date.now()}`;
    deps.onSessionOpened?.(sessionId, null);
  }
  // 同一会话同时只允许一条流：并发流会覆盖 abort/steer 控制器，两轮内容交错写进同一气泡、
  // 且各自 append 一次（重启后重复）。这里在入口直接拒绝，由 UI 撤销乐观占位并提示。
  if (activeStreams.has(sessionId)) {
    return { accepted: false, sessionId, error: "该会话已有回复正在生成，请先停止或等待本轮结束" };
  }
  if (deletedSessions.has(sessionId)) {
    return { accepted: false, sessionId, error: "会话已被删除" };
  }
  // 用户规则（m09384）：只有完全没选工作区的新用户直接对话才落到「未归属工作区」；
  // 不再自动绑定默认工作区（工作区由输入框/左侧下拉选择，新建页不创建会话）。
  let assistantText = "";
  let deletedMidRun = false;
  /** 本轮自身的状态（闭包内）：旧回合的结算永远看不到、也改不了新回合的值。 */
  const state = {
    settled: false,
    terminalPushed: false,
    streamDone: false,
    outcome: null as "done" | "error" | "stopped" | null,
    hookNotified: false,
  };
  /** 每一轮只通知一次 onTurnSettled；不同轮次各有自己的 state。 */
  const notifyTurnSettled = (): void => {
    if (state.hookNotified || deletedMidRun) return;
    state.hookNotified = true;
    deps.onTurnSettled?.(sessionId);
  };
  // 在执行器装配/上锁之前取快照：getter 若同步抛错，此刻还没有占用任何会话锁。
  const externalAgent = deps.getExternalAgent?.() ?? null;
  const externalKind = externalAgent?.cliKind;
  const externalAbort = new AbortController();
  const modelInfo = deps.getModelInfo?.();
  const turnToken = {};
  currentTurnTokens.set(sessionId, turnToken);
  stoppedExternalTurns.delete(sessionId);
  activeStreams.add(sessionId);
  const isCurrentTurn = (): boolean => currentTurnTokens.get(sessionId) === turnToken;
  const releaseTurn = (): void => {
    if (!isCurrentTurn()) return;
    activeStreams.delete(sessionId);
    currentTurnTokens.delete(sessionId);
    activePartials.delete(sessionId);
  };
  // 先上锁再开跑：模型第一个工具调用到达前，网页就已经处于「Agent 操作中」状态。
  try {
    deps.onTurnStarted?.(sessionId);
  } catch (err) {
    // 开始钩子抛错时不能把刚上的锁留在表里：否则该会话永远「已有回复正在生成」。
    releaseTurn();
    throw err;
  }

  /**
   * 执行器选择：智能体配了外部 CLI 就把这一轮交给它，否则走 Loopsoar 自己的 ChatService。
   * 两条路产出同一种事件流（chat:stream:*）与同一种终态，下游（落库/呼吸灯/重放）不需要分支。
   */
  const emitTerminal = (kind: "done" | "error", payload: Record<string, unknown>): void => {
    // 调用方在入口已确认本回合仍是当前回合；releaseTurn 会先撤销令牌，这里不能再按令牌拦截。
    if (state.terminalPushed || deletedSessions.has(sessionId)) return;
    state.terminalPushed = true;
    deps.push(`chat:stream:${kind}`, { sessionId, ...payload });
  };
  const turnStartedAt = Date.now();
  /** 外部轮次的取消句柄：停止时立刻交付终态，句柄留到 runner 真正结算再从表里摘掉。 */
  let handle: ExternalTurnHandle | null = null;
  /** 内置 ChatService 的终态由它自己的 done 事件经 sink 推送；这里只记录是否已见过。 */
  const markStreamDone = (): void => {
    state.streamDone = true;
    state.terminalPushed = true;
  };

  /**
   * 本轮唯一收尾（外部轮次）：正常完成、异常、用户停止都走这里，且只生效一次。
   *
   * 旧实现停止时只 abort，再由 runner 经 sink 补 done；sink 一看到 aborted 就 return，
   * 终态永远发不出去；abortExternalTurn 还先删了控制器，第二次 stop 变成 stopped:false。
   * 现在停止**同步**完成：释放本回合的锁与令牌、立刻交付 aborted done、落库已流出的正文；
   * 子进程/ACP 的迟到输出与迟到结算都被 `state.settled`、`handle.terminal` 与令牌挡住。
   */
  const finishExternal = (outcome: "done" | "error" | "stopped", detail?: { error?: string }): void => {
    if (!externalKind || !handle || state.settled || !isCurrentTurn()) return;
    state.settled = true;
    state.outcome = outcome;
    handle.terminal = true;
    const finalText = assistantText;
    releaseTurn();
    // 会话已被删除时跳过落库（墓碑决定），否则完成/停止/异常都保存本轮已产出的正文。
    if (takeTombstone(sessionId)) {
      deletedMidRun = true;
    } else {
      if (outcome === "error") {
        if (finalText.trim()) {
          try {
            deps.sessions?.append(sessionId, payload.message, `${finalText}\n\n（本轮异常中断：${detail?.error ?? "外部 CLI 执行失败"}）`, modelInfo);
          } catch (appendErr) {
            console.warn("[Loopsoar] 异常中断时保存部分回复失败（已忽略）：", appendErr);
          }
        }
      } else {
        try {
          deps.sessions?.append(sessionId, payload.message, finalText, modelInfo);
        } catch (appendErr) {
          console.warn("[Loopsoar] 收尾时保存回复失败（已忽略）：", appendErr);
        }
      }
    }
    const status = outcome === "done" ? "done" : outcome === "stopped" ? "aborted" : "error";
    const reason = outcome === "done" ? `${externalKind} 完成本轮` : outcome === "stopped" ? "用户已停止" : (detail?.error ?? "外部 CLI 执行失败");
    const usage = { rounds: 1, toolCalls: 0, totalTokens: 0, wallClockMs: Date.now() - turnStartedAt };
    emitTerminal("done", {
      content: JSON.stringify({ status, reason, finalText, usage }),
      meta: { type: "done" },
    });
    if (outcome !== "error") {
      // 停止也视为本轮已结算：定时任务等调用方要释放运行态，不能一直挂在 running。
      try { hooks?.onDone?.({ sessionId, finalText }); } catch (hookErr) { console.warn("[Loopsoar] onDone 回调失败（已忽略）：", hookErr); }
    } else if (outcome === "error") {
      try { hooks?.onError?.({ sessionId, error: reason }); } catch (hookErr) { console.warn("[Loopsoar] onError 回调失败（已忽略）：", hookErr); }
    }
    // 停止同样要解锁「接管锁」；只通知一次（由 state.settled 保证）。
    notifyTurnSettled();
  };
  if (externalKind) {
    handle = {
      controller: externalAbort,
      stopped: false,
      terminal: false,
      finished: false,
      stop: () => {
        if (state.settled) return;
        handle!.stopped = true;
        handle!.terminal = true;
        try { externalAbort.abort(); } catch { /* 已中止 */ }
        finishExternal("stopped");
      },
    };
    externalAborts.set(sessionId, handle);
  }

  let turn: Promise<{ finalText?: string; status?: string; reason?: string }>;
  /** 同步异常（执行器装配即抛错等）：释放本轮锁/句柄，并把失败交付给界面与钩子。 */
  const failSetup = (err: unknown): void => {
    const reason = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
    if (externalKind) {
      if (handle) handle.finished = true;
      if (handle && externalAborts.get(sessionId) === handle) externalAborts.delete(sessionId);
      if (handle && !state.settled) {
        finishExternal("error", { error: reason });
        return;
      }
      releaseTurn();
      return;
    }
    releaseTurn();
    stagedTimelines.delete(sessionId);
    if (!state.terminalPushed) {
      state.terminalPushed = true;
      deps.push("chat:stream:error", { sessionId, content: reason, message: reason });
    }
    try { hooks?.onError?.({ sessionId, error: reason }); } catch { /* 回调失败不影响解锁 */ }
    notifyTurnSettled();
  };
  try {
    turn = externalKind
      ? runExternalTurn({
          agent: externalAgent as NonNullable<typeof externalAgent>,
          prompt: payload.message,
          cwd: deps.resolveCwd?.(sessionId) ?? process.cwd(),
          ...(payload.reasoningEffort ? { reasoningEffort: payload.reasoningEffort } : {}),
          ...(deps.getExternalSession?.(sessionId) ? { resumeSessionId: deps.getExternalSession?.(sessionId) as string } : {}),
          ...(deps.getSessionHistory ? { history: deps.getSessionHistory(sessionId) } : {}),
          ...(deps.externalTimeoutMs !== undefined ? { timeoutMs: deps.externalTimeoutMs } : {}),
          signal: externalAbort.signal,
          // ACP 可能在 session/new 成功后立刻被用户停止：会话 id 要当场记下（仍属于本轮、未终态），
          // 这样下一轮仍能 session/load 续上；不能等到 runner 的最终结果回来才写。
          onSessionId: (externalSessionId) => {
            if (!handle || handle.terminal || state.settled || !isCurrentTurn() || deletedSessions.has(sessionId)) return;
            deps.setExternalSession?.(sessionId, externalSessionId);
          },
          sink: (item) => {
            // 只丢弃「本轮已终态」之后的输出；终态本身由 finishExternal 交付，不依赖这里放行。
            // 旧回合的迟到输出即便换了新回合，也因句柄/令牌不同而被挡住，绝不写进新回合。
            if (!handle || handle.terminal || state.settled || !isCurrentTurn() || deletedSessions.has(sessionId)) return;
            const type = String(item.meta?.type ?? "chunk");
            if (type === "chunk") {
              assistantText += item.content;
              activePartials.set(sessionId, assistantText);
            }
            if (type === "done") return;
            const content = type === "error" ? sanitizeErrorMessage(item.content) : item.content;
            deps.push(`chat:stream:${type}`, { sessionId, content, meta: item.meta });
          },
        }).then(async ({ result, sessionId: externalSessionId }) => {
          const h = handle;
          if (h) h.finished = true;
          if (!isCurrentTurn()) return result;
          // 取消/终态后迟到的外部会话 id 不再写回：旧回合不能改写用户已看到并停止的状态
          // （ACP 的会话 id 已在 onSessionId 回调里及时保存）。
          if (externalSessionId && !h?.stopped && !state.settled) {
            deps.setExternalSession?.(sessionId, externalSessionId);
          }
          // 正常走完时由 runner 的结果补上终态；已经停止/已终态时 finishExternal 是空操作。
          if (!state.settled) {
            if (result.finalText) assistantText = result.finalText;
            finishExternal(result.status === "done" ? "done" : result.status === "aborted" ? "stopped" : "error", { error: result.reason });
          }
          if (state.outcome === "done") await runPostCapture(assistantText);
          return result;
        })
      : deps.chatService
        .stream({ message: payload.message, sessionId, mode: payload.mode, reasoningEffort: payload.reasoningEffort, autonomous: payload.autonomous }, (item) => {
          const type = String(item.meta?.type ?? "chunk");
          if (type === "chunk") {
            assistantText += item.content;
            // 记录已流出正文（退出/崩溃时落盘的来源；正常结束会清除）
            activePartials.set(sessionId, assistantText);
          }
          if (type === "steer") {
            // 引导注入回执：走专用事件（不进 chat:stream:* 通用流），UI 撤待发卡并折进思考历程
            let parsed: { items?: { id?: string; text?: string; kind?: string; fromName?: string }[] } = {};
            try {
              parsed = JSON.parse(item.content) as typeof parsed;
            } catch {
              parsed = {};
            }
            const items = Array.isArray(parsed.items)
              ? parsed.items.filter(
                  (it): it is { id: string; text: string; kind?: string; fromName?: string } =>
                    Boolean(it) && typeof it.id === "string" && typeof it.text === "string",
                )
              : [];
            deps.push("chat:steer:applied", { sessionId, items });
            return;
          }
          if (type === "done") markStreamDone();
          const content = type === "error" ? sanitizeErrorMessage(item.content) : item.content;
          deps.push(`chat:stream:${type}`, {
            sessionId,
            content,
            meta: item.meta,
          });
        });
  } catch (err) {
    failSetup(err);
    return { accepted: false, sessionId, error: sanitizeErrorMessage(err instanceof Error ? err.message : String(err)) };
  }

  /**
   * 收尾链必须挂在 **turn** 上，不能写在三元表达式的 else 分支里。
   *
   * 这里曾经是：`const turn = externalKind ? runExternalTurn(...) : deps.chatService.stream(...).then(...)`，
   * 由于运算符优先级，`.then/.catch/.finally` 全部只属于 else 分支 —— 外部 CLI 那一轮因此
   * **永远不执行收尾**：activeStreams 不解锁（界面永久「正在输出」）、没有 done 事件、
   * 会话不落库、停止键看起来完全失灵。症状像三个独立 bug，其实是一条链没挂上。
   */
  /** 本轮正常落定后的后台整理（记忆抽取、规则候选）；不参与终态与解锁。 */
  const runPostCapture = async (finalText: string): Promise<void> => {
    if (deletedMidRun || deletedSessions.has(sessionId)) return;
    // 记忆自动汇总：抽取候选 → 五门治理 → 落盘（失败不阻断对话）
    if (deps.memory && (deps.shouldAutoCapture?.() ?? true) && finalText.trim()) {
      try {
        const captured = await deps.memory.captureFromTurn({
          userMessage: payload.message,
          assistantReply: finalText,
          sessionId,
          workspaceId: deps.sessions?.get(sessionId)?.workspaceId ?? undefined,
        });
        if (captured.added || captured.merged || captured.deduped) {
          deps.push("memory:updated", {
            action: "capture",
            ...captured,
            total: deps.memory.stats().total,
          });
        }
      } catch (err) {
        console.warn("[Loopsoar] 记忆汇总失败（已忽略）：", err);
      }
    }
    // 规则候选：只识别「必须/只能/不要…」这类硬约束，等用户采纳后才写 AGENTS.md。
    if (deps.ruleLearning) {
      try {
        const learned = await deps.ruleLearning.observe({
          sessionId,
          workspaceId: deps.sessions?.get(sessionId)?.workspaceId ?? undefined,
          message: payload.message,
        });
        if (learned.added > 0 || learned.repeated > 0) {
          deps.push("rules:updated", { action: "observed", ...learned });
        }
      } catch (err) {
        console.warn("[Loopsoar] 规则候选识别失败（已忽略）：", err);
      }
    }
  };

  turn
    .then(async (result) => {
      if (externalKind) return; // 外部轮次的终态/落库/回调/整理都已在上面完成
      if (!isCurrentTurn()) return; // 旧回合迟到的成功：新回合已接管该会话，不能清它的锁或写它的记录
      const finalText = result.finalText || assistantText;
      activePartials.delete(sessionId);
      activeStreams.delete(sessionId);
      const stagedTimeline = stagedTimelines.get(sessionId);
      stagedTimelines.delete(sessionId);
      // 会话在生成期间被用户删除：不要 append（否则会话会被重建并“复活”）。
      if (takeTombstone(sessionId)) {
        deletedMidRun = true;
        return;
      }
      // 会话持久化（恢复上次会话的数据来源）
      deps.sessions?.append(sessionId, payload.message, finalText, modelInfo);
      // 时间线回填：done 事件先于 append 到达，UI 的 saveTimeline 可能先落进暂存区；
      // 这里（append 之后）再挂到刚追加的助手消息上，否则会错误覆盖上一条助手消息的时间线。
      if (stagedTimeline && stagedTimeline.length > 0) {
        deps.sessions?.attachTimeline(sessionId, stagedTimeline);
      }
      // 先通知调用方「本轮已落库」，再做记忆汇总等后台工作：定时任务不应等记忆抽取。
      try {
        hooks?.onDone?.({ sessionId, finalText });
      } catch (hookErr) {
        console.warn("[Loopsoar] onDone 回调失败（已忽略）：", hookErr);
      }
      await runPostCapture(finalText);
    })
    .catch((err: unknown) => {
      if (!isCurrentTurn()) return;
      if (externalKind) {
        if (handle) handle.finished = true;
        // 已终态（停止/完成）之后的 runner 拒绝不是新错误：绝不再补第二个 done 或 error。
        if (!state.settled) {
          const cleaned = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
          finishExternal("error", { error: cleaned });
        }
        return;
      }
      activeStreams.delete(sessionId);
      stagedTimelines.delete(sessionId);
      activePartials.delete(sessionId);
      if (takeTombstone(sessionId)) {
        deletedMidRun = true;
        return;
      }
      const cleaned = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
      // 异常中断也要把已经流式产出的正文落库：否则重启后这段内容凭空消失，
      // 用户看到的就是「回复被截断/丢了尾巴」（m02515 截断根除）。没有产出正文时保持原样。
      if (assistantText.trim()) {
        try {
          deps.sessions?.append(sessionId, payload.message, `${assistantText}\n\n（本轮异常中断：${cleaned}）`, modelInfo);
        } catch (appendErr) {
          console.warn("[Loopsoar] 异常中断时保存部分回复失败（已忽略）：", appendErr);
        }
      }
      // ChatService 的 stream 若以 reject 结束（没经 done 事件），这里补唯一 error；已见过 done 就不再重复。
      if (!state.streamDone) {
        state.terminalPushed = true;
        deps.push("chat:stream:error", { sessionId, content: cleaned, message: cleaned });
      }
      try {
        hooks?.onError?.({ sessionId, error: cleaned });
      } catch (hookErr) {
        console.warn("[Loopsoar] onError 回调失败（已忽略）：", hookErr);
      }
      notifyTurnSettled();
    })
    .finally(() => {
      // 正常结束 / 异常 / 用户停止都会走到这里：解锁绝不能只挂在成功分支上。
      // 只清理本回合自己的控制器/锁：旧异步绝不能删掉新回合的句柄或忙碌态。
      if (externalKind && handle) {
        handle.finished = true;
        if (externalAborts.get(sessionId) === handle) externalAborts.delete(sessionId);
      }
      if (!isCurrentTurn()) return;
      if (externalKind) {
        // 句柄已在上方按身份清理（表里的若已是新回合句柄则不动它）。
        if (deletedSessions.has(sessionId)) {
          takeTombstone(sessionId);
          deletedMidRun = true;
        }
        releaseTurn();
        return;
      }
      activeStreams.delete(sessionId);
      activePartials.delete(sessionId);
      // 内置轮次若以非 reject 方式返回却没有 done（例如服务未走事件收尾），这里兜底交付唯一终态。
      if (!state.terminalPushed && !deletedSessions.has(sessionId)) {
        state.terminalPushed = true;
        deps.push("chat:stream:done", { sessionId, content: JSON.stringify({ status: "done", reason: "完成", usage: {} }), meta: { type: "done" } });
      }
      if (deletedSessions.has(sessionId)) {
        takeTombstone(sessionId);
        deletedMidRun = true;
      }
      // 外部轮次已在 finishExternal 里通知过；内置轮次在此解锁钩子。
      notifyTurnSettled();
    });
  return { accepted: true, sessionId };
}

export function registerChatDomain(deps: ChatDeps): ChatDeps {
  handleTrusted(deps, "chat:stream", (payload) =>
    startStream(deps, payload as { message: string; sessionId?: string; mode?: "build" | "plan" }),
  );

  handleTrusted(deps, "chat:steer", (payload) => {
    const p = payload as { message: string; sessionId?: string; steerId?: string };
    return deps.chatService.steer(p.sessionId ?? undefined, p.message, p.steerId);
  });

  // 撤销尚未注入的引导（待发卡的修改/撤销删除动作）
  handleTrusted(deps, "chat:steerCancel", (payload) => {
    const p = payload as { steerId: string; sessionId?: string };
    return { cancelled: deps.chatService.steerCancel(p.sessionId ?? undefined, p.steerId) };
  });

  handleTrusted(deps, "chat:saveTimeline", (payload) => {
    const p = payload as { sessionId?: string; timeline?: unknown[] };
    const timeline = Array.isArray(p.timeline) ? p.timeline : [];
    // done 事件先于会话落库到达：本轮流仍在跑（append 未完成）时先暂存，
    // 由 startStream 在 append 之后挂到新助手消息上；否则立即挂到已有会话的最后一条助手消息。
    if (p.sessionId && activeStreams.has(p.sessionId)) {
      stagedTimelines.set(p.sessionId, timeline);
      return { ok: true };
    }
    const ok = deps.sessions?.attachTimeline(p.sessionId ?? null, timeline) ?? false;
    return { ok };
  });

  handleTrusted(deps, "chat:rollback", (payload) => {
    const p = payload as { keepCount: number; sessionId?: string };
    const session = deps.sessions?.truncate(p.sessionId ?? null, p.keepCount) ?? null;
    return { ok: session !== null, session };
  });

  handleTrusted(deps, "chat:restoreFiles", async (payload) => {
    const p = payload as { checkpointId: string; sessionId?: string };
    const sessionId = p.sessionId ?? deps.sessions?.currentId() ?? "";
    if (!sessionId || !deps.restoreFiles) {
      return { ok: false, restored: 0, deleted: 0, error: "当前会话不支持恢复文件改动" };
    }
    if (activeStreams.has(sessionId)) {
      return { ok: false, restored: 0, deleted: 0, error: "本轮仍在运行，请结束后再撤销" };
    }
    try {
      const result = await deps.restoreFiles(sessionId, p.checkpointId);
      return {
        ok: result.errors.length === 0 && result.restored + result.deleted > 0,
        checkpointId: result.checkpointId,
        restored: result.restored,
        deleted: result.deleted,
        ...(result.errors.length > 0 ? { error: result.errors.join("；") } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        restored: 0,
        deleted: 0,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  handleTrusted(deps, "chat:renameSession", (payload) => {
    const p = payload as { sessionId: string; title: string };
    const ok = deps.sessions?.renameSession(p.sessionId, p.title) ?? false;
    return { ok, sessions: deps.sessions?.list() ?? [] };
  });

  handleTrusted(deps, "chat:forkSession", async (payload) => {
    const p = payload as { sessionId?: string; keepCount: number; title?: string };
    const sourceId = p.sessionId ?? deps.sessions?.currentId() ?? null;
    if (!sourceId) return { ok: false, session: null, sessions: deps.sessions?.list() ?? [], currentId: null };
    const session = deps.sessions?.fork(sourceId, p.keepCount, p.title) ?? null;
    // 分支会话同样走「打开会话」链路：切工作区/浏览器组，但不继承旧会话的标签页。
    if (session?.sessionId) await deps.onSessionOpened?.(session.sessionId);
    return {
      ok: session !== null,
      session,
      sessions: deps.sessions?.list() ?? [],
      currentId: session?.sessionId ?? null,
    };
  });

  handleTrusted(deps, "chat:stop", (payload) => {
    const p = payload as { sessionId: string };
    // 外部 CLI 轮次不走 ChatService：直接 abort 它的控制器（runner 里会杀进程树）。
    if (abortExternalTurn(p.sessionId)) return { stopped: true };
    // 只调用 stop：ChatService 的 stream 收尾会 emit 唯一的 done（aborted）。
    // 这里若再手工 push done，UI 会收到两次 done，表现为「看起来结束了但实际还在跑」。
    const stopped = deps.chatService.stop(p.sessionId);
    return { stopped };
  });

  // 暂停/恢复：缺省会话 = 壳层当前会话（输入区控制条无需自己查会话 id）。
  handleTrusted(deps, "chat:pause", (payload) => {
    const p = payload as { sessionId?: string };
    const sessionId = p.sessionId ?? deps.sessions?.currentId() ?? "";
    if (!sessionId) return { paused: false, error: "没有可暂停的活动会话" };
    const paused = deps.chatService.pause(sessionId);
    if (paused) deps.push("chat:pauseState", { sessionId, paused: true });
    return { paused, sessionId };
  });

  handleTrusted(deps, "chat:resume", (payload) => {
    const p = payload as { sessionId?: string; change?: string };
    const sessionId = p.sessionId ?? deps.sessions?.currentId() ?? "";
    if (!sessionId) return { resumed: false, error: "没有可恢复的活动会话" };
    const change = p.change?.trim();
    // 先投递改动，再放行：下一次轮次边界 drain 时模型已能拿到新约束。
    let steer: { accepted: boolean; reason?: string } | null = null;
    if (change) {
      steer = deps.chatService.steer(sessionId, `【暂停期间用户修改】\n${change}`, undefined);
      // 投递失败（运行已结束/队列满）不能假装恢复成功：保持暂停态让用户重试或终止。
      if (!steer.accepted) {
        return {
          resumed: false,
          sessionId,
          error: steer.reason === "full" ? "改动队列已满，请先取消一条待发指令" : "改动未能注入（运行可能已结束），请重试",
          steer,
        };
      }
    }
    const resumed = deps.chatService.resume(sessionId);
    if (resumed) deps.push("chat:pauseState", { sessionId, paused: false });
    return { resumed, sessionId, steer };
  });

  // 挂起确认清单：新窗口/移动端接入时先拉一次，把"还没答的确认"补回界面。
  handleTrusted(deps, "perm:pending", () => ({
    pending: deps.chatService.pendingPermissions?.() ?? [],
  }));

  handleTrusted(deps, "perm:respond", (payload) => {
    const p = payload as {
      requestId: string;
      choice: "allow-once" | "allow-session" | "deny";
    };
    const received = deps.chatService.resolvePermission(p.requestId, p.choice);
    return { received };
  });

  // 历史会话（恢复上次会话；UI 启动时读取）
  handleTrusted(deps, "chat:history", () => {
    const session = deps.sessions?.load() ?? null;
    return { session };
  });

  // ── 多会话管理 ──
  handleTrusted(deps, "chat:sessions", () => ({
    sessions: deps.sessions?.list() ?? [],
    currentId: deps.sessions?.currentId() ?? null,
  }));

  handleTrusted(deps, "chat:newSession", async (payload) => {
    const p = (payload ?? {}) as { workspaceId?: string | null };
    // undefined = 旧行为（当前活动工作区）；null = 暂不归属，等首次对话自动落默认工作区。
    const workspaceId = p.workspaceId === undefined ? deps.getActiveWorkspaceId?.() ?? null : p.workspaceId;
    const session = deps.sessions?.newSession(workspaceId) ?? null;
    if (session?.sessionId) await deps.onSessionOpened?.(session.sessionId, workspaceId);
    return { session, sessions: deps.sessions?.list() ?? [], currentId: session?.sessionId ?? null };
  });

  handleTrusted(deps, "chat:switchSession", async (payload) => {
    const p = payload as { sessionId: string };
    const ok = deps.sessions?.switchTo(p.sessionId) ?? false;
    if (ok) await deps.onSessionOpened?.(p.sessionId);
    return { ok, session: ok ? deps.sessions?.load() ?? null : null };
  });

  // 会话级「浏览器控制」开关（功能1）：落到会话文件 + 索引；下一轮 stream 起工具面生效。
  // 关闭时 browser_* 既不进 toolSchemas（模型看不见）也过不了执行闸（见 main/index.ts 装配）。
  handleTrusted(deps, "chat:setBrowserControl", (payload) => {
    const p = payload as { sessionId: string; enabled: boolean };
    const ok = deps.sessions?.setBrowserControl(p.sessionId, p.enabled) ?? false;
    return { ok };
  });

  handleTrusted(deps, "chat:deleteSession", async (payload) => {
    const p = payload as { sessionId: string };
    // 先停止运行中的回合，并登记墓碑：否则回合结束时的 append 会把刚删除的会话写回来。
    const stoppedExternal = abortExternalTurn(p.sessionId);
    const stoppedBuiltin = deps.chatService.stop(p.sessionId);
    if (stoppedExternal || stoppedBuiltin) deletedSessions.add(p.sessionId);
    if (deps.sessions?.get(p.sessionId)) await deps.onSessionDeleting?.(p.sessionId);
    const removed = deps.sessions?.remove(p.sessionId) ?? false;
    if (removed) await deps.onSessionDeleted?.(p.sessionId, deps.sessions?.currentId() ?? null);
    return { removed, sessions: deps.sessions?.list() ?? [], currentId: deps.sessions?.currentId() ?? null };
  });
  return deps;
}
