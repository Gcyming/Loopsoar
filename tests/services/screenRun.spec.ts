import { describe, expect, it } from "vitest";
import type { LlmChunk, LlmClient } from "../../packages/core/src/llm/index.ts";
import type { Outcome, Stamp } from "../../packages/core/src/screen/index.ts";
import {
  ScreenRun,
  feedback,
  type ScreenObservation,
  type ScreenRunHost,
  type ScreenVerification,
} from "../../packages/services/src/screenRun.ts";
import {
  compactScreenProgress,
  screenProgressText,
  shouldBreakScreenLoop,
} from "../../packages/services/src/screenProgress.ts";

function stamp(frame: number, capturedMs = frame * 10): Stamp {
  return {
    sessionId: "sess-1",
    runId: "run-1",
    revision: 0,
    epoch: 1,
    scopeId: "scope-1",
    surface: { kind: "browser", tabId: "tab-1", contentsId: 7, nav: 1, refs: 1 },
    geometry: 1,
    focus: 1,
    policy: 1,
    observation: frame,
    frame,
    capturedMs,
  };
}

function observation(frame = 1): ScreenObservation {
  return {
    stamp: stamp(frame),
    summary: "可见一个确认按钮",
  };
}

function host(overrides: Partial<ScreenRunHost> = {}): ScreenRunHost & {
  dispatched: Array<{ command: unknown; stamp: Stamp }>;
  observed: number;
} {
  const dispatched: Array<{ command: unknown; stamp: Stamp }> = [];
  return {
    dispatched,
    observed: 0,
    async observe() {
      this.observed += 1;
      return observation(this.observed);
    },
    commandOptions: () => ({
      capabilities: ["click", "done", "wait", "crop"],
      refs: ["#e1"],
      allowNavigation: () => false,
    }),
    async dispatch(stamp, command) {
      dispatched.push({ command, stamp });
      return {
        delivery: "delivered_unverified",
        code: "DELIVERED_UNVERIFIED",
        evidence: [],
      };
    },
    async verify(_stamp, _outcome, after) {
      return { started: after + 1, matches: true, proven: true };
    },
    ...overrides,
  };
}

class ScriptedLlm implements LlmClient {
  constructor(private readonly scripts: LlmChunk[][]) {}
  private index = 0;

  async *invoke(): AsyncIterable<LlmChunk> {
    const chunks = this.scripts[this.index++] ?? [{ kind: "done" as const }];
    for (const chunk of chunks) yield chunk;
  }
}

describe("屏幕运行验收反馈", () => {
  it("晚到旧截图或未证明结果不能升级成 verified", () => {
    expect(feedback(90, 85, true, true)).toBe("delivered_unverified");
    expect(feedback(90, 92, true, false)).toBe("delivered_unverified");
    expect(feedback(90, 92, true, true)).toBe("verified");
  });
});

