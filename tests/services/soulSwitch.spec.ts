/**
 * 小芽总开关：关掉之后她**什么都做不了**。
 *
 * 为什么必须走真 ChatService：上一版这个文件是"本地复刻一遍接线判断再断言"——
 * 那种测试永远绿：它证明的是"我理解的逻辑自洽"，不是"chat.ts 真的这么接"。
 * 真实接线写错（例如开关只挡了界面没挡 loop）时，复刻版照样通过。
 * 所以这里断言的是 runLoop 拿到的**真实 input**。
 */
import { describe, expect, it } from "vitest";
import { MockLlmClient } from "../../packages/core/src/llm/index.ts";
import { ChatService, type ChatLoopRunner } from "../../packages/services/src/chat.ts";
import type { LoopsoarPlatform } from "../../packages/core/src/platform/index.ts";

function fakePlatform(): LoopsoarPlatform {
  return { fs: { exists: async () => true } } as unknown as LoopsoarPlatform;
}

function usage() {
  return { rounds: 1, toolCalls: 0, totalTokens: 0, wallClockMs: 0 };
}

/** 跑一轮，把 runLoop 实际收到的 input 抓出来。 */
async function capture(opts: {
  soulEnabled?: () => boolean;
  getSoulSignals?: () => { ruleCandidates?: number };
  message?: string;
}): Promise<Parameters<ChatLoopRunner>[0]> {
  let captured: Parameters<ChatLoopRunner>[0] | null = null;
  const service = new ChatService({
    llm: new MockLlmClient(),
    platform: fakePlatform(),
    runLoop: async (input) => {
      captured = input;
      return { status: "done", reason: "captured", finalText: "ok", usage: usage() };
    },
    ...(opts.soulEnabled ? { soulEnabled: opts.soulEnabled } : {}),
    ...(opts.getSoulSignals ? { getSoulSignals: opts.getSoulSignals } : {}),
  });
  await service.stream({ message: opts.message ?? "帮我改个文件", sessionId: "sess-switch" });
  if (!captured) throw new Error("runLoop 没有被调用");
  return captured;
}

describe("小芽总开关（走真 ChatService）", () => {
  it("开着 → advice 回调按信号产生建议", async () => {
    const input = await capture({
      soulEnabled: () => true,
      getSoulSignals: () => ({ ruleCandidates: 9 }),
    });
    expect(input.advice).toBeTypeOf("function");
    const items = await input.advice!({ round: 0 });
    expect(items.length).toBeGreaterThan(0);
  });

  it("关掉 → 连 advice 回调都不接（不是回调里再判断一次）", async () => {
    const input = await capture({
      soulEnabled: () => false,
      getSoulSignals: () => ({ ruleCandidates: 9 }),
    });
    // 关键断言：回调整个不存在。若只是"回调里返回空数组"，这里会是 function。
    expect(input.advice).toBeUndefined();
  });

  it("关掉 → 也不注入求索指令（工具面收窄之外的另一半）", async () => {
    const on = await capture({ soulEnabled: () => true, message: "萤火虫为什么会发光" });
    const off = await capture({ soulEnabled: () => false, message: "萤火虫为什么会发光" });
    const textOn = on.messages.map((m) => String(m.content)).join("\n");
    const textOff = off.messages.map((m) => String(m.content)).join("\n");
    expect(textOn).toContain("【求索");
    expect(textOff).not.toContain("【求索");
  });

  it("未注入 soulEnabled（老配置）→ 视为开着", async () => {
    const input = await capture({ getSoulSignals: () => ({ ruleCandidates: 9 }) });
    expect(input.advice).toBeTypeOf("function");
  });
});
