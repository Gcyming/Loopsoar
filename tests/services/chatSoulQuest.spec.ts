/**
 * ChatService × 求索接线契约。
 *
 * 验的是「求索轮有没有真的把『去查』这件事说给执行方」：
 *   · quest 模式 → volatile 里出现【求索】指令，且带上具体缺口
 *   · companion / delegate → 不出现（闲聊与干活不该被塞检索任务）
 *   · 没注入 gaps → 退化为通用求索指令，仍可用（不静默失效）
 *   · 指令里三条诚实要求必须在场（先查再答 / 区分声称与核验 / 查不到就说查不到）
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { LlmChunk, LlmClient, LlmRequest } from "../../packages/core/src/llm/index.ts";
import { ChatService } from "../../packages/services/src/chat.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { SandboxManager } from "../../packages/core/src/sandbox.ts";
import { createNodePlatform } from "../../packages/core/src/platform/node.ts";
import type { SoulGaps } from "../../packages/core/src/soul/index.ts";

class RecordingLlm implements LlmClient {
  requests: LlmRequest[] = [];
  constructor(private readonly script: LlmChunk[][]) {}
  async *invoke(req: LlmRequest): AsyncIterable<LlmChunk> {
    this.requests.push(req);
    for (const chunk of this.script.shift() ?? [{ kind: "done" as const }]) yield chunk;
  }
  /** 第 n 次请求里最后一条 user 消息的正文（volatile 就拼在这里）。 */
  userTextAt(n: number): string {
    const msgs = this.requests[n]?.messages ?? [];
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i]!;
      if (m.role === "user") {
        return typeof m.content === "string" ? m.content : JSON.stringify(m.content);
      }
    }
    return "";
  }
  toolsAt(n: number): string[] {
    return (this.requests[n]?.tools ?? []).map((t) => t.name).sort();
  }
}

function oneShot(text = "ok"): RecordingLlm {
  return new RecordingLlm([[{ kind: "text", text }, { kind: "done" }]]);
}

function registry(): ToolRegistry {
  const r = new ToolRegistry();
  for (const name of ["web_search", "web_fetch", "file_read", "browser_navigate", "todo_write"]) {
    r.register({
      name,
      description: name,
      permissions: { read: true },
      schema: z.object({}),
      execute: async () => ({ ok: true, content: name }),
    });
  }
  return r;
}

const GAPS: SoulGaps = {
  unknown_terms: [{ term: "珊瑚", count: 2, source: "unknown_pool" }],
  quest_questions: [{ question: "恐龙为什么会灭绝", source: "quest_queue", priority: 0.9, status: "pending" }],
  self_wants: [{ question: "萤火虫会发光吗", attempts: 1 }],
};

function makeService(llm: RecordingLlm, gaps?: SoulGaps) {
  return new ChatService({
    llm,
    platform: createNodePlatform(),
    registry: registry(),
    sandbox: new SandboxManager(),
    ...(gaps ? { getSoulGaps: () => gaps } : {}),
  });
}

describe("求索轮：把『去查』说给执行方", () => {
  it("quest 模式 → volatile 里出现【求索】指令", async () => {
    const llm = oneShot();
    await makeService(llm, GAPS).stream({ message: "恐龙为什么会灭绝" });

    const text = llm.userTextAt(0);
    expect(text).toContain("【求索】");
    expect(text).toContain("先查再答");
  });

  it("指令里带上了具体缺口，不是一句空话", async () => {
    const llm = oneShot();
    await makeService(llm, GAPS).stream({ message: "恐龙为什么会灭绝" });

    const text = llm.userTextAt(0);
    // 珊瑚 / 恐龙 / 萤火虫 三个缺口至少有一个被点名
    const named = ["珊瑚", "恐龙", "萤火虫"].filter((t) => text.includes(t));
    expect(named.length).toBeGreaterThan(0);
  });

  it("三条诚实要求都在场", async () => {
    const llm = oneShot();
    await makeService(llm, GAPS).stream({ message: "恐龙为什么会灭绝" });
    const text = llm.userTextAt(0);
    expect(text).toContain("先查再答");
    expect(text).toMatch(/页面这么说|已核验/);
    expect(text).toContain("查不到就说查不到");
  });

  it("闲聊轮不该被塞检索任务", async () => {
    const llm = oneShot();
    await makeService(llm, GAPS).stream({ message: "你好呀" });
    expect(llm.userTextAt(0)).not.toContain("【求索】");
  });

  it("代劳轮不该被塞检索任务（她要干活，不是查资料）", async () => {
    const llm = oneShot();
    await makeService(llm, GAPS).stream({ message: "帮我把这个网页的表格整理成 excel" });
    expect(llm.userTextAt(0)).not.toContain("【求索】");
  });

  it("没注入 gaps → 退化为通用求索指令，仍可用（不静默失效）", async () => {
    const llm = oneShot();
    await makeService(llm).stream({ message: "恐龙为什么会灭绝" });
    const text = llm.userTextAt(0);
    expect(text).toContain("【求索】");
    expect(text).toContain("先查再答");
  });

  it("求索轮的工具面包含 research 两把", async () => {
    const llm = oneShot();
    await makeService(llm, GAPS).stream({ message: "恐龙为什么会灭绝" });
    const tools = llm.toolsAt(0);
    expect(tools).toContain("web_search");
    expect(tools).toContain("web_fetch");
  });

  it("求索判断进时间线：soul.quest=true", async () => {
    const llm = oneShot();
    const seen: Record<string, unknown>[] = [];
    await makeService(llm, GAPS).stream({ message: "恐龙为什么会灭绝" }, (item) => {
      if (item.meta?.type !== "progress") return;
      try {
        const data = JSON.parse(item.content) as { soul?: Record<string, unknown> };
        if (data.soul) seen.push(data.soul);
      } catch {
        /* 忽略 */
      }
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[0]!.quest).toBe(true);
    expect(seen[0]!.mode).toBe("quest");
  });
});
