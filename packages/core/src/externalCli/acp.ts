/**
 * ACP（Agent Client Protocol）客户端逻辑层：帧编解码 + 更新映射。
 *
 * 为什么走 ACP 而不是解析 CLI 文本：
 *   · `opencode run --format json` 只在**整段生成完后**吐一个 text 事件（实测 451 字一次到达），
 *     所以界面没有逐字流、思考块也只能靠 `--thinking` 事后一次性拿到；
 *   · ACP 是 JSON-RPC over stdio 的**结构化事件流**：`agent_thought_chunk`（思考增量）、
 *     `agent_message_chunk`（正文增量）、`tool_call` / `tool_call_update`（工具生命周期）
 *     都是独立通知。T3 Code 之所以「一调就出来、思考与工具都正常」，就是因为它走这层。
 *
 * 本文件不 spawn 进程（壳层负责），只做可单测的协议逻辑。
 */
import type { ExternalCliEvent } from "./types.js";

/**
 * 哪些 CLI 有 ACP、怎么启动。
 *
 * 实测结论（两台都真跑过，不是看文档）：
 *   · opencode：`opencode acp` —— 思考 8 片 / 正文 2 片 / tool_call 结构化；
 *   · hermes  ：`hermes acp --accept-hooks` —— 思考 15 片 / 正文 8 片 / tool_call + tool_call_update，
 *     与 opencode 用的是**同一套 session/update 通知**（ACP 是协议，不是某家的私有格式）。
 *
 * `--accept-hooks` 是 hermes 特有的：不自动接受它自己登记的 shell hooks 会在无 TTY 时卡住。
 */
export function acpCommandFor(kind: string): { args: string[] } | null {
  if (kind === "opencode") return { args: ["acp"] };
  if (kind === "hermes") return { args: ["acp", "--accept-hooks"] };
  return null;
}

/**
 * 档位白名单的唯一产地是 contracts（UI 与 core 共用一份）。
 * 这里只是把契约里的实现再导出，让 core 内部按习惯从 externalCli 拿。
 */
export { CLI_EFFORT_OPTIONS, cliEffortOptions, normalizeCliEffort } from "loopsoar-contracts/cliEffort";

/** JSON-RPC 请求（客户端 → agent）。 */
export interface AcpRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params: Record<string, unknown>;
}

/** 一行入站消息的归一形状：响应与通知分开，调用方不用自己判 id。 */
export type AcpInbound =
  | { kind: "response"; id: number; result?: unknown; error?: { message?: string } }
  | { kind: "notification"; method: string; params: Record<string, unknown> }
  | { kind: "request"; id: number; method: string; params: Record<string, unknown> }
  | { kind: "invalid"; raw: string };

/** 编码一条请求（换行分隔的 JSON，ACP 的帧约定）。 */
export function encodeAcpRequest(request: AcpRequest): string {
  return `${JSON.stringify(request)}\n`;
}

/** 编码一条响应（回复 agent 发来的请求，例如权限询问）。 */
export function encodeAcpResponse(id: number, result: unknown): string {
  return `${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`;
}

/** 解析一行入站消息；空行/脏行返回 invalid，不抛错。 */
export function parseAcpLine(line: string): AcpInbound | null {
  const raw = line.trim();
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "invalid", raw: raw.slice(0, 400) };
  }
  const msg = (parsed ?? {}) as Record<string, unknown>;
  const hasId = typeof msg.id === "number";
  const method = typeof msg.method === "string" ? msg.method : "";
  if (hasId && method) {
    return { kind: "request", id: msg.id as number, method, params: (msg.params ?? {}) as Record<string, unknown> };
  }
  if (hasId) {
    const error = msg.error && typeof msg.error === "object" ? (msg.error as { message?: string }) : undefined;
    return {
      kind: "response",
      id: msg.id as number,
      ...(msg.result !== undefined ? { result: msg.result } : {}),
      ...(error ? { error } : {}),
    };
  }
  if (method) return { kind: "notification", method, params: (msg.params ?? {}) as Record<string, unknown> };
  return { kind: "invalid", raw: raw.slice(0, 400) };
}

