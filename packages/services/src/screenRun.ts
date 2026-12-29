import type { LlmChunk, LlmClient } from "loopsoar-core/llm";
import {
  CommandStream,
  type CommandStreamOptions,
  type Outcome,
  type ScreenCommand,
  type Stamp,
} from "loopsoar-core/screen";
import {
  buildScreenPlanRequest,
  buildScreenReviewRequest,
} from "./screenPlanner.js";
import {
  compactScreenProgress,
  emitScreenProgress,
  screenProgressText,
  shouldBreakScreenLoop,
  type ScreenRunPhase,
  type ScreenRunProgress,
  type ScreenProgressMemory,
} from "./screenProgress.js";
export type { ScreenRunPhase, ScreenRunProgress } from "./screenProgress.js";

export interface ScreenObservation {
  readonly stamp: Stamp;
  /** 宿主生成的脱敏语义摘要；禁止放原始 value、密码或整页正文。 */
  readonly summary: string;
  readonly image?: {
    readonly mime: string;
    readonly base64: string;
    readonly width?: number;
    readonly height?: number;
  };
}

export interface ScreenVerification {
  /** 采样开始时刻（与 ScreenRun 同一单调时钟源）。 */
  readonly started: number;
  readonly matches: boolean;
  readonly proven: boolean;
  readonly usage?: {
    readonly totalTokens: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
}

export interface ScreenRunHost {
  observe(signal: AbortSignal): Promise<ScreenObservation>;
  commandOptions(stamp: Stamp): CommandStreamOptions;
  /** 宿主把 ref 归一到当前目标语义后的动作签名；不得包含 observation/frame。 */
  commandSignature?(command: ScreenCommand): string;
  dispatch(stamp: Stamp, command: ScreenCommand, signal: AbortSignal): Promise<Outcome>;
  verify(
    stamp: Stamp,
    outcome: Outcome,
    after: number,
    signal: AbortSignal,
  ): Promise<ScreenVerification>;
}

export interface ScreenRunOptions {
  readonly runId: string;
  readonly sessionId: string;
  readonly llm: LlmClient;
  readonly host: ScreenRunHost;
  readonly maxActions?: number;
  readonly maxDecisions?: number;
  readonly maxWallMs?: number;
  readonly maxLoopReviews?: number;
  readonly progressBudgetChars?: number;
  readonly now?: () => number;
  readonly onProgress?: (event: ScreenRunProgress) => void;
}

export interface ScreenRunResult {
  readonly status: "done" | "unverified" | "blocked" | "aborted" | "budget" | "error";
  readonly reason: string;
  readonly actions: number;
  readonly decisions: number;
  readonly usage: {
    readonly totalTokens: number;
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
}

/** 验收必须使用派发完成后才开始的采样，并且语义与证据同时证明。 */
export function feedback(
  after: number,
  started: number,
  matches: boolean,
  proven: boolean,
): "verified" | "delivered_unverified" {
  return started > after && matches && proven ? "verified" : "delivered_unverified";
}

const DEFAULT_MAX_ACTIONS = 36;
const DEFAULT_MAX_DECISIONS = 90;
const DEFAULT_MAX_WALL_MS = 10 * 60 * 1000;
const DEFAULT_MAX_LOOP_REVIEWS = 2;
const DEFAULT_PROGRESS_BUDGET_CHARS = 2_400;

function targetName(target: unknown): string {
  const value = target as { ref?: unknown; x?: unknown; y?: unknown } | null;
  if (value && typeof value.ref === "string") return value.ref;
  if (value && Number.isFinite(value.x) && Number.isFinite(value.y)) return `${value.x},${value.y}`;
  return "未知目标";
}

function commandSummary(command: ScreenCommand): string {
  switch (command.op) {
    case "type":
      return `type:${command.mode}:${Array.from(command.text).length}字符`;
    case "say":
      return "say";
    case "navigate": {
      try {
        const url = new URL(command.url);
        return `navigate:${url.origin}${url.pathname}`.slice(0, 140);
      } catch {
        return "navigate:invalid";
      }
    }
    case "drag":
      return `drag:${targetName(command.from)}→${targetName(command.to)}`;
    case "press":
      return `press:${command.keys.join("+")}`;
    case "scroll":
      return `scroll:${command.dx},${command.dy}`;
    case "select":
      return `select:${targetName(command.target)}`;
    case "done":
      return "done";
    default: {
      const value = command as ScreenCommand & { target?: unknown };
      return value.target === undefined
        ? command.op
        : `${command.op}:${targetName(value.target)}`;
    }
  }
}

function fallbackSignature(command: ScreenCommand): string {
  return JSON.stringify(command, (key, value) => (key === "ref" ? "<ref>" : value));
}

function observeErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const head = message.split(":", 1)[0]?.trim() ?? "";
  return /^[A-Z][A-Z0-9_]{2,39}$/.test(head) ? head : "OBSERVE_FAILED";
}

const BLOCKING_OUTCOME_CODES = new Set([
  "APPROVAL_DENIED",
  "PERMISSION_DENIED",
  "BROWSER_CONTROL_OFF",
  "NO_LOCAL_CONTROL",
  "POLICY_SOURCE_ERROR",
  "GRANT_LEDGER_ERROR",
  "STALE_RUN",
  "TARGET_MOVED",
  "TARGET_AMBIGUOUS",
  "TARGET_OCCLUDED",
  "STALE_REF",
  "DUPLICATE_ACTION",
  "POLICY_CHANGED",
  "FOCUS_UNKNOWN",
  "TARGET_DISABLED",
  "NOT_EDITABLE",
  "PASSWORD_FIELD",
  "WINDOW_NOT_FOREGROUND",
  "WINDOW_NOT_HIT",
  "WINDOW_CHANGED",
  "STALE_SESSION",
  "TARGET_UNAVAILABLE",
  "APPROVAL_NOT_CONSUMED",
]);

const OBSERVATION_END_OPS = new Set<ScreenCommand["op"]>(["inspect", "crop", "wait"]);

/**
 * 屏幕运行协调器：一次观察 → 一条命令 → 一次执行 → 新观察验收。
 * 模型和宿主只通过结构化端口交互；模型永远拿不到直接输入或通用脚本接口。
 */
export class ScreenRun {
  private readonly now: () => number;
  private readonly maxActions: number;
  private readonly maxDecisions: number;
  private readonly maxWallMs: number;
  private readonly maxLoopReviews: number;
  private readonly progressBudgetChars: number;
  private latestObservation: ScreenObservation | null = null;
  private actions = 0;
  private decisions = 0;
  private loopReviews = 0;
  private totalTokens = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private subgoal: string | null = null;
  private noProgressSignatures: string[] = [];
  private memory: ScreenProgressMemory = {
    constraints: [],
    verified: [],
    pending: [],
    recent: [],
  };

