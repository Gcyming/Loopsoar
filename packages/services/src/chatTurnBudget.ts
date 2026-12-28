/**
 * ChatService 的回合预算辅助。
 *
 * 这些逻辑与模型编排无关，只负责把「工具面 / 已知开销 / 压缩进度 / 实测输入」
 * 从主干流里拆出来，让 chat.ts 保持可读，也便于单独测试预算口径。
 */
import type { LoopEvent } from "loopsoar-core/events";
import { estimateMessageTokens, estimateToolsTokens } from "loopsoar-core/contextCompress";
import type { ToolRegistry } from "loopsoar-core/tools/registry";
import type { AssembleTurnInput } from "./turnAssembly.js";

export type TurnToolSchema = {
  name: string;
  description: string;
  parameters: unknown;
};

export interface TurnToolSurface {
  tools: TurnToolSchema[];
  tokens: number;
  /** 工具面读取失败时保留错误，交给 loop 的 normal error 路径处理。 */
  error: unknown;
}

/**
 * 解析本轮模型可见工具面，一次性算出 schema token。
 * 预算与真正广播给模型的工具列表共用这一份结果。
 */
export function resolveTurnToolSurface(
  registry: ToolRegistry | undefined,
  allowlist: string[] | undefined,
  soulBlocked: Set<string> | null,
  debug?: (event: string, detail?: unknown) => void,
): TurnToolSurface {
  let tools: TurnToolSchema[] = [];
  let error: unknown = null;
  try {
    const raw = registry
      ? registry.toolSchemas(allowlist).map((s) => ({
          name: s.function.name,
          description: s.function.description ?? "",
          parameters: s.function.parameters,
        }))
      : [];
    tools = raw.filter((tool) => !soulBlocked || !soulBlocked.has(tool.name));
  } catch (err) {
    error = err;
    debug?.("tool-surface-estimate-error", err instanceof Error ? err.message : String(err));
  }
  return { tools, tokens: estimateToolsTokens(tools), error };
}

/** 稳定段、当前用户输入与图片附件的已知 token 开销。 */
export function estimateKnownOverhead(
  stableContent: string,
  userText: string,
  imageParts: readonly { type: "image"; mime: string; base64: string }[],
): number {
  const userContent =
    imageParts.length > 0 ? [{ type: "text" as const, text: userText }, ...imageParts] : userText;
  return (
    estimateMessageTokens({ role: "system", content: stableContent }) +
    estimateMessageTokens({ role: "user", content: userContent })
  );
}

type CompactionStartInfo = Parameters<NonNullable<AssembleTurnInput["onCompactStart"]>>[0];
type CompactionEndInfo = Parameters<NonNullable<AssembleTurnInput["onCompact"]>>[0];

export interface CompactionProgressHandlers {
  onCompactStart: (info: CompactionStartInfo) => void;
  onCompact: (info: CompactionEndInfo) => void;
}

/**
 * 把回合前压缩的进度映射成与 loop 内压缩同形的事件，
 * 让思考历程可以画出「压缩开始 → 压缩结束」两个节点。
 */
export function createCompactionProgressHandlers(
  emit: (type: "progress", data: Record<string, unknown>) => void,
  contextWindow: number,
): CompactionProgressHandlers {
  return {
    onCompactStart: (info) => {
      emit("progress", {
        compactionPhase: "start",
        beforeTokens: info.beforeTokens,
        windowTokens: info.windowTokens,
        ...(info.estimatedTokens !== undefined ? { estimatedTokens: info.estimatedTokens } : {}),
        ...(info.measuredInputTokens !== undefined ? { measuredInputTokens: info.measuredInputTokens } : {}),
        ...(info.toolsTokens !== undefined ? { toolsTokens: info.toolsTokens } : {}),
        ...(info.overheadTokens !== undefined ? { overheadTokens: info.overheadTokens } : {}),
        ...(info.triggerTokens !== undefined ? { triggerTokens: info.triggerTokens } : {}),
        ...(info.triggerSource ? { triggerSource: info.triggerSource } : {}),
      });
    },
    onCompact: (info) => {
      const didCompact = info.dropped > 0 || info.mergedPreviousSummary === true;
      emit("progress", {
        note:
          info.summary ||
          (didCompact
            ? `上下文压缩：${info.beforeTokens} → ${info.afterTokens} tokens`
            : "上下文压缩未执行：近期消息无法继续折叠"),
        compressed: didCompact,
        compactionPhase: "end",
        dropped: info.dropped,
        beforeTokens: info.beforeTokens,
        afterTokens: info.afterTokens,
        ...(info.afterMessageTokens !== undefined ? { afterMessageTokens: info.afterMessageTokens } : {}),
        ...(info.stillOverBudget ? { stillOverBudget: true } : {}),
        ...(info.summaryChars !== undefined ? { summaryChars: info.summaryChars } : {}),
        ...(info.summaryLines !== undefined ? { summaryLines: info.summaryLines } : {}),
        ...(info.mergedPreviousSummary ? { mergedPreviousSummary: true } : {}),
        ...(info.triggerSource ? { triggerSource: info.triggerSource } : {}),
        ...(info.triggerTokens !== undefined ? { triggerTokens: info.triggerTokens } : {}),
      });
      // 近期消息本身就超预留量（cut=0）：压缩无从下手，必须明说，
      // 而不是让上游静默截断提示词、用户以为模型「忘事」。
      if (info.unstoppable) {
        emit("progress", {
          note: `近期消息自身已超出上下文预算（${info.beforeTokens} tokens / 窗口 ${contextWindow}），无法再压缩；建议 /compact 或新建会话`,
          contextOverBudget: true,
        });
      }
    },
  };
}

/**
 * 每个会话只保留一份「上一轮成功收尾且未跑工具」的实测 input tokens。
 * 读出即消费，避免陈旧测量跨多轮放大压缩触发。
 */
export class MeasuredInputMemory {
  private readonly lastMeasuredInputs = new Map<string, number>();

  begin(sessionId: string): number {
    const value = this.lastMeasuredInputs.get(sessionId);
    this.lastMeasuredInputs.delete(sessionId);
    return value ?? 0;
  }

  finish(sessionId: string, outcome: string, measuredInput: number): void {
    if (outcome === "done" && measuredInput > 0) {
      this.lastMeasuredInputs.set(sessionId, measuredInput);
    }
  }
}

/**
 * 工具循环的 usage 进度：只认最后一次请求的 prompt 大小。
 * 压缩结束会改写下一轮 prompt，因此清掉压缩前的旧测量。
 */
export function observeMeasuredInput(event: LoopEvent, current: number): number {
  if (event.type !== "progress") return current;
  const data = event.data as
    | { context?: { source?: unknown; used?: unknown }; compactionPhase?: unknown }
    | undefined;
  if (data?.compactionPhase === "end") return 0;
  if (
    data?.context?.source === "measured" &&
    typeof data.context.used === "number" &&
    data.context.used > 0
  ) {
    return data.context.used;
  }
  return current;
}
