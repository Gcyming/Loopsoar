/**
 * ChatService × 器魂·实践层接线契约。
 *
 * 验的是**接线**，不是算法（算法在 tests/soulPraxis.spec.ts）：
 *   · 没注入卡 → volatile 里一个字都不加（主链路行为不变）
 *   · 注入了 → 指令进 volatile，且带口径要求
 *   · 判定进 progress.soul.praxis，验收测试能断言
 *   · 自证卡被拒收，且拒收张数报进 progress（不静默）
 *   · 规则账跨轮累积 —— 不交回壳层的话，refuted 罚不到下一次
 *   · 卡坏了不拖垮这一轮，但留痕迹
 *   · 器魂总开关关掉时，卡也不生效
 */
import { describe, expect, it } from "vitest";
import type { LlmChunk, LlmClient, LlmRequest } from "../../packages/core/src/llm/index.ts";
import { ChatService } from "../../packages/services/src/chat.ts";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { SandboxManager } from "../../packages/core/src/sandbox.ts";
import { createNodePlatform } from "../../packages/core/src/platform/node.ts";
import type { PraxisCard, PraxisRuleRow } from "../../packages/core/src/soul/index.ts";

class RecordingLlm implements LlmClient {
  requests: LlmRequest[] = [];
  async *invoke(req: LlmRequest): AsyncIterable<LlmChunk> {
    this.requests.push(req);
    yield { kind: "text", text: "好。" };
    yield { kind: "done" };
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
}

const card = (over: Partial<PraxisCard> = {}): PraxisCard => ({
  id: "eagle",
  subject: "eagle",
  features: { "is(eagle,bird)": true, "lives(eagle,antarctic)": false },
  expected: true,
  source: "external_observation",
  ...over,
});

/** 三张卡：鹰与麻雀会飞（训练），企鹅不会飞（留出）。 */
const BIRDS: PraxisCard[] = [
  card(),
  card({ id: "sparrow", subject: "sparrow", features: { "is(sparrow,bird)": true, "lives(sparrow,antarctic)": false } }),
  card({
    id: "penguin",
    subject: "penguin",
    features: { "is(penguin,bird)": true, "lives(penguin,antarctic)": true },
    expected: false,
    holdout: true,
  }),
];

interface MakeOpts {
  cards?: PraxisCard[];
  hypotheses?: { expr: string }[];
  ledger?: Record<string, PraxisRuleRow>;
  onLedger?: (l: Record<string, PraxisRuleRow>) => void;
  soulEnabled?: () => boolean;
  throwOnCards?: boolean;
  debug?: string[];
}

function makeService(llm: RecordingLlm, o: MakeOpts = {}) {
  return new ChatService({
    llm,
    platform: createNodePlatform(),
    registry: new ToolRegistry(),
    sandbox: new SandboxManager(),
    ...(o.soulEnabled ? { soulEnabled: o.soulEnabled } : {}),
    ...(o.throwOnCards || o.cards
      ? {
          getSoulPraxis: () => {
            if (o.throwOnCards) throw new Error("boom");
            return { cards: o.cards, hypotheses: o.hypotheses ?? [{ expr: "is(subject,bird)" }] };
          },
        }
      : {}),
    ...(o.ledger ? { getSoulPraxisLedger: () => o.ledger } : {}),
    ...(o.onLedger ? { setSoulPraxisLedger: o.onLedger } : {}),
    ...(o.debug ? { loopDebug: (tag: string) => o.debug!.push(tag) } : {}),
  });
}

describe("器魂·实践层接线", () => {
  it("没注入卡：volatile 里一个字都不加（主链路不变）", async () => {
    const llm = new RecordingLlm();
    await makeService(llm).stream({ message: "企鹅会飞吗" });
    expect(llm.userTextAt(0)).not.toContain("【实践】");
  });

  it("注入了卡：指令进 volatile，并要求带口径", async () => {
    const llm = new RecordingLlm();
    await makeService(llm, {
      cards: BIRDS,
      hypotheses: [{ expr: "not(lives(subject,antarctic))" }],
    }).stream({ message: "企鹅会飞吗" });
    const text = llm.userTextAt(0);
    expect(text).toContain("【实践】");
    expect(text).toContain("在这些卡上成立");
  });

  it("有反例的规则：指令里点明「被反例打掉」", async () => {
    const llm = new RecordingLlm();
    await makeService(llm, { cards: BIRDS, hypotheses: [{ expr: "is(subject,bird)" }] }).stream({
      message: "企鹅会飞吗",
    });
    const text = llm.userTextAt(0);
    expect(text).toContain("被反例打掉");
    expect(text).toContain("不要再拿它当依据");
  });

  it("自证卡被拒收，且在指令里明说（不静默）", async () => {
    const llm = new RecordingLlm();
    await makeService(llm, {
      cards: [...BIRDS, card({ id: "her", source: "her_facts" })],
      hypotheses: [{ expr: "not(lives(subject,antarctic))" }],
    }).stream({ message: "企鹅会飞吗" });
    expect(llm.userTextAt(0)).toContain("自证不算验证");
  });

  it("规则账跨轮累积：不交回壳层的话 refuted 罚不到下一次", async () => {
    let ledger: Record<string, PraxisRuleRow> | undefined;
    const mk = () =>
      makeService(new RecordingLlm(), {
        cards: BIRDS,
        hypotheses: [{ expr: "is(subject,bird)" }],
        ledger,
        onLedger: (l) => {
          ledger = l;
        },
      });
    await mk().stream({ message: "企鹅会飞吗" });
    const first = ledger!["is(subject,bird)"]!;
    expect(first.trials).toBe(1);
    await mk().stream({ message: "企鹅会飞吗" });
    const second = ledger!["is(subject,bird)"]!;
    expect(second.trials).toBe(2);
    expect(second.confidence).toBeLessThan(first.confidence);
  });

  it("卡坏了不拖垮这一轮，但留痕迹", async () => {
    const llm = new RecordingLlm();
    const debug: string[] = [];
    await makeService(llm, { throwOnCards: true, debug }).stream({ message: "企鹅会飞吗" });
    expect(llm.requests.length).toBeGreaterThan(0);
    expect(llm.userTextAt(0)).not.toContain("【实践】");
    expect(debug).toContain("soul-praxis-error");
  });

  it("器魂总开关关掉时，卡也不生效", async () => {
    const llm = new RecordingLlm();
    await makeService(llm, {
      cards: BIRDS,
      hypotheses: [{ expr: "not(lives(subject,antarctic))" }],
      soulEnabled: () => false,
    }).stream({ message: "企鹅会飞吗" });
    expect(llm.userTextAt(0)).not.toContain("【实践】");
  });
});