  constructor(private readonly options: ScreenRunOptions) {
    this.now = options.now ?? (() => performance.now());
    this.maxActions = Math.max(1, Math.floor(options.maxActions ?? DEFAULT_MAX_ACTIONS));
    this.maxDecisions = Math.max(1, Math.floor(options.maxDecisions ?? DEFAULT_MAX_DECISIONS));
    this.maxWallMs = Math.max(1, Math.floor(options.maxWallMs ?? DEFAULT_MAX_WALL_MS));
    this.maxLoopReviews = Math.max(0, Math.floor(options.maxLoopReviews ?? DEFAULT_MAX_LOOP_REVIEWS));
    this.progressBudgetChars = Math.max(
      120,
      Math.floor(options.progressBudgetChars ?? DEFAULT_PROGRESS_BUDGET_CHARS),
    );
  }

  async observe(signal: AbortSignal): Promise<ScreenObservation> {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const observation = await this.options.host.observe(signal);
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    this.latestObservation = observation;
    this.progress({ phase: "observing", decisions: this.decisions, actions: this.actions });
    return observation;
  }

  plan(stamp: Stamp, signal: AbortSignal): AsyncIterable<LlmChunk> {
    const observation = this.latestObservation;
    if (!observation || observation.stamp.frame !== stamp.frame) {
      throw new Error("OBSERVATION_MISSING");
    }
    const commandOptions = this.options.host.commandOptions(stamp);
    return this.options.llm.invoke(buildScreenPlanRequest({
      goal: this.goal ?? "",
      observation,
      commandOptions,
      signal,
      progress: screenProgressText(compactScreenProgress(this.memory, this.progressBudgetChars)),
      ...(this.subgoal ? { hint: this.subgoal } : {}),
    }));
  }

