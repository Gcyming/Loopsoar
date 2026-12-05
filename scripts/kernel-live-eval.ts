/**
 * 真实模型评测入口（对应能力对标里的缺口 E：内核在**真模型长任务**下没被测过）。
 *
 * 与 kernel-eval.ts 的分工：
 *   · kernel-eval.ts  —— 离线、确定、毫秒级：守护内核不变量（并发顺序/审批/压缩切点…）；
 *   · 本文件          —— 在线、不确定、分钟级：守护「真模型跑完一轮/多轮后，事件日志依然完整」。
 *
 * 判据（失败即有 bug，不是"模型不听话"）：
 *   1. 工具轮：模型发了工具调用 → 日志里必须有同 id 的 tool/result（不能只记调用不记结果）；
 *   2. 多轮目标：GoalRunner 的停止原因落在允许集合内，且轮次/用量被真实累加；
 *   3. 长任务：同一会话连续多轮，seq 连续无断号（断号 = 日志丢事件，客户端会漏内容）。
 *
 * 未配置端点时 **明确 skip**（打印启用方式，退出码 0）；加 --require 时未配置退出码 2。
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/kernel-live-eval.ts
 *   node node_modules/tsx/dist/cli.mjs scripts/kernel-live-eval.ts --base-url=http://127.0.0.1:4319 --model=fake
 *   LOOPSOAR_LIVE_BASE_URL=… LOOPSOAR_LIVE_MODEL=… LOOPSOAR_LIVE_API_KEY=… node …/kernel-live-eval.ts
 */
import { ChatService } from "../packages/services/src/chat.ts";
import { ToolRegistry } from "../packages/core/src/tools/registry.ts";
import { registerBuiltinMinimal } from "../packages/core/src/tools/builtin.ts";
import { SandboxManager } from "../packages/core/src/sandbox.ts";
import { createNodePlatform } from "../packages/core/src/platform/node.ts";
import { createAnthropicClient } from "../packages/core/src/llm/anthropic.ts";
import { createOpenAiClient } from "../packages/core/src/llm/openai.ts";
import {
  analyzeLiveLog,
  check,
  EngineKernel,
  formatEvalReport,
  formatLiveEvalPlan,
  GoalRunner,
  resolveLiveEvalConfig,
  runEvalSuite,
  type EvalCheck,
  type EvalScenario,
} from "../packages/core/src/engine/index.ts";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const hit = args.find((arg) => arg.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : undefined;
};
const requireLive = args.includes("--require");

const config = resolveLiveEvalConfig(process.env, {
  ...(flag("base-url") ? { baseUrl: flag("base-url")! } : {}),
  ...(flag("model") ? { model: flag("model")! } : {}),
  ...(flag("api-key") ? { apiKey: flag("api-key")! } : {}),
  ...(flag("format") === "openai" || flag("format") === "anthropic" ? { format: flag("format")! as "openai" | "anthropic" } : {}),
  ...(flag("timeout") ? { timeoutMs: Number(flag("timeout")) } : {}),
});

if (!config.configured) {
  process.stdout.write(formatLiveEvalPlan(config) + "\n");
  process.exit(requireLive ? 2 : 0);
}

const platform = createNodePlatform();
const kernel = new EngineKernel();
const registry = new ToolRegistry();
registerBuiltinMinimal(registry, platform);
const sandbox = new SandboxManager({ platform });
const llm =
  config.format === "anthropic"
    ? createAnthropicClient({
        baseUrl: config.baseUrl,
        model: config.model,
        ...(config.apiKey ? { apiKey: config.apiKey } : {}),
      })
    : createOpenAiClient({
        baseUrl: config.baseUrl,
        model: config.model,
        ...(config.apiKey ? { apiKey: config.apiKey } : {}),
        // 真模型评测不能靠 3 次重试掩盖上游不稳定：一次失败就让它显性失败。
        maxRetries: 0,
      });

const service = new ChatService({
  kernel,
  platform,
  registry,
  sandbox,
  llm,
  filterOutput: false,
  soulEnabled: () => false,
});

let sessionSeq = 0;
const newSession = (): string => `live-${(sessionSeq += 1)}-${Date.now().toString(36)}`;
const eventsOf = (sessionId: string) => kernel.log.since(0, sessionId);