describe("ScreenRun 假流闭环", () => {
  it("目标被遮挡或歧义时直接阻断，不把未输入记成普通未验证后继续尝试", async () => {
    for (const code of ["TARGET_OCCLUDED", "TARGET_AMBIGUOUS"]) {
      const fakeHost = host({
        async dispatch() {
          return { delivery: "not_sent", code, evidence: [] };
        },
      });
      const llm = new ScriptedLlm([[
        { kind: "text", text: '{"op":"click","target":{"ref":"#e1"}}\n' },
        { kind: "done" },
      ]]);
      const run = new ScreenRun({
        runId: "run-1",
        sessionId: "sess-1",
        llm,
        host: fakeHost,
      });
      const result = await run.run("点击");
      expect(result).toMatchObject({ status: "blocked", reason: code });
    }
  });

  it("首个完整 JSONL 动作立即派发，动作验证后仍需 done 才能结束", async () => {
    const fakeHost = host({
      async verify(_stamp, _outcome, after) {
        return { started: after + 1, matches: true, proven: true };
      },
    });
    const llm = new ScriptedLlm([
      [
        { kind: "reasoning", text: "内部推理不可进入状态" },
        { kind: "usage", tokens: 12, inputTokens: 8, outputTokens: 4 },
        { kind: "text", text: '{"op":"click","target":{"ref":"#e1"' },
        { kind: "text", text: '}}\n{"op":"done"}\n' },
        { kind: "done" },
      ],
      [
        { kind: "text", text: '{"op":"done"}\n' },
        { kind: "done" },
      ],
    ]);
    const run = new ScreenRun({ runId: "run-1", sessionId: "sess-1", llm, host: fakeHost });
    const result = await run.run("点击确认按钮");
    expect(result).toMatchObject({
      status: "done",
      actions: 1,
      decisions: 2,
      usage: { totalTokens: 12, inputTokens: 8, outputTokens: 4 },
    });
    expect(fakeHost.dispatched).toHaveLength(1);
    expect(fakeHost.dispatched[0]!.command).toEqual({
      op: "click",
      target: { ref: "#e1" },
    });
    expect(JSON.stringify(result)).not.toContain("内部推理");
  });

  it("不等待永不结束的模型流尾部；动作换行后立即启动派发", async () => {
    let dispatchStarted = false;
    const stuck: LlmClient = {
      async *invoke() {
        yield { kind: "text", text: '{"op":"click","target":{"ref":"#e1"}}\n' };
        await new Promise<void>(() => undefined);
      },
    };
    const fakeHost = host({
      async dispatch(stamp, command) {
        dispatchStarted = true;
        fakeHost.dispatched.push({ command, stamp });
        return { delivery: "not_sent", code: "APPROVAL_DENIED", evidence: [] };
      },
    });
    const run = new ScreenRun({
      runId: "run-1",
      sessionId: "sess-1",
      llm: stuck,
      host: fakeHost,
    });
    const result = await Promise.race([
      run.run("点击"),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("stuck")), 120)),
    ]);
    expect(dispatchStarted).toBe(true);
    expect(result.status).toBe("blocked");
    expect(result.reason).toBe("APPROVAL_DENIED");
  });

  it("旧观察即使视觉匹配也不能验收，最终只报告未验证", async () => {
    const fakeHost = host({
      async verify() {
        return { started: 1, matches: true, proven: true };
      },
    });
    const llm = new ScriptedLlm([
      [
        { kind: "text", text: '{"op":"click","target":{"ref":"#e1"}}\n' },
        { kind: "done" },
      ],
      [
        { kind: "text", text: '{"op":"done"}\n' },
        { kind: "done" },
      ],
      [
        { kind: "text", text: '{"op":"done"}\n' },
        { kind: "done" },
      ],
    ]);
    const run = new ScreenRun({ runId: "run-1", sessionId: "sess-1", llm, host: fakeHost });
    const result = await run.run("点击");
    expect(result.status).toBe("unverified");
    expect(fakeHost.dispatched[0]!.command).toMatchObject({ op: "click" });
  });

  it("tool_call、空响应和模型错误关闭当前观察，不执行动作", async () => {
    for (const chunks of [
      [
        { kind: "tool_call", toolCall: { id: "c1", name: "evil", args: {} } },
        { kind: "done" },
      ],
      [{ kind: "done" }],
      [{ kind: "error", message: "upstream failed" }, { kind: "done" }],
    ] satisfies LlmChunk[][]) {
      const fakeHost = host();
      const run = new ScreenRun({
        runId: "run-1",
        sessionId: "sess-1",
        llm: new ScriptedLlm([chunks]),
        host: fakeHost,
      });
      const result = await run.run("目标");
      expect(result.status).toBe("error");
      expect(fakeHost.dispatched).toEqual([]);
    }
  });

  it("取消信号在规划中立即停止且不派发，动作预算也会终止循环", async () => {
    const controller = new AbortController();
    const blocking: LlmClient = {
      async *invoke() {
        await new Promise<void>((resolve) => {
          controller.signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    };
    const fakeHost = host();
    const running = new ScreenRun({
      runId: "run-1",
      sessionId: "sess-1",
      llm: blocking,
      host: fakeHost,
    }).run("目标", controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    const cancelled = await running;
    expect(cancelled.status).toBe("aborted");
    expect(fakeHost.dispatched).toEqual([]);
  });

  it("每会话动作达到预算上限即停止，不继续请求模型", async () => {
    const fakeHost = host({
      async dispatch(stamp, command) {
        fakeHost.dispatched.push({ command, stamp });
        return { delivery: "not_sent", code: "NO_EFFECT", evidence: [] };
      },
    });
    const llm = new ScriptedLlm(
      Array.from({ length: 5 }, () => [
        { kind: "text" as const, text: '{"op":"click","target":{"ref":"#e1"}}\n' },
        { kind: "done" as const },
      ]),
    );
    const run = new ScreenRun({
      runId: "run-1",
      sessionId: "sess-1",
      llm,
      host: fakeHost,
      maxActions: 2,
      maxDecisions: 5,
      maxWallMs: 10_000,
    });
    const result = await run.run("循环");
    expect(result.status).toBe("budget");
    expect(fakeHost.dispatched.length).toBeLessThanOrEqual(2);
  });

  it("默认长任务预算在 36 个无效动作后硬停，不继续请求第 37 次模型", async () => {
    let serial = 0;
    const fakeHost = host({
      commandSignature: () => `unique-${++serial}`,
      async dispatch(stamp, command) {
        fakeHost.dispatched.push({ command, stamp });
        return { delivery: "not_sent", code: "NO_EFFECT", evidence: [] };
      },
    });
    let calls = 0;
    const llm: LlmClient = {
      async *invoke(): AsyncIterable<LlmChunk> {
        calls += 1;
        yield { kind: "text", text: '{"op":"click","target":{"ref":"#e1"}}\n' };
      },
    };
    const result = await new ScreenRun({
      runId: "run-1",
      sessionId: "sess-1",
      llm,
      host: fakeHost,
    }).run("永远不生效的长任务");
    expect(result).toMatchObject({ status: "budget", actions: 36, decisions: 36 });
    expect(fakeHost.dispatched).toHaveLength(36);
    expect(calls).toBe(36);
  });

  it("crop 结束当前观察且不触发全帧验收，下一轮直接读取裁剪结果", async () => {
    let verifies = 0;
    const fakeHost = host({
      async dispatch(stamp, command) {
        fakeHost.dispatched.push({ command, stamp });
        return { delivery: "delivered_unverified", code: "CROP_READY", evidence: [] };
      },
      async verify(stamp, outcome, after) {
        verifies += 1;
        return { started: after + 1, matches: true, proven: outcome.code === "DONE_REQUESTED" };
      },
    });
    const llm = new ScriptedLlm([
      [{ kind: "text", text: '{"op":"crop","target":{"ref":"#e1"}}\n' }, { kind: "done" }],
      [{ kind: "text", text: '{"op":"done"}\n' }, { kind: "done" }],
    ]);
    const result = await new ScreenRun({
      runId: "run-1",
      sessionId: "sess-1",
      llm,
      host: fakeHost,
    }).run("先放大目标再确认");
    expect(result.status).toBe("done");
    expect(fakeHost.dispatched).toHaveLength(1);
    expect(verifies).toBe(1);
  });

  it("连续观察 11 后再到 12，迟到观察 11 失去规划与保留动作资格", async () => {
    const fakeHost = host();
    const run = new ScreenRun({
      runId: "run-1",
      sessionId: "sess-1",
      llm: new ScriptedLlm([]),
      host: fakeHost,
    });
    const signal = new AbortController().signal;
    const oldObservation = await run.observe(signal);
    const latestObservation = await run.observe(signal);
    expect(oldObservation.stamp.frame).toBe(1);
    expect(latestObservation.stamp.frame).toBe(2);
    expect(() => run.plan(oldObservation.stamp, signal)).toThrow("OBSERVATION_MISSING");
    expect(() => run.plan(latestObservation.stamp, signal)).not.toThrow();
  });

  it("压缩进度只保留用户约束、已证实事实、未决副作用与最近步骤", () => {
    const memory = {
      constraints: ["不得提交订单", "只操作测试账户"],
      verified: Array.from({ length: 12 }, (_, index) => `已核实步骤 ${index + 1}`),
      pending: ["上一步点击可能已提交，需要重新观察"],
      recent: Array.from({ length: 12 }, (_, index) => `最近动作 ${index + 1} ${"细节".repeat(40)}`),
    };
    const before = screenProgressText(memory);
    const compacted = compactScreenProgress(memory, 560);
    const after = screenProgressText(compacted);
    expect(before.length).toBeGreaterThan(504);
    expect(after.length).toBeLessThanOrEqual(280);
    expect(after).toContain("不得提交订单");
    expect(after).toContain("上一步点击可能已提交");
    expect(after).toContain("最近动作 12");
    expect(after).not.toContain("已核实步骤 5");
  });

  it("循环检测覆盖同动作三次与 A/B 两轮，且不把重新分配的 ref 当新目标", () => {
    expect(shouldBreakScreenLoop(["click:row-2", "click:row-2", "click:row-2"])).toBe(true);
    expect(shouldBreakScreenLoop(["click:row-2", "click:row-2"])).toBe(false);
    expect(shouldBreakScreenLoop(["click:a", "scroll:down", "click:a", "scroll:down"])).toBe(true);
    expect(shouldBreakScreenLoop(["click:a", "scroll:down", "click:a", "scroll:up"])).toBe(false);
  });

  it("连续同动作且没有进展时停止输入，先只读复盘再由新步继续", async () => {
    const prompts: string[] = [];
    const signatures: string[] = [];
    const fakeHost = host({
      commandSignature: () => "click:row-2",
      async dispatch(stamp, command) {
        fakeHost.dispatched.push({ command, stamp });
        return { delivery: "not_sent", code: "NO_EFFECT", evidence: [] };
      },
    });
    const llm: LlmClient = {
      async *invoke(req) {
        prompts.push(JSON.stringify(req.messages));
        const index = prompts.length;
        if (index <= 3) {
          signatures.push("plan");
          yield { kind: "text" as const, text: '{"op":"click","target":{"ref":"#e1"}}\n' };
          yield { kind: "done" as const };
          return;
        }
        if (index === 4) {
          yield { kind: "text" as const, text: '{"subgoal":"先核对是否被遮挡"}' };
          yield { kind: "done" as const };
          return;
        }
        if (index === 5) {
          yield { kind: "text" as const, text: '{"op":"done"}\n' };
          yield { kind: "done" as const };
          return;
        }
        yield { kind: "text" as const, text: '{"matches":true,"proven":true}' };
        yield { kind: "done" as const };
      },
    };
    fakeHost.verify = async (_stamp, _outcome, after) => ({
      started: after + 1,
      matches: true,
      proven: true,
    });
    const run = new ScreenRun({
      runId: "run-1",
      sessionId: "sess-1",
      llm,
      host: fakeHost,
      maxDecisions: 8,
    });
    const result = await run.run("点击正确的行");
    expect(prompts).toHaveLength(5);
    expect(result).toMatchObject({ status: "done", reason: "VERIFIED" });
    expect(fakeHost.dispatched).toHaveLength(2);
    expect(prompts[3]).toContain("只读复盘");
    expect(prompts[4]).toContain("先核对是否被遮挡");
  });

  it("复盘失败或反复循环时安全阻断，不继续发送动作", async () => {
    const fakeHost = host({
      commandSignature: () => "click:same",
      async dispatch(stamp, command) {
        fakeHost.dispatched.push({ command, stamp });
        return { delivery: "not_sent", code: "NO_EFFECT", evidence: [] };
      },
    });
    let calls = 0;
    const llm: LlmClient = {
      async *invoke(req) {
        calls += 1;
        const text = JSON.stringify(req.messages);
        if (text.includes("只读复盘")) {
          yield { kind: "text" as const, text: "不是 JSON" };
          yield { kind: "done" as const };
          return;
        }
        yield { kind: "text" as const, text: '{"op":"click","target":{"ref":"#e1"}}\n' };
        yield { kind: "done" as const };
      },
    };
    const run = new ScreenRun({
      runId: "run-1",
      sessionId: "sess-1",
      llm,
      host: fakeHost,
      maxDecisions: 8,
    });
    const result = await run.run("点击");
    expect(result.status).toBe("blocked");
    expect(result.reason).toBe("LOOP_REVIEW_FAILED");
    expect(fakeHost.dispatched).toHaveLength(2);
    expect(calls).toBe(4);
  });
});
