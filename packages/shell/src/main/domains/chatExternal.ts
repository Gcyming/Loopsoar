/**
 * 外部 CLI 轮次：把一条用户消息交给 Claude Code / Codex / OpenCode / Hermes 之类的子进程，
 * 产出与 ChatService 完全同构的事件流与结束结构（ChatStreamResult）。
 *
 * 为什么单独成文件：chat.ts 已经承载了会话解析/并发闸/中止/引导/落库，
 * 「这一轮改由子进程执行」是一个可插拔的执行器选择，不该把 spawn/事件映射再塞进去。
 *
 * 语义边界（有意为之）：
 *   · 外部 CLI 有自己的工具与权限模型，Loopsoar 的沙箱/工具白名单**不参与**；
 *   · 因此这里不写 timeline 工具步骤以外的任何「看似 Loopsoar 执行的工具」；
 *   · 正文/思考/工具一律映射成 chat:stream:* 的既有类型，渲染层零改动。
 */
import type { ChatStreamResult } from "loopsoar-services/chat";
import type { ChunkItem } from "loopsoar-services/events";
import type { AgentProfile } from "loopsoar-core/agentProfile";
import { runExternalCli } from "../externalCliRunner.js";
import { resolvedAcpBin, runAcpTurn } from "../acpRunner.js";
import { acpCommandFor, buildHandoffBlock } from "loopsoar-core/externalCli";

/**
 * 交给外部 CLI 的最终 prompt。
 *
 * 两种情况分开处理：
 *   · 已有外部 session id（这个 CLI 已经接管过这段对话）→ 直接用原始消息，
 *     它自己的上下文已经连续，重复塞历史只会浪费 token 并让它困惑；
 *   · 首次接管 → 把最近的历史压成「交接上下文」块放在前面，
 *     否则新执行者完全不知道前面发生了什么（用户看到的就是「它不知道该做什么」）。
 */
export function buildPromptWithHandoff(input: ExternalTurnInput): string {
  if (input.resumeSessionId) return input.prompt;
  const block = buildHandoffBlock(input.history ?? [], {
    executorName: input.agent.name || input.agent.id,
  });
  return block ? `${block}\n${input.prompt}` : input.prompt;
}

