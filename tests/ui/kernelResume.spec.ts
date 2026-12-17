/**
 * 重进续读回归：退出重进后进行中的回复必须立刻出现，并继续逐字流入。
 *
 * 守护的是这条链：
 *   kernel.events 重放 → planKernelReplay 取最后一轮 → mergeKernelReplay 合并（不整表覆盖）
 *   → kernel:push 的 delta 增量追加（与 chat:stream 去重）→ turn/end 权威收尾（不双份）。
 */
import { describe, expect, it } from "vitest";
import {
  appendKernelDelta,
  mergeKernelReplay,
  planKernelReplay,
  type KernelReplay,
} from "../../packages/ui/src/kernelReplayMerge.ts";
import type { KernelWireEvent } from "../../packages/ui/src/kernelStreamState.ts";
import type { ChatMessage } from "../../packages/ui/src/chatStreamState.ts";

let seq = 0;
function ev(type: string, data: unknown, extra: Partial<KernelWireEvent> = {}): KernelWireEvent {
  seq += 1;
  return { seq, type, sessionId: "s1", ts: 1000 + seq, data, ...extra };
}

function replayOf(events: KernelWireEvent[]): KernelReplay {
  const replay = planKernelReplay(events);
  if (!replay) throw new Error("没有可重放的轮次");
  return replay;
}

/** 确定性 id：断言里不掺随机后缀。 */
let idSeq = 0;
const id = (kind: "user" | "assistant"): string => `${kind}-${(idSeq += 1)}`;

describe("planKernelReplay", () => {
  it("只取最后一条 turn/start：用户原文 + 其后累加的助手正文 + 仍在跑", () => {
    seq = 0;
    const replay = replayOf([
      ev("turn/start", { userText: "旧问题" }),
      ev("assistant/delta", { text: "旧回答" }),
      ev("turn/end", { status: "done", finalText: "旧回答" }),
      ev("turn/start", { userText: "新问题" }),
      ev("assistant/delta", { text: "正在" }),
      ev("assistant/delta", { text: "生成" }),
    ]);
    expect(replay.userText).toBe("新问题");
    expect(replay.text).toBe("正在生成");
    expect(replay.running).toBe(true);
  });

  it("turn/end 之后不再算运行中，且权威全文覆盖增量（丢段也完整）", () => {
    seq = 0;
    const replay = replayOf([
      ev("turn/start", { userText: "q" }),
      ev("assistant/delta", { text: "半句" }),
      ev("turn/end", { status: "done", finalText: "半句补全的完整正文" }),
    ]);
    expect(replay.running).toBe(false);
    expect(replay.text).toBe("半句补全的完整正文");
  });

  it("没有 turn/start → null（无从重建，保持现状）", () => {
    expect(planKernelReplay([{ seq: 1, type: "progress", sessionId: "s1", ts: 1, data: {} }])).toBeNull();
  });
});