  dispatch(
    stamp: Stamp,
    command: ScreenCommand,
    signal: AbortSignal,
  ): Promise<Outcome> {
    this.progress({ phase: "dispatching", decisions: this.decisions, actions: this.actions + 1 });
    return this.options.host.dispatch(stamp, command, signal);
  }

  async verify(
    stamp: Stamp,
    outcome: Outcome,
    after: number,
    signal: AbortSignal,
  ): Promise<Outcome> {
    this.progress({
      phase: "verifying",
      decisions: this.decisions,
      actions: this.actions,
      delivery: outcome.delivery,
      code: outcome.code,
    });
    const check = await this.options.host.verify(stamp, outcome, after, signal);
    if (check.usage) {
      this.totalTokens += Math.max(0, check.usage.totalTokens || 0);
      this.inputTokens += Math.max(0, check.usage.inputTokens || 0);
      this.outputTokens += Math.max(0, check.usage.outputTokens || 0);
    }
    const verdict = feedback(after, check.started, check.matches, check.proven);
    if (verdict === "verified") {
      return {
        ...outcome,
        delivery: "verified",
        code: "VERIFIED",
        evidence: [...outcome.evidence, "verify:new-sample"],
      };
    }
    return {
      ...outcome,
      delivery: outcome.delivery === "partial_unknown" ? "partial_unknown" : "delivered_unverified",
      code: outcome.code === "DONE_REQUESTED" ? "DONE_UNVERIFIED" : outcome.code,
      evidence: [...outcome.evidence, "verify:unproven"],
    };
  }

  private goal: string | null = null;

