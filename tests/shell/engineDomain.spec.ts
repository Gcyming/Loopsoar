/**
 * engine 域：一次采样回答两件事（机器在跑什么 + 小芽学到了什么）。
 *
 * 守的重点不是字段存在，而是**同刻性**：所有数字都来自同一次调用，
 * 不能出现 UI 分别去问导致的自相矛盾快照。
 *
 * 走真实 handleTrusted（含契约 manifest 校验与重复注册检测），不 mock 掉它——
 * 那条校验被 mock 掉时，"通道没登记进契约"这类问题就测不出来。
 */
import { beforeEach, describe, expect, it } from "vitest";
import { registerEngineDomain } from "../../packages/shell/src/main/domains/engine.ts";
import { __resetHandlerRegistryForTests, getHandlerRegistry } from "../../packages/shell/src/main/trustedIpc.ts";

/** 用最小 deps 注册一次，返回调用入口（handler 是 async，调用要 await）。 */
function mount(over: Record<string, unknown>): (payload?: unknown) => Promise<unknown> {
  __resetHandlerRegistryForTests();
  registerEngineDomain({ ipc: { handle: () => undefined }, audit: () => undefined, ...over } as never);
  const entry = getHandlerRegistry().get("engine:status");
  if (!entry) throw new Error("engine:status 未注册");
  // sender 帧必须是受信来源（loopsoar://）：走真实包装器，不绕过四要素校验。
  return (payload) => Promise.resolve(entry.handler({ senderFrame: { url: "loopsoar://index.html" } }, payload));
}

function base(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kernel: { list: () => ["s1", "s2"], log: { lastSeq: () => 42, retainedFrom: () => 0 } },
    loopRuntime: { list: () => ({ loops: [{ id: "builtin" }], activeId: "builtin" }) },
    registry: { list: () => [{ permissions: { read: true } }, { permissions: { read: true, write: true } }] },
    sessions: { list: () => [{}, {}] },
    runLog: { statsSnapshot: () => ({ written: 5, failed: 0 }) },
    spills: { stats: () => ({ written: 3 }) },
    ...over,
  };
}

beforeEach(() => {
  __resetHandlerRegistryForTests();
});

describe("engine:status", () => {
  it("把内核 / loop / 工具面 / 会话 / 落盘压成一份快照", async () => {
    const call = mount(base({ version: "0.1.0", now: () => 10_000, startedAt: () => 5_000 }));
    const view = (await call()) as { rows: { key: string; value: string }[] };
    const value = (key: string): string | undefined => view.rows.find((row) => row.key === key)?.value;
    expect(value("kernel.events")).toContain("42");
    expect(value("sessions.stored")).toBe("2");
    expect(value("loop.active")).toBe("builtin");
    expect(value("uptime")).toBe("5 秒");
    expect(value("version")).toBe("0.1.0");
  });

  it("小芽摘要来自她自己的账本（insight 样本不足为 null，不是 0）", async () => {
    const call = mount(
      base({
        soulLedger: {
          state: () => ({ version: 1, ledger: { "is(a,b)": { expr: "is(a,b)", trials: 3 } }, pending: [], doubts: [], observations: [] }),
          divergences: () => [],
          corrupt: () => [],
        },
        soulGaps: { ledger: () => ({ entries: [{}, {}] }) },
        soulSignals: () => ({ ruleCandidates: 4, memoryMergeable: 1, skillCandidates: 0 }),
      }),
    );
    const view = (await call()) as { soul: Record<string, unknown> };
    expect(view.soul.rules).toBe(1);
    expect(view.soul.insight).toBeNull();
    expect(view.soul.gapBacklog).toBe(2);
    expect(view.soul.backlogs).toEqual({ rules: 4, memory: 1, skills: 0 });
  });

  it("装配缺失时也不抛（诊断面板本身不能成为故障源）", async () => {
    const call = mount(base());
    const view = (await call()) as { soul: { rules: number; insight: number | null } };
    expect(view.soul.rules).toBe(0);
    expect(view.soul.insight).toBeNull();
  });

  it("没有 active loop → 快照自带 bad（Agent 跑不起来这件事要被看见）", async () => {
    const call = mount(base({ loopRuntime: { list: () => ({ loops: [], activeId: null }) } }));
    const view = (await call()) as { bad: number };
    expect(view.bad).toBeGreaterThan(0);
  });
});