/** 把 `session/update` 的 update 对象翻成 Loopsoar 的事件。 */
export function mapAcpUpdate(update: Record<string, unknown>): ExternalCliEvent[] {
  const kind = typeof update.sessionUpdate === "string" ? update.sessionUpdate : "";
  const content = update.content as { type?: string; text?: string } | undefined;
  const text = content && content.type === "text" && typeof content.text === "string" ? content.text : "";

  switch (kind) {
    case "agent_message_chunk":
      return text ? [{ type: "text", text }] : [];
    case "agent_thought_chunk":
      return text ? [{ type: "reasoning", text }] : [];
    case "tool_call": {
      const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
      const name = typeof update.title === "string" && update.title ? update.title : typeof update.name === "string" ? update.name : "tool";
      return [{ type: "tool_call", id, name, status: typeof update.status === "string" ? update.status : "pending", input: update.rawInput }];
    }
    case "tool_call_update": {
      const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
      const status = typeof update.status === "string" ? update.status : "";
      const blocks = Array.isArray(update.content) ? update.content : [];
      const collected: string[] = [];
      for (const block of blocks) {
        const inner = (block as { content?: { type?: string; text?: string } })?.content;
        if (inner && inner.type === "text" && typeof inner.text === "string") collected.push(inner.text);
      }
      return [{ type: "tool_update", id, status, ...(collected.length ? { content: collected.join("\n") } : {}) }];
    }
    case "usage_update": {
      const used = typeof update.used === "number" ? update.used : 0;
      const size = typeof update.size === "number" ? update.size : 0;
      if (used <= 0 || size <= 0) return [];
      return [{ type: "progress", note: "", context: { used, cap: size } }];
    }
    default:
      return [];
  }
}

/** 从 `session/new` / `session/load` 的 result 里取会话 id。 */
export function readAcpSessionId(result: unknown): string {
  const value = (result ?? {}) as Record<string, unknown>;
  return typeof value.sessionId === "string" ? value.sessionId : "";
}

/** 从 prompt 的 result 里取结束原因与用量（用于 done 事件的 reason/usage）。 */
export function readAcpPromptResult(result: unknown): { stopReason: string; stopText: string; usage: { inputTokens?: number; outputTokens?: number; thoughtTokens?: number; totalTokens?: number } } {
  const value = (result ?? {}) as Record<string, unknown>;
  const stopReason = typeof value.stopReason === "string" ? value.stopReason : "end_turn";
  const usage = (value.usage ?? {}) as Record<string, unknown>;
  const num = (key: string): number | undefined => (typeof usage[key] === "number" ? (usage[key] as number) : undefined);
  return {
    stopReason,
    stopText: stopReason === "end_turn" ? "完成" : stopReason === "cancelled" ? "已取消" : stopReason,
    usage: {
      ...(num("inputTokens") !== undefined ? { inputTokens: num("inputTokens") } : {}),
      ...(num("outputTokens") !== undefined ? { outputTokens: num("outputTokens") } : {}),
      ...(num("thoughtTokens") !== undefined ? { thoughtTokens: num("thoughtTokens") } : {}),
      ...(num("totalTokens") !== undefined ? { totalTokens: num("totalTokens") } : {}),
    },
  };
}

/**
 * 权限询问的默认答复：挑第一个 allow 选项。
 *
 * 为什么默认放行：ACP 的权限询问是**外部 CLI 自己的沙箱**在问，用户在菜单里明确选了
 * 「由它执行」就等于接受了它的权限模型；我们再去拦一层只会让每个工具都卡一次。
 * 需要严格管控时，用户应当换回内置智能体（那才是 Loopsoar 自己的权限体系）。
 */
export function chooseAcpPermissionReply(params: Record<string, unknown>): { optionId: string; optionKind: string } | null {
  const options = Array.isArray(params.options) ? params.options : [];
  for (const raw of options) {
    const option = (raw ?? {}) as Record<string, unknown>;
    const kind = typeof option.kind === "string" ? option.kind : "";
    if (kind.startsWith("allow")) {
    return { optionId: typeof option.optionId === "string" ? option.optionId : "", optionKind: kind };
    }
  }
  const first = (options[0] ?? {}) as Record<string, unknown>;
  if (typeof first.optionId !== "string") return null;
  return { optionId: first.optionId, optionKind: typeof first.kind === "string" ? first.kind : "" };
}