describe("mergeKernelReplay", () => {
  it("①本地为空 + 内核重放 → 重建用户消息与进行中助手正文（status=streaming）", () => {
    idSeq = 0;
    const replay: KernelReplay = { userText: "你好", text: "已经生成的半句", running: true, startedAt: 10, lastSeq: 5 };
    const next = mergeKernelReplay([], replay, { id });
    expect(next).toHaveLength(2);
    expect(next[0]).toMatchObject({ role: "user", text: "你好" });
    expect(next[1]).toMatchObject({ role: "assistant", text: "已经生成的半句", status: "streaming" });
  });

  it("②后续 delta 是增量追加，不是整体覆盖", () => {
    const base: ChatMessage[] = [{ id: "a1", role: "assistant", text: "前半", status: "streaming" }];
    const next = appendKernelDelta(base, "后半", { tailSeq: 1 });
    expect(next[0]?.text).toBe("前半后半");
    expect(next[0]?.status).toBe("streaming");
    // 尾巴逐字动画依赖 tail/tailSeq 被刷新
    expect(next[0]?.tail).toBe("后半");
    expect(next[0]?.tailSeq).toBe(1);
  });

  it("②去重：这段 delta 已经由 chat:stream 写过（正文本就以它结尾）→ 不重复追加", () => {
    const base: ChatMessage[] = [{ id: "a1", role: "assistant", text: "前半后半", status: "streaming" }];
    expect(appendKernelDelta(base, "后半")).toBe(base);
  });

  it("②去重：合批粒度不同（本地已有整句，内核又推了其中的一段）→ 按累计文本判重", () => {
    const base: ChatMessage[] = [{ id: "a1", role: "assistant", text: "前半后半", status: "streaming" }];
    // 内核累计 = 前半后半，本段 delta = 后半：尾部匹配之外，前缀关系也必须判重。
    expect(appendKernelDelta(base, "后半", { known: "前半后半" })).toBe(base);
  });

  it("②补齐：本地只到「前半」，内核累计已到「前半后半」→ 补上缺的尾部", () => {
    const base: ChatMessage[] = [{ id: "a1", role: "assistant", text: "前半", status: "streaming" }];
    const next = appendKernelDelta(base, "后半", { known: "前半后半" });
    expect(next[0]?.text).toBe("前半后半");
  });

  it("②已收尾的消息收到迟到 delta → 并回原气泡，绝不新建第二条", () => {
    const done: ChatMessage[] = [
      { id: "a1", role: "assistant", text: "前半", status: "done" },
      { id: "u2", role: "user", text: "下一个问题", status: "done" },
    ];
    const next = appendKernelDelta(done, "后半", { tailSeq: 2 });
    expect(next).toHaveLength(2);
    expect(next[0]).toMatchObject({ id: "a1", text: "前半后半", status: "done" });
  });

  it("③turn/end 收尾后不出现双份正文（同文只改状态）", () => {
    idSeq = 0;
    const first = mergeKernelReplay(
      [],
      { userText: "q", text: "完整正文", running: true, startedAt: 1, lastSeq: 3 },
      { id },
    );
    const settled = mergeKernelReplay(
      first,
      { userText: "q", text: "完整正文", running: false, startedAt: 1, lastSeq: 4 },
      { id },
    );
    expect(settled).toHaveLength(2);
    expect(settled[1]).toMatchObject({ text: "完整正文", status: "done" });
  });

  it("④已有历史消息不被整表覆盖（重放只动末尾一轮）", () => {
    idSeq = 0;
    const history: ChatMessage[] = [
      { id: "u-old", role: "user", text: "旧问题", status: "done" },
      { id: "a-old", role: "assistant", text: "旧回答", status: "done" },
    ];
    const next = mergeKernelReplay(
      history,
      { userText: "新问题", text: "新回答的半句", running: true, startedAt: 9, lastSeq: 8 },
      { id },
    );
    expect(next.slice(0, 2)).toEqual(history);
    expect(next).toHaveLength(4);
    expect(next[2]).toMatchObject({ role: "user", text: "新问题" });
    expect(next[3]).toMatchObject({ role: "assistant", text: "新回答的半句", status: "streaming" });
  });

  it("⑤与已落库历史同文时不重复插入用户气泡", () => {
    idSeq = 0;
    const history: ChatMessage[] = [
      { id: "u-old", role: "user", text: "同一个问题", status: "done" },
      { id: "a-old", role: "assistant", text: "旧回答", status: "done" },
    ];
    const next = mergeKernelReplay(
      history,
      { userText: "同一个问题", text: "旧回答", running: false, startedAt: 9, lastSeq: 8 },
      { id },
    );
    expect(next.filter((message) => message.role === "user")).toHaveLength(1);
  });

  it("⑤去重只看最近一条用户消息：更早的同文提问属于别的轮次，必须补气泡", () => {
    idSeq = 0;
    const history: ChatMessage[] = [
      { id: "u1", role: "user", text: "继续", status: "done" },
      { id: "a1", role: "assistant", text: "第一轮回答", status: "done" },
      { id: "u2", role: "user", text: "别的问题", status: "done" },
      { id: "a2", role: "assistant", text: "第二轮回答", status: "done" },
    ];
    const next = mergeKernelReplay(
      history,
      { userText: "继续", text: "第三轮半句", running: true, startedAt: 9, lastSeq: 12 },
      { id },
    );
    expect(next.filter((message) => message.role === "user")).toHaveLength(3);
    expect(next[next.length - 2]).toMatchObject({ role: "user", text: "继续" });
  });

  it("本地已有残缺流式正文 → 用更完整的重放正文补齐，不新增气泡", () => {
    idSeq = 0;
    const local: ChatMessage[] = [{ id: "a1", role: "assistant", text: "前半", status: "streaming" }];
    const next = mergeKernelReplay(
      local,
      { userText: "", text: "前半后半", running: true, startedAt: 1, lastSeq: 6 },
      { id },
    );
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ id: "a1", text: "前半后半", status: "streaming" });
  });

  it("已收尾且正文无关的重放（更早的轮次）既不覆盖也不追加", () => {
    idSeq = 0;
    const history: ChatMessage[] = [{ id: "a-old", role: "assistant", text: "旧回答", status: "done" }];
    const next = mergeKernelReplay(
      history,
      { userText: "", text: "另一轮的正文", running: false, startedAt: 1, lastSeq: 2 },
      { id },
    );
    expect(next).toBe(history);
  });

  it("本轮刚开跑还没有正文 → 也先立流式占位（否则后续 delta 会写进上一条旧气泡）", () => {
    idSeq = 0;
    const history: ChatMessage[] = [{ id: "a-old", role: "assistant", text: "旧回答", status: "done" }];
    const next = mergeKernelReplay(
      history,
      { userText: "新问题", text: "", running: true, startedAt: 5, lastSeq: 9 },
      { id },
    );
    expect(next).toHaveLength(3);
    expect(next[1]).toMatchObject({ role: "user", text: "新问题" });
    expect(next[2]).toMatchObject({ role: "assistant", text: "", status: "streaming" });
    // 占位立好之后，delta 只会落进占位，不会回写旧回答。
    const afterDelta = appendKernelDelta(next, "第一段", { tailSeq: 1 });
    expect(afterDelta[0]).toEqual(history[0]);
    expect(afterDelta[2]?.text).toBe("第一段");
  });
});