  async run(goal: string, signal: AbortSignal = new AbortController().signal): Promise<ScreenRunResult> {
    this.goal = goal;
    this.memory = {
      constraints: [goal],
      verified: [],
      pending: [],
      recent: [],
    };
    const startedAt = this.now();
    if (signal.aborted) return this.result("aborted", "ABORTED");

    while (true) {
      if (signal.aborted) return this.result("aborted", "ABORTED");
      if (this.decisions >= this.maxDecisions || this.actions >= this.maxActions) {
        return this.result("budget", "BUDGET_EXCEEDED");
      }
      if (this.now() - startedAt >= this.maxWallMs) {
        return this.result("budget", "WALL_CLOCK_BUDGET");
      }

      let observation: ScreenObservation;
      try {
        observation = await this.observe(signal);
      } catch (error) {
        return signal.aborted
          ? this.result("aborted", "ABORTED")
          : this.result("error", observeErrorCode(error));
      }

      const generation = new AbortController();
      const relayAbort = (): void => generation.abort();
      signal.addEventListener("abort", relayAbort, { once: true });
      const commandOptions = this.options.host.commandOptions(observation.stamp);
      const commandStream = new CommandStream(commandOptions);
      let iterator: AsyncIterator<LlmChunk>;
      try {
        iterator = this.plan(observation.stamp, generation.signal)[Symbol.asyncIterator]();
      } catch {
        signal.removeEventListener("abort", relayAbort);
        return this.result("error", "OBSERVATION_MISSING");
      }
      this.decisions += 1;
      this.progress({ phase: "planning", decisions: this.decisions, actions: this.actions });

      let command: ScreenCommand | undefined;
      let commandSig: string | undefined;
      let loopSuspected = false;
      let dispatchPromise: Promise<Outcome> | undefined;
      let streamFailure: string | null = null;

      try {
        while (true) {
          const next = await iterator.next();
          if (signal.aborted) return this.result("aborted", "ABORTED");
          if (next.done) {
            commandStream.close();
            break;
          }
          const chunk = next.value;
          if (chunk.kind === "text") {
            commandStream.feed(chunk.text);
            if (commandStream.error) {
              streamFailure = commandStream.error;
              generation.abort();
              break;
            }
            if (commandStream.command) {
              if (!commandStream.reserve() || !commandStream.spend()) {
                streamFailure = "ACTION_CONSUME_FAILED";
                break;
              }
              command = commandStream.command;
              commandSig = this.options.host.commandSignature?.(command) ?? fallbackSignature(command);
              loopSuspected =
                command.op !== "done" &&
                shouldBreakScreenLoop([...this.noProgressSignatures, commandSig]);
              if (!loopSuspected) {
                dispatchPromise = command.op === "done"
                  ? Promise.resolve({
                      delivery: "not_sent",
                      code: "DONE_REQUESTED",
                      evidence: ["command:done"],
                    })
                  : this.dispatch(observation.stamp, command, signal);
              }
              // 已保留首个完整动作：取消生成本身，但 dispatchPromise 独立继续。
              generation.abort();
              void Promise.resolve(iterator.return?.()).catch(() => undefined);
              break;
            }
          } else if (chunk.kind === "usage") {
            this.addUsage(chunk);
          } else if (chunk.kind === "reasoning") {
            // 推理原文不进入结果、状态或命令解析。
          } else if (chunk.kind === "tool_call") {
            streamFailure = "MODEL_TOOL_CALL";
            generation.abort();
            break;
          } else if (chunk.kind === "error") {
            streamFailure = chunk.message.startsWith("SCREEN_")
              ? chunk.message
              : "MODEL_ERROR";
            generation.abort();
            break;
          } else if (chunk.kind === "done") {
            commandStream.close();
            break;
          }
        }
      } catch {
        if (signal.aborted) return this.result("aborted", "ABORTED");
        if (!command) streamFailure = "MODEL_STREAM_FAILED";
      } finally {
        signal.removeEventListener("abort", relayAbort);
      }

      if (!command) {
        return this.result("error", streamFailure ?? "NO_COMMAND");
      }

      if (loopSuspected) {
        const reviewed = await this.reviewLoop(
          observation,
          commandSummary(command),
          signal,
        );
        if (!reviewed.ok) return this.result(reviewed.status, reviewed.reason);
        continue;
      }

      let outcome: Outcome;
      try {
        outcome = await dispatchPromise!;
      } catch {
        outcome = { delivery: "partial_unknown", code: "DISPATCH_THREW", evidence: [] };
      }
      if (command.op !== "done") this.actions += 1;
      if (signal.aborted) return this.result("aborted", "ABORTED");

      if (outcome.delivery !== "not_sent" && OBSERVATION_END_OPS.has(command.op)) {
        const summary = commandSummary(command);
        this.memory = {
          constraints: this.memory.constraints,
          verified: this.memory.verified,
          pending: this.memory.pending,
          recent: [...this.memory.recent, `${summary}（${outcome.code}）`].slice(-24),
        };
        continue;
      }

      if (outcome.delivery === "not_sent" && command.op !== "done") {
        if (BLOCKING_OUTCOME_CODES.has(outcome.code)) {
          this.progress({
            phase: "blocked",
            decisions: this.decisions,
            actions: this.actions,
            delivery: outcome.delivery,
            code: outcome.code,
          });
          return this.result("blocked", outcome.code);
        }
        this.recordUnverified(command, commandSig!, outcome.code);
        continue;
      }

      const after = this.now();
      const verified = await this.verify(observation.stamp, outcome, after, signal);
      if (signal.aborted) return this.result("aborted", "ABORTED");
      if (verified.delivery === "verified") {
        this.recordVerified(command, verified.code);
        if (command.op === "done") {
          this.progress({
            phase: "done",
            decisions: this.decisions,
            actions: this.actions,
            delivery: verified.delivery,
            code: verified.code,
          });
          return this.result("done", verified.code);
        }
        continue;
      }
      this.recordUnverified(command, commandSig!, verified.code);
      if (command.op === "done") {
        return this.result("unverified", verified.code);
      }
    }
  }

