/**
 * 输出管道的兜底：加密/不透明推理既不上屏，也不镜像进内核日志。
 *
 * 为什么必须在管道层再守一次（LLM 客户端已经拦过）：这里是所有 provider、
 * 所有调用路径汇合的唯一出口，也是"上屏 + 写 EventLog"的唯一位置。
 * 一旦 blob 过了这里，各端都会把它渲染成思考内容（用户截图里的满屏乱码）。
 *
 * 真实形态（2026-12-13 实机日志 runs/sess-mxld94sv-scfn.jsonl，turn 6 step 1）：
 * 44 帧 assistant/reasoning 全是 `rt1.0.<base64url>`，最短续段 17 字符且不带前缀。
 */
import { describe, expect, it } from "vitest";
import { createOutputPipeline } from "../../packages/services/src/outputPipeline.ts";

const REAL_BLOB =
  "rt1.0.97hxuZdDVZjYBQb3y3/GozFcQin9tJf/8cqTxoaxS7WsiOKbRN/Xa47rS+Lptbn/ZGXffctJQk" +
  "M6Lx9yQ2mB0oPq4vN1sT7wR5uE8aH3kJ6fD2gC9lZxV4bN0mS7qW5eT1yU8iI3oP6aS9dF2gH4jkL0z";

/** 收集上屏内容与内核镜像。 */
function makePipeline(): { push: (kind: "chunk" | "reasoning", text: string) => void; flushAll: () => void; shown: string[]; mirrored: string[] } {
  const shown: string[] = [];
  const mirrored: string[] = [];
  const pipeline = createOutputPipeline({
    onChunk: (item) => shown.push(String(item.content ?? "")),
    kernelSession: {
      delta: (t: string) => mirrored.push(`d:${t}`),
      reasoning: (t: string) => mirrored.push(`r:${t}`),
    },
  });
  return { push: (kind, text) => pipeline.push(kind, text), flushAll: () => pipeline.flushAll(), shown, mirrored };
}

describe("输出管道拦截加密推理", () => {
  it("整段 blob 不上屏、不进内核", () => {
    const p = makePipeline();
    p.push("reasoning", REAL_BLOB);
    p.flushAll();
    expect(p.shown.join("")).toBe("");
    expect(p.mirrored.join("")).toBe("");
  });

  it("blob 分多帧（含无前缀短续段）也不漏", () => {
    const p = makePipeline();
    p.push("reasoning", REAL_BLOB.slice(0, 130));
    p.push("reasoning", "gC1vPrTXLRMb1fD6N");
    p.push("reasoning", REAL_BLOB.slice(0, 60));
    p.flushAll();
    expect(p.shown.join("")).toBe("");
    expect(p.mirrored.join("")).toBe("");
  });

  it("正常中英文思考照常上屏与镜像", () => {
    const p = makePipeline();
    p.push("reasoning", "先看问题：");
    p.push("reasoning", "The user wants a sort function. ");
    p.flushAll();
    const out = p.shown.join("");
    expect(out).toContain("先看问题：");
    expect(out).toContain("The user wants a sort function.");
    expect(p.mirrored.join("")).toContain("先看问题：");
  });

  it("同一轮里 blob 与正常思考混排：正常部分保留", () => {
    const p = makePipeline();
    p.push("reasoning", REAL_BLOB.slice(0, 150));
    p.push("reasoning", "先检查输入是否合法。");
    p.push("reasoning", REAL_BLOB.slice(0, 100));
    p.push("reasoning", "然后返回结果。");
    p.flushAll();
    const out = p.shown.join("");
    expect(out).toContain("先检查输入是否合法。");
    expect(out).toContain("然后返回结果。");
    expect(out).not.toContain("rt1.0.");
  });

  it("flushBoundary 之后正常思考不被误杀", () => {
    const p = makePipeline();
    p.push("reasoning", REAL_BLOB.slice(0, 150));
    p.flushAll();
    p.push("reasoning", "下一轮的思考。");
    p.flushAll();
    expect(p.shown.join("")).toContain("下一轮的思考。");
  });
});