export interface ExternalTurnInput {
  agent: AgentProfile;
  prompt: string;
  cwd: string;
  /** 上一轮该会话的外部 session id（支持续接的 CLI 会用它继续上下文）。 */
  resumeSessionId?: string;
  /** 推理档位（UI 的档位选择；不支持的 CLI 会忽略）。 */
  reasoningEffort?: string;
  /** 会话历史（仅在没有 resumeSessionId 时用于生成交接上下文）。 */
  history?: { role: "user" | "assistant"; text: string; ts?: number }[];
  sink: (item: ChunkItem) => void;
  /** ACP 在 session/new|load 成功后就报告会话 id：调用方据此立即保存，用户随后停止也能续接。 */
  onSessionId?: (sessionId: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface ExternalTurnOutput {
  result: ChatStreamResult;
  /** 这一轮产生/沿用的外部 session id（调用方记进会话，下一轮续上）。 */
  sessionId?: string;
}

const EMPTY_USAGE = { rounds: 1, toolCalls: 0, totalTokens: 0, wallClockMs: 0 };

export async function runExternalTurn(input: ExternalTurnInput): Promise<ExternalTurnOutput> {
  const startedAt = Date.now();
  let toolCalls = 0;
  let cliToolSeq = 0;
  /** 文本模式收到的正文块数与累积正文（决定是否要做逐字回放）。 */
  let textEvents = 0;
  let bufferedText = "";
  /** 是否为「真流式」：已确认 CLI 在逐块打印。 */
  let streamingText = false;
  let acpSessionId: string | undefined;
  const agent = input.agent;

  /**
   * 先报一句「这轮交给谁、用哪个模型」。
   *
   * 外部 CLI 的启动 + 首字经常要几十秒（本机实测 opencode 冷启动 ~85s），
   * 期间界面只有一个转圈，用户无法判断「是不是根本没跑」。
   * 这条旁注给出确定信息，配合 runner 的 20s 心跳，长静默也不再像卡死。
   */
  const label = agent.name || agent.id;
  input.sink({
    content: JSON.stringify({
      note: `已交给 ${label} 执行${agent.cliModel ? `（模型 ${agent.cliModel}）` : ""}，等待它返回…`,
    }),
    meta: { type: "progress" },
  });

  /**
   * 传输选择：opencode 走 **ACP**（结构化流），其余走 CLI 文本。
   *
   * 为什么必须分：opencode 的 `run --format json` 是「整段一次性」输出（实测 451 字一个包），
   * 思考块还要另开开关；ACP 则是 `agent_thought_chunk` / `agent_message_chunk` /
   * `tool_call` 逐条推 —— 思考历程、工具进程、逐字流全靠它。T3 Code 用的就是这层。
   * 设 LOOPSOAR_ACP=0 可强制回退到文本模式（排障用）。
   */
  const useAcp = Boolean(agent.cliKind && acpCommandFor(agent.cliKind)) && process.env.LOOPSOAR_ACP !== "0";
  if (useAcp) {
    const acp = await runAcpTurn({
      kind: agent.cliKind ?? "opencode",
      ...(agent.cliBin ? { bin: agent.cliBin } : {}),
      cwd: input.cwd,
      prompt: buildPromptWithHandoff(input),
      // 关键：用户在菜单里挑的模型必须传进去（否则 ACP 用它自己的默认模型）。
      ...(agent.cliModel ? { model: agent.cliModel } : {}),
      // 档位同理：它属于「这一轮怎么跑」，由用户在菜单里选。
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
      ...(input.resumeSessionId ? { sessionId: input.resumeSessionId } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      // ACP 的会话 id 与 CLI 的 id 不同源；调用方只当「续接钥匙」用。
      onSessionId: (id) => {
        acpSessionId = id;
        input.onSessionId?.(id);
      },
      onEvent: (event) => {
        switch (event.type) {
          case "text":
            input.sink({ content: event.text, meta: { type: "chunk" } });
            return;
          case "reasoning":
            input.sink({ content: event.text, meta: { type: "reasoning" } });
            return;
          case "tool_call":
            toolCalls += 1;
            input.sink({
              content: JSON.stringify({ toolCallId: event.id, toolName: event.name, args: event.input }),
              meta: { type: "tool_start" },
            });
            return;
          case "tool_update":
            // 只有「落定」的状态才发工具结果：ACP 会为同一个工具连发 pending / in_progress /
            // completed 三帧，中间帧也发 result 的话，UI 会在工具还在跑时就把节点标成完成。
            if (event.status !== "completed" && event.status !== "failed") return;
            input.sink({
              content: JSON.stringify({
                toolCallId: event.id,
                result: { ok: event.status !== "failed", content: event.content ?? "" },
              }),
              meta: { type: "tool" },
            });
            return;
          case "progress":
            input.sink({
              content: JSON.stringify({
                note: event.note,
                ...(event.context ? { context: { ...event.context, source: "measured" } } : {}),
              }),
              meta: { type: "progress" },
            });
            return;
          default:
            return;
        }
      },
    });
    if (acp.ok || acp.aborted) {
      // ACP 的 prompt result 带真实 token 用量（含 thoughtTokens），比一律填 0 有用。
      const usage = acp.usage ?? {};
      const result: ChatStreamResult = {
        status: acp.aborted ? "aborted" : "done",
        reason: acp.aborted ? "用户已停止" : `${agent.cliKind} 完成本轮`,
        finalText: acp.text,
        usage: {
          ...EMPTY_USAGE,
          rounds: 1,
          toolCalls,
          totalTokens: usage.totalTokens ?? 0,
          wallClockMs: Date.now() - startedAt,
          ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
          ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
        },
        chunks: [],
        claims: [],
      };
      input.sink({
        content: JSON.stringify({ status: result.status, reason: result.reason, finalText: result.finalText, usage: result.usage }),
        meta: { type: "done" },
      });
      return { result, ...(acp.sessionId ? { sessionId: acp.sessionId } : {}) };
    }
    // 用户已经停止时，不等失败的请求再启动另一个文本进程。
    if (input.signal?.aborted) {
      const result: ChatStreamResult = {
        status: "aborted",
        reason: "用户已停止",
        finalText: acp.text,
        usage: { ...EMPTY_USAGE, rounds: 1, toolCalls, wallClockMs: Date.now() - startedAt },
        chunks: [],
        claims: [],
      };
      input.sink({ content: JSON.stringify(result), meta: { type: "done" } });
      return { result, ...(acp.sessionId ? { sessionId: acp.sessionId } : {}) };
    }
    // 模型/档位不被当前会话接受：明确报错结束本轮，不回退文本 CLI 用默认模型偷跑。
    // 用户选了 A 就必须跑 A；跑不了就让他看到原因并重新选择，而不是悄悄换成 B。
    if (acp.configError) {
      const result: ChatStreamResult = {
        status: "error",
        reason: acp.error ?? "模型或推理档位配置无效",
        finalText: acp.text,
        usage: { ...EMPTY_USAGE, rounds: 1, toolCalls, wallClockMs: Date.now() - startedAt },
        chunks: [],
        claims: [],
      };
      input.sink({
        content: JSON.stringify({ status: result.status, reason: result.reason, finalText: result.finalText, usage: result.usage }),
        meta: { type: "done" },
      });
      return { result, ...(acp.sessionId ? { sessionId: acp.sessionId } : {}) };
    }
    // ACP 失败（进程起不来/协议不兼容）：不静默降级会让用户彻底卡住，回落到文本模式再试一次。
    input.sink({
      content: JSON.stringify({ note: `ACP 不可用（${acp.error ?? "未知原因"}），回退到命令行模式` }),
      meta: { type: "progress" },
    });
  }

  // ACP 已自动切换过入口时，文本回退也走同一个可用 bin，而不是档案里那个失效的旧路径。
  const textBin = (agent.cliKind ? resolvedAcpBin(agent.cliKind, agent.cliBin) : undefined) ?? agent.cliBin;
  const run = await runExternalCli({
    kind: agent.cliKind ?? "custom",
    prompt: buildPromptWithHandoff(input),
    cwd: input.cwd,
    ...(agent.cliModel ? { model: agent.cliModel } : {}),
    ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
    ...(textBin ? { bin: textBin } : {}),
    ...(agent.cliArgs ? { customArgs: agent.cliArgs } : {}),
    ...(input.resumeSessionId ? { resumeSessionId: input.resumeSessionId } : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    onEvent: (event) => {
      if (input.signal?.aborted) return;
      switch (event.type) {
        case "text":
          // 正文策略：先按住第一块看它到底是不是在流式打印。
          //   · 第二块一到 → 确认是流式，补发第一块，之后逐块直发（真流式）；
          //   · 一直只有一块（opencode run 实测 451 字 1 个包）→ 收尾时逐字回放。
          textEvents += 1;
          if (streamingText) {
            input.sink({ content: event.text, meta: { type: "chunk" } });
            return;
          }
          bufferedText += event.text;
          if (textEvents >= 2) {
            streamingText = true;
            input.sink({ content: bufferedText, meta: { type: "chunk" } });
            bufferedText = "";
          }
          return;
        case "reasoning":
          input.sink({ content: event.text, meta: { type: "reasoning" } });
          return;
        case "tool":
          toolCalls += 1;
          // 外部 CLI 的工具在它自己的进程里跑，这里只做「正在做什么」的展示。
          //
          // 关键：文本模式的工具事件**只有名字**（实测 opencode 的 tool_use/tool 没有 id 与结果），
          // 而渲染层的 applyToolStart 必须拿到 toolCallId + toolName 才会建节点 ——
          // 之前这里发的是空 content，于是工具在界面上完全不可见。
          // 这里给一个合成 id，并立刻落定：CLI 不会回报结果，挂着「运行中」会永远转圈。
          cliToolSeq += 1;
          const cliToolId = `cli-tool-${cliToolSeq}`;
          input.sink({
            content: JSON.stringify({ toolCallId: cliToolId, toolName: event.name, args: {} }),
            meta: { type: "tool_start" },
          });
          input.sink({
            content: JSON.stringify({ toolCallId: cliToolId, toolName: event.name, result: { ok: true, content: "" } }),
            meta: { type: "tool" },
          });
          return;
        case "session":
          // 会话 id 只作为元数据回传，不占正文。
          return;
        case "progress":
          // 心跳：走既有的 progress 旁注通路（UI 按 JSON 解析 content.note），不写进正文。
          input.sink({ content: JSON.stringify({ note: event.note }), meta: { type: "progress" } });
          return;
        case "error":
          input.sink({ content: event.message, meta: { type: "error" } });
          return;
        case "done":
        default:
          return;
      }
    },
  });

  /**
   * 正文输出策略：
   *   · 分很多块到达（CLI 本身在流式打印）→ 边收边发，就是真流式；
   *   · 只有一整块（CLI 内部缓冲到结束才吐）→ 按打字机节奏回放。
   *     这是**观感补偿**，不是伪造上游流式：CLI 什么时候给的，我们一字不改，只是把「一次性出现」
   *     摊成逐字出现。用户要的是「所有 CLI 都能流式吐字」，这是文本模式下唯一能做到的方式。
   */
  if (bufferedText) {
    const pacing = textEvents <= 1 && bufferedText.length > 40;
    if (!pacing) {
      input.sink({ content: bufferedText, meta: { type: "chunk" } });
    } else {
      // 总时长封顶 1200ms：太长的回答不该让人再等一轮。
      const CHUNK_MS = 16;
      const steps = Math.min(bufferedText.length, Math.max(1, Math.round(1200 / CHUNK_MS)));
      const size = Math.max(1, Math.ceil(bufferedText.length / steps));
      for (let i = 0; i < bufferedText.length; i += size) {
        if (input.signal?.aborted) break;
        input.sink({ content: bufferedText.slice(i, i + size), meta: { type: "chunk" } });
        await new Promise((resolve) => setTimeout(resolve, CHUNK_MS));
      }
    }
  }

  const result: ChatStreamResult = {
    status: run.ok ? "done" : run.aborted ? "aborted" : "error",
    reason: run.ok
      ? `${agent.cliKind ?? "外部 CLI"} 完成本轮`
      : run.error ?? "外部 CLI 执行失败",
    finalText: run.text,
    usage: { ...EMPTY_USAGE, toolCalls, wallClockMs: Date.now() - startedAt },
    chunks: [],
    claims: [],
  };

  /**
   * 主动补发 done —— 这是外部轮次**唯一**的收尾信号。
   *
   * ChatService 在 finally 里自己 emit done，于是 chat.ts 的 sink 会把它推给渲染层；
   * 外部 CLI 是另一条路：runner 的 done 只是个内部事件（我们上面已经 swallow 掉），
   * 没有这一步，UI 永远收不到 chat:stream:done —— 气泡停在「正在输出…」、
   * 呼吸灯不灭、停止按钮也换不回来。用户看到的「等半天没反应、中断没用」就是它。
   */
  input.sink({
    content: JSON.stringify({
      status: result.status,
      reason: result.reason,
      finalText: result.finalText,
      usage: result.usage,
    }),
    meta: { type: "done" },
  });

  return { result, ...(run.sessionId ? { sessionId: run.sessionId } : {}) };
}