/** 场景 1：工具轮 —— 调用与结果必须成对出现在日志里。 */
const toolTurn: EvalScenario = {
  name: "真模型 · 工具轮闭环",
  about: "模型发起 file_read → 内核执行 → 同 id 的 tool/result 落到事件日志（不能只记调用）",
  timeoutMs: config.timeoutMs,
  async run() {
    const sessionId = newSession();
    const result = await service.stream({ message: "请读一下 README.md 的前几行，然后告诉我项目是做什么的。", sessionId });
    const log = analyzeLiveLog(eventsOf(sessionId), sessionId);
    return [
      check("本轮已收束", result.status === "done", `status=${result.status} reason=${result.reason ?? ""}`),
      check("至少一次工具调用", log.toolCalls >= 1, `toolCalls=${log.toolCalls}`),
      check("工具调用都有结果", log.danglingToolCalls.length === 0, `dangling=${log.danglingToolCalls.join(",")}`),
      check("最终正文非空", log.finalTextChars > 0, `chars=${log.finalTextChars}`),
    ];
  },
};

/** 场景 2：目标循环 —— 停止条件必须在真模型下也可靠。 */
const goalLoop: EvalScenario = {
  name: "真模型 · 目标循环停止条件",
  about: "GoalRunner 在真模型下不会无限跑：原因落在 completed/max-rounds/no-progress 之一",
  timeoutMs: config.timeoutMs * 2,
  async run() {
    const sessionId = newSession();
    let rounds = 0;
    const goal = new GoalRunner({
      objective: "读 README.md 并回答项目是做什么的",
      maxRounds: 3,
      noProgressRounds: 2,
      onEvent: () => {
        rounds += 1;
      },
    });
    const outcome = await goal.run(async (state) => {
      const result = await service.stream({
        message: `读 README.md 并回答项目是做什么的。（第 ${state.round} 轮；完成时请写出「已完成」）`,
        sessionId,
      });
      const text = result.finalText ?? "";
      return {
        progressed: result.status === "done" && text.trim().length > 0,
        completed: /已完成/.test(text),
        ...(result.usage?.totalTokens ? { tokens: result.usage.totalTokens } : {}),
      };
    });
    const log = analyzeLiveLog(eventsOf(sessionId), sessionId);
    return [
      check("停止原因合法", ["completed", "max-rounds", "no-progress"].includes(outcome.reason), `reason=${outcome.reason}`),
      check("轮次有界", outcome.rounds >= 1 && outcome.rounds <= 3, `rounds=${outcome.rounds}`),
      check("目标事件有记录", rounds >= 1, `goalEvents=${rounds}`),
      check("日志 seq 连续", log.gaps.length === 0, `gaps=${JSON.stringify(log.gaps)}`),
    ];
  },
};

/** 场景 3：长任务 —— 同会话多轮，日志不能断号（断号会让客户端漏内容）。 */
const longRun: EvalScenario = {
  name: "真模型 · 同会话多轮日志完整性",
  about: "连续两轮后 seq 连续、turn 累加；客户端按 cursor 续读能拿到全部事件",
  timeoutMs: config.timeoutMs * 3,
  async run() {
    const sessionId = newSession();
    await service.stream({ message: "第一轮：用一句话说明你能做什么。", sessionId });
    const mid = analyzeLiveLog(eventsOf(sessionId), sessionId);
    await service.stream({ message: "第二轮：把刚才那句话缩短到十个字以内。", sessionId });
    const log = analyzeLiveLog(eventsOf(sessionId), sessionId);
    // 续读语义：从第一轮末尾的 cursor 取增量，必须正好是第二轮的事件。
    const tail = kernel.log.since(mid.lastSeq, sessionId);
    return [
      check("两轮都进日志", log.turns >= 2, `turns=${log.turns}`),
      check("seq 连续", log.gaps.length === 0, `gaps=${JSON.stringify(log.gaps)}`),
      // seq 是全进程单调（跨会话共享一个 EventLog）：会话内只保证「连续、递增」，起点不一定是 1。
      check("本会话有事件", log.events > 0 && log.firstSeq > 0, `events=${log.events} firstSeq=${log.firstSeq}`),
      check("第二轮在第一批之后", log.lastSeq > mid.lastSeq, `${mid.lastSeq} → ${log.lastSeq}`),
      check("续读拿到第二轮事件", tail.length > 0 && tail.every((event) => event.seq > mid.lastSeq), `tail=${tail.length}`),
    ] satisfies EvalCheck[];
  },
};

process.stdout.write(
  `真实模型评测：${config.format} · ${config.model} @ ${config.baseUrl}` + (config.local ? "（本机端点）" : "") + "\n",
);

const report = await runEvalSuite([toolTurn, goalLoop, longRun], {
  timeoutMs: config.timeoutMs,
  onScenario: (result) => {
    process.stdout.write(`  · ${result.name}：${result.passed ? "通过" : "失败"}（${result.durationMs}ms）\n`);
  },
});
process.stdout.write(formatEvalReport(report) + "\n");
process.exit(report.failed > 0 ? 1 : 0);
