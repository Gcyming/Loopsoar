/**
 * Headless 内核运行器（证明「内核 = 完整引擎，UI 只是载体」）。
 *
 * 它不启动 Electron、不 import 壳层任何模块，只用 core + services 跑一轮真实 agent loop，
 * 把内核事件以 **JSONL** 打到 stdout（一行一个 KernelEvent）。这就是移动端/CI/脚本化调用要的形态：
 *   · 桌面：Electron IPC（现在的壳层）
 *   · headless：stdin/stdout JSONL（本文件）
 *   · 移动端：WS/HTTP 传输同一个 EventLog（换 transport，不换内核）
 *
 * 用法：
 *   node node_modules/tsx/dist/cli.mjs scripts/kernel-headless.ts "帮我读一下 README"
 *   node node_modules/tsx/dist/cli.mjs scripts/kernel-headless.ts "..." --json     # 只打最终投影
 *
 * 退出码：0 = 本轮 done / budget；1 = 其它终态（aborted/error/silent/no-progress）。
 * 为什么把终态映射到退出码：CI 与自动化脚本需要一个不用解析 JSON 的成功判据。
 */
// 直接引用源码而不是包名：headless 脚本要在"没有 Electron、没有构建产物"的机器上跑，
// 包名解析依赖 pnpm 的 workspace link（打包态没有）。tsx 直接吃 .ts 更稳。
import { ChatService } from "../packages/services/src/chat.ts";
import { ToolRegistry } from "../packages/core/src/tools/registry.ts";
import { SandboxManager } from "../packages/core/src/sandbox.ts";
import { createNodePlatform } from "../packages/core/src/platform/node.ts";
import { EngineKernel, GoalRunner, projectSession } from "../packages/core/src/engine/index.ts";
import { MockLlmClient, type LlmChunk } from "../packages/core/src/llm/index.ts";

const args = process.argv.slice(2);
const jsonOnly = args.includes("--json");
const task = args.filter((arg) => !arg.startsWith("--")).join(" ").trim() || "用一句话说明你现在能做什么。";

const kernel = new EngineKernel();
const platform = createNodePlatform();
const registry = new ToolRegistry();
const sandbox = new SandboxManager({ platform });

/**
 * 默认用脚本化 LLM：headless 的价值是「内核能脱离 Electron 跑」，不是「连不上网还能调模型」。
 * 需要真模型时设 LOOPSOAR_HEADLESS_REAL_LLM=1 并配置供应商（留给后续接入，避免本脚本偷偷读密钥）。
 */
function makeLlm() {
  const mock = new MockLlmClient();
  const script: LlmChunk[] = [
    { kind: "text", text: "（headless）我已收到任务：" + task },
    { kind: "done" },
  ];
  mock.addScript(script);
  return mock;
}

const service = new ChatService({
  kernel,
  platform,
  registry,
  sandbox,
  llm: makeLlm(),
  filterOutput: false,
  // 不注入时器魂决策会介入工具面；headless 演示保持最小面。
  soulEnabled: () => false,
});

const sessionId = "headless-" + Date.now().toString(36);

if (!jsonOnly) {
  // 订阅在 run 之前：这样连 session/created 与 turn/start 都不会漏。
  kernel.log.subscribe(
    (event) => {
      process.stdout.write(JSON.stringify(event) + "\n");
    },
    { cursor: 0, sessionId },
  );
}

/**
 * 目标模式（--goal）：同一目标连续跑多轮，直到模型声明完成 / 无进展 / 轮次上限。
 *
 * 为什么 headless 要先支持它：这是「内核能自己推进长任务」的最小证明——
 * 不需要 UI、不需要定时器，只靠内核的停止条件就能跑出一条完整轨迹。
 */
const goalMode = args.includes("--goal");
const roundsFlag = args.find((arg) => arg.startsWith("--rounds="));
const maxRounds = roundsFlag ? Number(roundsFlag.slice("--rounds=".length)) || 4 : 4;

let lastResult: Awaited<ReturnType<typeof service.stream>> | null = null;
let goalOutcome: { reason: string; rounds: number; note: string } | null = null;
if (goalMode) {
  const goal = new GoalRunner({
    objective: task,
    maxRounds,
    noProgressRounds: 2,
    onEvent: (event) => {
      kernel.log.append("progress", sessionId, {
        note: `[goal] ${event.type} round=${event.round}${event.reason ? ` reason=${event.reason}` : ""}`,
        goal: event.type,
      });
    },
  });
  const outcome = await goal.run(async (state) => {
    const result = await service.stream({
      message: `${task}\n\n（目标模式第 ${state.round} 轮：请继续推进；若已完成，请在回复里明确写出「已完成」。）`,
      sessionId,
    });
    lastResult = result;
    const text = result.finalText ?? "";
    return {
      progressed: result.status === "done" && text.trim().length > 0,
      completed: /已完成/.test(text),
      ...(result.usage?.totalTokens ? { tokens: result.usage.totalTokens } : {}),
      note: result.reason,
    };
  });
  goalOutcome = { reason: outcome.reason, rounds: outcome.rounds, note: outcome.note };
}

const result = lastResult;
const view = projectSession(kernel.log.since(0, sessionId));

if (jsonOnly) {
  process.stdout.write(JSON.stringify(goalOutcome ? { ...view, goal: goalOutcome } : view, null, 2) + "\n");
} else {
  // 人读收尾：stderr 不参与 JSONL 管道（脚本消费方只读 stdout）。
  process.stderr.write(
    `[kernel] status=${result?.status ?? "none"} rounds=${result?.usage.rounds ?? 0} tools=${result?.usage.toolCalls ?? 0} events=${view.lastSeq}\n`,
  );
  if (goalOutcome) {
    process.stderr.write(`[goal] reason=${goalOutcome.reason} rounds=${goalOutcome.rounds} — ${goalOutcome.note}\n`);
  }
}

// 目标模式：目标正常收束（完成/轮次上限）算成功；中止/无进展/阻塞/异常算未达成。
process.exitCode = goalMode
  ? goalOutcome && (goalOutcome.reason === "completed" || goalOutcome.reason === "max-rounds")
    ? 0
    : 1
  : result && (result.status === "done" || result.status === "budget")
    ? 0
    : 1;