  private recordVerified(command: ScreenCommand, code: string): void {
    const summary = commandSummary(command);
    this.memory = {
      constraints: this.memory.constraints,
      verified: [...this.memory.verified, `${summary}（${code}）`].slice(-24),
      pending: [],
      recent: [...this.memory.recent, summary].slice(-24),
    };
    this.noProgressSignatures = [];
    this.subgoal = null;
  }

  private recordUnverified(command: ScreenCommand, signature: string, code: string): void {
    const summary = commandSummary(command);
    this.noProgressSignatures = [...this.noProgressSignatures, signature].slice(-8);
    this.memory = {
      constraints: this.memory.constraints,
      verified: this.memory.verified,
      pending: [`上一步 ${summary} 尚未证明完成（${code}）`],
      recent: [...this.memory.recent, `${summary}（${code}）`].slice(-24),
    };
  }

  private async reviewLoop(
    observation: ScreenObservation,
    blockedStep: string,
    signal: AbortSignal,
  ): Promise<
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly status: "blocked" | "budget" | "aborted";
        readonly reason: string;
      }
  > {
    if (signal.aborted) return { ok: false, status: "aborted", reason: "ABORTED" };
    if (this.loopReviews >= this.maxLoopReviews) {
      return { ok: false, status: "blocked", reason: "LOOP_DETECTED" };
    }
    if (this.decisions >= this.maxDecisions) {
      return { ok: false, status: "budget", reason: "BUDGET_EXCEEDED" };
    }
    this.loopReviews += 1;
    this.decisions += 1;
    this.progress({ phase: "planning", decisions: this.decisions, actions: this.actions });

    let text = "";
    try {
      const request = buildScreenReviewRequest({
        goal: this.goal ?? "",
        observation,
        progress: screenProgressText(compactScreenProgress(this.memory, this.progressBudgetChars)),
        blockedStep,
        signal,
      });
      for await (const chunk of this.options.llm.invoke(request)) {
        if (signal.aborted) return { ok: false, status: "aborted", reason: "ABORTED" };
        if (chunk.kind === "text") {
          text = (text + chunk.text).slice(0, 512);
        } else if (chunk.kind === "usage") {
          this.addUsage(chunk);
        } else if (chunk.kind === "tool_call" || chunk.kind === "error") {
          return { ok: false, status: "blocked", reason: "LOOP_REVIEW_FAILED" };
        } else if (chunk.kind === "done") {
          break;
        }
      }
    } catch {
      return signal.aborted
        ? { ok: false, status: "aborted", reason: "ABORTED" }
        : { ok: false, status: "blocked", reason: "LOOP_REVIEW_FAILED" };
    }

    let subgoal = "";
    try {
      const parsed = JSON.parse(text.trim()) as { subgoal?: unknown };
      if (typeof parsed.subgoal === "string") {
        subgoal = parsed.subgoal.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 180);
      }
    } catch {
      subgoal = "";
    }
    if (!subgoal) {
      return { ok: false, status: "blocked", reason: "LOOP_REVIEW_FAILED" };
    }
    this.subgoal = subgoal;
    this.noProgressSignatures = [];
    this.memory = {
      constraints: this.memory.constraints,
      verified: this.memory.verified,
      pending: this.memory.pending,
      recent: [...this.memory.recent, `只读复盘：${subgoal}`].slice(-24),
    };
    return { ok: true };
  }

  private addUsage(chunk: Extract<LlmChunk, { kind: "usage" }>): void {
    this.totalTokens += Math.max(0, chunk.tokens || 0);
    this.inputTokens += Math.max(0, chunk.inputTokens || 0);
    this.outputTokens += Math.max(0, chunk.outputTokens || 0);
  }

  private progress(event: ScreenRunProgress): void {
    emitScreenProgress(this.options.onProgress, event);
  }

  private result(status: ScreenRunResult["status"], reason: string): ScreenRunResult {
    return {
      status,
      reason,
      actions: this.actions,
      decisions: this.decisions,
      usage: {
        totalTokens: this.totalTokens,
        inputTokens: this.inputTokens,
        outputTokens: this.outputTokens,
      },
    };
  }
}
