/**
 * 流式输出的"上屏 + 记账"管道。
 *
 * 为什么从 ChatService 里拆出来：它有两条互不相干的职责——
 *   1. **过滤与合批**：正文/推理各一条流式过滤器，合批后推给 HTTP sink；
 *   2. **内核镜像**：同一份内容必须同时写进 EventLog，否则各端（桌面/移动）
 *      看不到这段内容（"没有思考内容""没有流式吐字"就是这么来的）。
 * 这两件事都是纯管道逻辑，不依赖 ChatService 的任何私有状态；
 * 放在一起读，比散在 1400 行的 stream() 里清楚得多。
 */
import type { ChunkItem } from "./events.js";
import { createStreamFilter } from "loopsoar-core/filter";

export type StreamKind = "chunk" | "reasoning";

/** 内核会话的最小接口（只用到这两个方法，避免服务层依赖 core 全量类型）。 */
export interface KernelSink {
  delta(text: string): unknown;
  reasoning(text: string): unknown;
}

export interface OutputPipelineOptions {
  /** 关闭输出过滤（测试/纯本地场景）。 */
  filterOutput?: boolean;
  /** 每批输出（已过滤、已合批）。 */
  onChunk: (item: ChunkItem) => void;
  /** 内核会话；没有则不记账。 */
  kernelSession?: KernelSink | null;
}

export interface OutputPipeline {
  /** 推一段原始输出；返回本次是否真的产生了上屏内容。 */
  push(kind: StreamKind, text: string): void;
  /** 非流式事件到来时的边界：把两条过滤器里的尾巴按"最后一段流"的顺序推出。 */
  flushBoundary(): void;
  /** 整轮收尾：推尾巴（主路径，不是兜底）。 */
  flushAll(): void;
}

export function createOutputPipeline(options: OutputPipelineOptions): OutputPipeline {
  const enabled = options.filterOutput !== false;
  /**
   * 两条流都用**流式模式**。
   *
   * 按行模式只在遇到换行时吐字，而思考几乎从不带换行、正文最后一句也常常没有——
   * 用户看到的就是"没有思考、没有流式吐字，最后一次性蹦出全文"。
   */
  const textFilter = createStreamFilter({ streaming: true });
  const reasoningFilter = createStreamFilter({ streaming: true });
  /** 最近一段流是正文还是推理：边界 flush 时按它决定先后，避免把交错的两种流倒过来。 */
  let last: StreamKind | null = null;

  const mirror = (kind: StreamKind, text: string): void => {
    const session = options.kernelSession;
    if (!session || !text) return;
    try {
      if (kind === "chunk") session.delta(text);
      else session.reasoning(text);
    } catch {
      // 记账失败不影响本轮
    }
  };

  const emitTail = (kind: StreamKind, text: string): void => {
    if (!text) return;
    options.onChunk({ content: text, meta: { type: kind } });
    mirror(kind, text);
  };

  return {
    push(kind, text) {
      if (!enabled) {
        emitTail(kind, text);
        last = kind;
        return;
      }
      const filtered = (kind === "chunk" ? textFilter : reasoningFilter).push(text);
      // 过滤后为空 = 这段全在跨 chunk 缓冲里：先不推空内容，收尾时再补（避免 UI 出现空块）
      if (!filtered) return;
      last = kind;
      options.onChunk({ content: filtered, meta: { type: kind } });
      mirror(kind, filtered);
    },

    flushBoundary() {
      if (!enabled) return;
      const order: StreamKind[] = last === "chunk" ? ["chunk", "reasoning"] : ["reasoning", "chunk"];
      for (const kind of order) {
        emitTail(kind, (kind === "chunk" ? textFilter : reasoningFilter).flush());
      }
      last = null;
    },

    flushAll() {
      if (!enabled) return;
      const order: StreamKind[] = last === "chunk" ? ["chunk", "reasoning"] : ["reasoning", "chunk"];
      for (const kind of order) {
        emitTail(kind, (kind === "chunk" ? textFilter : reasoningFilter).flush());
      }
      last = null;
    },
  };
}
