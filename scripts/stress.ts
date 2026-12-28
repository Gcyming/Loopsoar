/**
 * Loopsoar local stress / soak harness.
 *
 * Usage:
 *   pnpm exec tsx scripts/stress.ts [--full] [--json]
 *
 * Everything runs locally against faithful mock LLM streams and temporary files under TEMP.
 * No network services or real model credentials are used.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { performance } from "node:perf_hooks";

import type { LlmChunk, LlmClient, LlmRequest } from "../packages/core/src/llm/index.ts";
import { createOpenAiClient } from "../packages/core/src/llm/openai.ts";
import { runToolLoop } from "../packages/core/src/tool_loop.ts";
import { SteerBus } from "../packages/core/src/steerBus.ts";
import { compressForLoop } from "../packages/core/src/contextCompress.ts";
import { analyzeRun } from "../packages/core/src/engine/recovery.ts";
import type { KernelEvent, KernelEventType } from "../packages/core/src/engine/events.ts";
import { createNodePlatform } from "../packages/core/src/platform/node.ts";
import { MemoryService } from "../packages/shell/src/main/memoryService.ts";
import { RunLogStore } from "../packages/shell/src/main/runLogStore.ts";

const FULL = process.argv.includes("--full");
const JSON_ONLY = process.argv.includes("--json");
const tmpRoot = path.join(process.env.TEMP || process.env.TMP || os.tmpdir(), "loopsoar-stress");
fs.mkdirSync(tmpRoot, { recursive: true });

type Status = "pass" | "fail";
interface Metric {
  name: string;
  status: Status;
  ms: number;
  ops: number;
  opsPerSec: number;
  detail: Record<string, unknown>;
  error?: string;
}
const metrics: Metric[] = [];

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(message);
}

function num(envName: string, fallback: number): number {
  return Number(process.env[envName] || fallback);
}
function rssMb(): number {
  return Math.round(process.memoryUsage().rss / 1024 / 1024 * 10) / 10;
}
function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))]! * 1000) / 1000;
}
function distribution(values: number[]): { p50: number; p95: number; p99: number; max: number; mean: number } {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: Math.round((sorted.at(-1) ?? 0) * 1000) / 1000,
    mean: sorted.length ? Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length * 1000) / 1000 : 0,
  };
}
function log(line: string): void {
  if (!JSON_ONLY) console.log(line);
}

async function measure(
  name: string,
  ops: number,
  run: () => Promise<Record<string, unknown>>,
): Promise<void> {
  const started = performance.now();
  try {
    const detail = await run();
    const ms = Math.round((performance.now() - started) * 1000) / 1000;
    const metric: Metric = {
      name, status: "pass", ms, ops,
      opsPerSec: ms > 0 ? Math.round(ops / (ms / 1000)) : 0,
      detail: { ...detail, rssMB: rssMb() },
    };
    metrics.push(metric);
    log(`  PASS ${name.padEnd(32)} ${String(metric.opsPerSec).padStart(9)} ops/s  ${ms.toFixed(1).padStart(9)} ms  ${JSON.stringify(detail)}`);
  } catch (err) {
    const ms = Math.round((performance.now() - started) * 1000) / 1000;
    const error = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
    metrics.push({ name, status: "fail", ms, ops, opsPerSec: 0, detail: { rssMB: rssMb() }, error });
    log(`  FAIL ${name}: ${error}`);
  }
}

/* ─────────────────────────── 1. Tool-loop storms ─────────────────────────── */

class BurstToolLlm implements LlmClient {
  private round = 0;
  readonly maxObserved: { active: number } = { active: 0 };
  constructor(
    private readonly id: string,
    private readonly rounds: number,
    private readonly callsPerRound: number,
  ) {}
  async *invoke(_req: LlmRequest): AsyncGenerator<LlmChunk> {
    this.round += 1;
    if (this.round <= this.rounds) {
      for (let i = 0; i < this.callsPerRound; i++) {
        yield {
          kind: "tool_call",
          toolCall: {
            id: `${this.id}-r${this.round}-c${i}`,
            name: "probe",
            args: { loop: this.id, round: this.round, index: i, salt: `${this.id}:${this.round}:${i}` },
          },
        };
      }
      yield { kind: "usage", tokens: 10, inputTokens: 4, outputTokens: 6 };
      yield { kind: "done", finishReason: "tool_calls" };
      return;
    }
    yield { kind: "text", text: `storm-complete-${this.id}` };
    yield { kind: "done", finishReason: "stop" };
  }
}

class RepeatingToolLlm implements LlmClient {
  rounds = 0;
  async *invoke(_req: LlmRequest): AsyncGenerator<LlmChunk> {
    this.rounds += 1;
    yield {
      kind: "tool_call",
      toolCall: { id: `same-call-${this.rounds}`, name: "stuck_probe", args: { same: "unchanged" } },
    };
    yield { kind: "done", finishReason: "tool_calls" };
  }
}

async function toolLoopSuite(): Promise<void> {
  log("\n== 1. Tool-loop concurrency and anti-loop ==");
  const loops = num("STRESS_LOOPS", FULL ? 32 : 12);
  const rounds = num("STRESS_ROUNDS", FULL ? 8 : 4);
  const calls = num("STRESS_CALLS_PER_ROUND", FULL ? 40 : 24);
  const parallel = 24;
  const total = loops * rounds * calls;
  let maxObserved = 0;
  let maxDurationPerLoop = 0;

  await measure("tool-storm.parallel", total, async () => {
    const loopSummaries = await Promise.all(Array.from({ length: loops }, async (_, loop) => {
      const llm = new BurstToolLlm(`L${loop}`, rounds, calls);
      let active = 0;
      let peak = 0;
      let executed = 0;
      const counts = new Map<string, number>();
      const started = performance.now();
      const outcome = await runToolLoop({
        llm,
        tools: () => [{ name: "probe", description: "stress probe", parameters: { type: "object" } }],
        executeTool: {
          invoke: async (call) => {
            active += 1;
            executed += 1;
            peak = Math.max(peak, active);
            maxObserved = Math.max(maxObserved, active);
            await new Promise<void>((resolve) => setImmediate(resolve));
            active -= 1;
            return { ok: true, content: `executed:${call.id}` };
          },
        },
        limits: { maxRounds: rounds + 4, maxToolCalls: rounds * calls + 16, maxTotalTokens: 10_000_000, maxWallClockMs: 60_000 },
        budget: { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
        sink: (event) => counts.set(event.type, (counts.get(event.type) ?? 0) + 1),
        steers: new SteerBus(),
        toolConcurrency: () => true,
        maxParallelTools: parallel,
        reuseSafeReads: false,
      });
      maxDurationPerLoop = Math.max(maxDurationPerLoop, performance.now() - started);
      return { loop, outcome, peak, executed, counts: Object.fromEntries(counts) };
    }));
    for (const summary of loopSummaries) {
      assert(summary.outcome.status === "done", `loop ${summary.loop} status=${summary.outcome.status}: ${summary.outcome.reason}`);
      assert(summary.outcome.usage.toolCalls === rounds * calls, `loop ${summary.loop} executed ${summary.outcome.usage.toolCalls}, expected ${rounds * calls}`);
      assert(summary.executed === rounds * calls, `loop ${summary.loop} invoke count mismatch`);
      assert(summary.peak > 1, `loop ${summary.loop} did not parallelize (peak=${summary.peak})`);
      assert(summary.peak <= parallel, `loop ${summary.loop} exceeded parallel limit (${summary.peak})`);
      assert(summary.outcome.finalText === `storm-complete-L${summary.loop}`, `loop ${summary.loop} final text mismatch`);
    }
    return { loops, rounds, callsPerRound: calls, parallelPerLoop: parallel, maxObservedAcrossLoops: maxObserved, slowestLoopMs: Math.round(maxDurationPerLoop), sampleEvents: loopSummaries[0]?.counts };
  });

  await measure("tool-loop.repeat-storm", 1, async () => {
    const llm = new RepeatingToolLlm();
    let executed = 0;
    const notes: string[] = [];
    const outcome = await runToolLoop({
      llm,
      tools: () => [{ name: "stuck_probe", description: "stress probe", parameters: { type: "object" } }],
      executeTool: { invoke: async () => { executed += 1; return { ok: true, content: "unchanged-output" }; } },
      limits: { maxRounds: 80, maxToolCalls: 100, maxTotalTokens: 100_000, maxWallClockMs: 10_000 },
      budget: { rounds: 0, toolCalls: 0, totalTokens: 0, wallClockMs: 0 },
      sink: (event) => { if (event.type === "progress" && typeof event.data?.note === "string") notes.push(event.data.note); },
      steers: new SteerBus(),
      repeatToolWarnAt: 5,
      repeatToolStopAt: 30,
    });
    assert(outcome.status === "no-progress", `expected no-progress, got ${outcome.status}: ${outcome.reason}`);
    assert(outcome.reason.includes("防循环停止"), `unexpected reason: ${outcome.reason}`);
    assert(executed === outcome.usage.toolCalls && executed <= 29, `repeat calls executed=${executed}`);
    assert(notes.some((note) => note.includes("防循环")), "repeat warning note missing");
    assert(llm.rounds <= 31, `repeat guard took ${llm.rounds} model rounds`);
    return { roundsRequested: llm.rounds, executed, status: outcome.status, reason: outcome.reason, notes: notes.length };
  });
}

/* ─────────────────────────── 2. Streaming HTTP transport ─────────────────────────── */

interface StreamCaseState {
  requests: number;
  closedEarly: number;
  chunksSent: number;
}

async function streamSuite(): Promise<void> {
  log("\n== 2. Streaming HTTP transport (local mock) ==");
  const states = new Map<string, StreamCaseState>();
  const stateOf = (route: string): StreamCaseState => {
    let state = states.get(route);
    if (!state) {
      state = { requests: 0, closedEarly: 0, chunksSent: 0 };
      states.set(route, state);
    }
    return state;
  };
  const server = http.createServer((req, res) => {
    const route = (req.url ?? "/").split("/")[1] ?? "normal";
    const state = stateOf(route);
    state.requests += 1;
    req.resume();
    const sseHeaders = () => {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "close" });
    };
    const send = (delta: Record<string, unknown>, finish: string | null = null, usage?: Record<string, number>) => {
      const payload: Record<string, unknown> = { id: "local", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: finish }] };
      if (usage) payload.usage = usage;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      state.chunksSent += 1;
    };
    if (route === "normal" || route === "many") {
      sseHeaders();
      for (let i = 0; i < 240; i++) send({ content: `tok${i % 10}:` });
      send({}, "stop", { prompt_tokens: 8, completion_tokens: 240, total_tokens: 248 });
      res.end("data: [DONE]\n\n");
      return;
    }
    if (route === "retry503") {
      if (state.requests === 1) {
        res.writeHead(503, { "content-type": "application/json", "retry-after": "0" });
        res.end(JSON.stringify({ error: { message: "synthetic transient failure" } }));
        return;
      }
      sseHeaders();
      send({ content: "recovered-after-retry" });
      send({}, "stop");
      res.end("data: [DONE]\n\n");
      return;
    }
    if (route === "cut") {
      sseHeaders();
      send({ content: "partial-answer-" });
      setTimeout(() => { if (!res.destroyed) res.destroy(new Error("synthetic socket cut")); }, 10);
      return;
    }
    if (route === "cutTool") {
      sseHeaders();
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_cut", type: "function", function: { name: "write_file", arguments: "{\"path\":\"D:/x\"," } }] } }] })}\n\n`);
      setTimeout(() => { if (!res.destroyed) res.destroy(new Error("synthetic socket cut mid tool call")); }, 10);
      return;
    }
    if (route === "malformed") {
      sseHeaders();
      res.write("data: {not valid JSON\n\n");
      send({ content: "after-malformed" });
      send({}, "stop");
      res.end("data: [DONE]\n\n");
      return;
    }
    if (route === "firstByteTimeout" || route === "totalTimeout" || route === "idleTimeout") {
      sseHeaders();
      if (route === "idleTimeout") {
        send({ content: "partial-then-idle" });
      } else if (route === "totalTimeout") {
        res.flushHeaders();
      }
      req.on("close", () => { if (!res.writableEnded) state.closedEarly += 1; });
      return;
    }
    if (route === "abort") {
      sseHeaders();
      let n = 0;
      const timer = setInterval(() => {
        if (res.destroyed || res.writableEnded) { clearInterval(timer); return; }
        send({ content: `part-${n}` });
        n += 1;
        if (n > 2000) { clearInterval(timer); res.end(); }
      }, 5);
      // 注意用 res 的 close：Node 在请求体读完后就会触发 req 的 close，不能代表连接断开。
      res.on("close", () => { clearInterval(timer); if (!res.writableEnded) state.closedEarly += 1; });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object", "server address unavailable");
  const base = `http://127.0.0.1:${address.port}`;
  const collect = async (client: LlmClient, signal?: AbortSignal) => {
    let text = "";
    const kinds = new Map<string, number>();
    let errors = "";
    let threw: unknown;
    let finishReason: string | null = null;
    try {
      for await (const chunk of client.invoke({ messages: [{ role: "user", content: "hello" }], signal })) {
        kinds.set(chunk.kind, (kinds.get(chunk.kind) ?? 0) + 1);
        if (chunk.kind === "text") text += chunk.text;
        else if (chunk.kind === "reasoning") text += chunk.text;
        else if (chunk.kind === "error") errors += chunk.message;
        else if (chunk.kind === "done") finishReason = chunk.finishReason ?? null;
      }
    } catch (err) {
      threw = err;
    }
    return { text, errors, threw, kinds: Object.fromEntries(kinds), finishReason };
  };
  try {
    const streams = num("STRESS_STREAMS", FULL ? 48 : 12);
    await measure("llm-stream.concurrent", streams, async () => {
      const results = await Promise.all(Array.from({ length: streams }, (_, i) =>
        collect(createOpenAiClient({ baseUrl: `${base}/${i % 2 ? "many" : "normal"}/v1`, model: "mock", apiKey: "local", maxRetries: 0, idleTimeoutMs: 3000, firstByteTimeoutMs: 3000 }))));
      for (const result of results) {
        assert(!result.errors && !result.threw, `normal stream failed: ${result.errors} ${String(result.threw)}`);
        assert(result.text.length === 1200, `stream text length=${result.text.length}`);
      }
      return { streams, chunksPerStream: 240, deliveredCharsPerStream: 1200, sampleKinds: results[0]?.kinds };
    });

    await measure("llm-stream.retry-503", 1, async () => {
      const startedState = stateOf("retry503");
      const result = await collect(createOpenAiClient({ baseUrl: `${base}/retry503/v1`, model: "mock", maxRetries: 2, idleTimeoutMs: 3000, firstByteTimeoutMs: 3000 }));
      assert(result.text === "recovered-after-retry", `retry text mismatch: ${result.text} errors=${result.errors}`);
      assert(startedState.requests === 2, `expected 2 requests, got ${startedState.requests}`);
      return { requests: startedState.requests, textRecovered: true, kinds: result.kinds };
    });

    await measure("llm-stream.abrupt-cut", 1, async () => {
      const result = await collect(createOpenAiClient({ baseUrl: `${base}/cut/v1`, model: "mock", maxRetries: 2, idleTimeoutMs: 1000, firstByteTimeoutMs: 1000 }));
      // 设计契约（见 tests/core/streamResilience.spec.ts）：已输出正文后被掐断 → done(finishReason="interrupted")，由上层续写；
      // 绝不能伪装成正常 stop 的完成。
      assert(result.finishReason === "interrupted", `truncated stream finishReason=${String(result.finishReason)}, expected interrupted`);
      assert(result.text === "partial-answer-", `partial text lost: ${result.text}`);
      return { partialChars: result.text.length, finishReason: result.finishReason, error: result.errors, threw: result.threw ? String(result.threw) : null, kinds: result.kinds };
    });

    await measure("llm-stream.malformed-json", 1, async () => {
      const result = await collect(createOpenAiClient({ baseUrl: `${base}/malformed/v1`, model: "mock", maxRetries: 0, idleTimeoutMs: 1000, firstByteTimeoutMs: 1000 }));
      // 已知设计取舍：坏帧被 JSON.parse catch 后静默跳过（容错心跳/残帧），不中断整条流。
      // 压测只断言「不崩溃、不挂起、后续正常帧仍送达」，并把是否静默记进报告。
      assert(!result.threw, `malformed SSE crashed the stream: ${String(result.threw)}`);
      assert(result.text === "after-malformed", `stream did not recover after malformed frame: ${result.text}`);
      assert(result.finishReason === "stop", `stream did not finish after malformed frame: ${String(result.finishReason)}`);
      return { partialChars: result.text.length, droppedFrameReported: Boolean(result.errors), silentlySkippedFrame: !result.errors, error: result.errors.slice(0, 240), kinds: result.kinds };
    });

    await measure("llm-stream.abrupt-cut-toolcall", 1, async () => {
      const startedState = stateOf("cutTool");
      const result = await collect(createOpenAiClient({ baseUrl: `${base}/cutTool/v1`, model: "mock", maxRetries: 1, idleTimeoutMs: 1000, firstByteTimeoutMs: 1000 }));
      assert(!result.kinds.tool_call, "an incomplete tool call was emitted to the caller");
      assert(Boolean(result.errors || result.threw), "truncated tool call was not reported");
      assert(result.finishReason !== "interrupted", "truncated tool call must not be marked resumable");
      return { requests: startedState.requests, finishReason: result.finishReason, error: (result.errors || String(result.threw)).slice(0, 240), kinds: result.kinds };
    });

    await measure("llm-stream.first-byte-timeout", 1, async () => {
      const started = performance.now();
      const result = await collect(createOpenAiClient({ baseUrl: `${base}/firstByteTimeout/v1`, model: "mock", maxRetries: 0, firstByteTimeoutMs: 60, idleTimeoutMs: 5000 }));
      const elapsed = performance.now() - started;
      assert(elapsed < 1500, `first-byte timeout took ${elapsed}ms`);
      assert(Boolean(result.errors || result.threw), "first-byte timeout not surfaced");
      return { elapsedMs: Math.round(elapsed), error: result.errors.slice(0, 240), threw: result.threw ? String(result.threw) : null };
    });

    await measure("llm-stream.idle-timeout", 1, async () => {
      const started = performance.now();
      const result = await collect(createOpenAiClient({ baseUrl: `${base}/idleTimeout/v1`, model: "mock", maxRetries: 0, firstByteTimeoutMs: 3000, idleTimeoutMs: 70 }));
      const elapsed = performance.now() - started;
      assert(elapsed < 1500, `idle timeout took ${elapsed}ms`);
      assert(Boolean(result.errors || result.threw), "idle timeout not surfaced");
      return { elapsedMs: Math.round(elapsed), partialChars: result.text.length, error: result.errors.slice(0, 240), threw: result.threw ? String(result.threw) : null };
    });

    await measure("llm-stream.total-timeout", 1, async () => {
      const started = performance.now();
      const result = await collect(createOpenAiClient({ baseUrl: `${base}/totalTimeout/v1`, model: "mock", maxRetries: 0, timeoutMs: 80, firstByteTimeoutMs: 3000, idleTimeoutMs: 3000 }));
      const elapsed = performance.now() - started;
      assert(elapsed < 1500, `total timeout took ${elapsed}ms`);
      assert(Boolean(result.errors || result.threw), "total timeout not surfaced");
      return { elapsedMs: Math.round(elapsed), error: result.errors.slice(0, 240), threw: result.threw ? String(result.threw) : null };
    });

    await measure("llm-stream.external-abort", 1, async () => {
      const controller = new AbortController();
      const started = performance.now();
      let firstChunkMs: number | null = null;
      let text = "";
      let outcome: unknown = null;
      try {
        for await (const chunk of createOpenAiClient({ baseUrl: `${base}/abort/v1`, model: "mock", maxRetries: 0, firstByteTimeoutMs: 3000, idleTimeoutMs: 5000 }).invoke({ messages: [{ role: "user", content: "hello" }], signal: controller.signal })) {
          if (chunk.kind === "text") {
            text += chunk.text;
            if (firstChunkMs === null) {
              firstChunkMs = Math.round(performance.now() - started);
              controller.abort();
            }
          } else if (chunk.kind === "error") outcome = `error:${chunk.message}`;
        }
      } catch (err) {
        outcome = `threw:${String(err)}`;
      }
      const elapsed = performance.now() - started;
      assert(firstChunkMs !== null, "no chunk before abort");
      assert(elapsed < 1500, `abort took ${elapsed}ms`);
      assert(outcome !== null || elapsed < 500, "abort appeared to run until normal completion");
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { elapsedMs: Math.round(elapsed), firstChunkMs, partialChars: text.length, outcome, serverClosedEarly: stateOf("abort").closedEarly };
    });
  } finally {
    await new Promise<void>((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); });
  }
}

/* ─────────────────────────── 3. Memory storage under concurrency ─────────────────────────── */

async function memorySuite(): Promise<void> {
  log("\n== 3. Memory concurrent write/read/load/recall ==");
  const writes = num("STRESS_MEMORY_WRITES", FULL ? 320 : 100);
  const queries = num("STRESS_MEMORY_QUERIES", FULL ? 240 : 80);
  const dir = fs.mkdtempSync(path.join(tmpRoot, "memory-"));
  const platform = createNodePlatform();
  const filePath = path.join(dir, "memory.json");
  const service = new MemoryService({
    platform,
    filePath,
    capacity: writes + 128,
    vectorBackend: "flat",
    recallGate: false,
    queryExpansion: false,
    recallDiversity: 0.72,
  });
  try {
    await service.load();
    const needles: string[] = [];
    const latencies: number[] = [];
    // 记忆库自带五闸（去重/合并/取代/建链）：模板化、只差数字的“事实”会被真实地合并或取代，
    // 压测数据必须彼此词汇差异足够大，才能模拟 320 条独立事实。needle 只用字母（分词器按非字母切词）。
    const VOCAB = (
      "amber anchor atlas bakery beacon birch blossom breeze cactus canyon cedar cherry cinder clover cobalt comet copper coral cosmos crystal dahlia dolphin " +
      "ember falcon fern fiddle flint forest fossil fountain galaxy garden glacier granite harbor harvest hazel heron hollow horizon island jasmine jigsaw " +
      "juniper kettle lagoon lantern lattice legacy lemon lichen lilac linen lotus lunar magnet mango marble meadow melody meteor mint mirror monsoon mosaic " +
      "nectar nickel oasis obelisk ocean olive onyx opal orchard otter oyster paddle pebble pelican pepper photon pine planet plum pollen prairie prism " +
      "quartz quill rabbit raven reef ribbon river saffron sage salmon satin savanna scarlet sesame shadow shell silver sparrow spice spruce stellar " +
      "summit sunset thistle thunder timber topaz tulip tundra turquoise velvet violet walnut willow window winter wren zephyr zinc alder apricot " +
      "basalt bison brook camphor canopy celery chartreuse clay cliff cloud coconut cypress daffodil dusk eagle echo elm emerald fable feather fjord " +
      "flame flutter galaxy ginkgo glade grove harbor honey iris ivory jade kelp larch laurel lavender lily lagoon maple marina moss nebula oak orchard"
    ).split(/\s+/);
    const needleOf = (i: number): string => {
      let n = i;
      let letters = "";
      for (let k = 0; k < 4; k++) { letters += String.fromCharCode(97 + (n % 26)); n = Math.floor(n / 26); }
      return `needle${letters.split("").reverse().join("")}`;
    };
    const contentOf = (i: number): string => {
      let seed = (Math.imul(i + 1, 2654435761) + 0x9e3779b9) >>> 0;
      const words: string[] = [];
      for (let k = 0; k < 14; k++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        words.push(VOCAB[seed % VOCAB.length]!);
      }
      return `${needles[i]} ${words.join(" ")}`;
    };
    for (let i = 0; i < writes; i++) needles.push(needleOf(i));
    await measure("memory.concurrent-add+persist", writes, async () => {
      await Promise.all(Array.from({ length: writes }, (_, i) => {
        const content = contentOf(i);
        return (async () => {
          const t = performance.now();
          const fact = await service.add({ content, category: "fact", tags: [`topic-${needleOf(i)}`], importance: 0.6 });
          latencies.push(performance.now() - t);
          assert(Boolean(fact?.id), `add returned no fact at ${i}`);
        })();
      }));
      await service.whenSettled();
      const stats = service.stats();
      assert(stats.total === writes, `memory total=${stats.total}, expected ${writes}`);
      // 五闸不应把独立事实悄悄合并/取代掉：active 数量与可列出条目都必须等于写入数。
      assert(stats.active === writes, `memory active=${stats.active}, expected ${writes} (facts were merged/superseded)`);
      assert(service.list().length === writes, `memory list=${service.list().length}, expected ${writes}`);
      return { facts: stats.total, active: stats.active, links: stats.links, invalidated: stats.invalidated, wallMs: Math.round([...latencies].reduce((a, b) => Math.max(a, b), 0)), latencyMs: distribution(latencies), filesPersisted: true };
    });

    await measure("memory.concurrent-search", queries, async () => {
      const times: number[] = [];
      const results = await Promise.all(Array.from({ length: queries }, async (_, i) => {
        const target = needles[i % needles.length]!;
        const t = performance.now();
        const rows = await service.searchAsync(target, 5);
        times.push(performance.now() - t);
        return { target, rows };
      }));
      let misses = 0;
      for (const result of results) {
        if (!result.rows.some((row) => row.fact.content.includes(result.target))) misses += 1;
      }
      assert(misses === 0, `${misses}/${queries} exact-needle searches missed the saved fact`);
      return { queries, misses, latencyMs: distribution(times) };
    });

    await measure("memory.cold-reload", writes, async () => {
      const started = performance.now();
      const cold = new MemoryService({ platform, filePath, capacity: writes + 128, vectorBackend: "flat", recallGate: false, queryExpansion: false });
      await cold.load();
      await cold.whenSettled();
      const stats = cold.stats();
      const recall = await cold.searchAsync(needles[Math.floor(writes / 2)]!, 3);
      cold.dispose();
      assert(stats.total === writes, `cold reload found ${stats.total}/${writes} facts`);
      assert(stats.active === writes, `cold reload active=${stats.active}/${writes}`);
      assert(recall.some((row) => row.fact.content.includes(needles[Math.floor(writes / 2)]!)), "cold recall lost target fact");
      return { loaded: stats.total, active: stats.active, loadMs: Math.round((performance.now() - started) * 1000) / 1000 };
    });
  } finally {
    service.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ─────────────────────────── 4. Run-log append / recovery ─────────────────────────── */

async function runLogSuite(): Promise<void> {
  log("\n== 4. Run-log append, reload, reconcile and recovery ==");
  const sessions = num("STRESS_LOG_SESSIONS", FULL ? 6 : 3);
  const perSession = num("STRESS_LOG_EVENTS_PER_SESSION", FULL ? 4500 : 1200);
  const total = sessions * perSession;
  const dir = fs.mkdtempSync(path.join(tmpRoot, "logs-"));
  const store = new RunLogStore(dir);
  const makeEvent = (seq: number, sessionId: string, type: KernelEventType, data: unknown): KernelEvent => ({
    seq, type, sessionId, ts: 1_700_000_000_000 + seq, data,
  });
  try {
    const pushTimes: number[] = [];
    const eventsBySession = new Map<string, KernelEvent[]>();
    await measure("runlog.append-jsonl", total, async () => {
      const sessionsList = Array.from({ length: sessions }, (_, i) => `stress-${i}`);
      for (const id of sessionsList) eventsBySession.set(id, []);
      for (let round = 0; round < perSession; round++) {
        for (let s = 0; s < sessionsList.length; s++) {
          const sessionId = sessionsList[s]!;
          const seq = round * sessions + s + 1;
          const type: KernelEventType = round % 3 === 0 ? "assistant/delta" : round % 3 === 1 ? "tool/call" : "tool/result";
          const data = type === "assistant/delta" ? { text: `token-${round}-${"x".repeat(40)}` } : { callId: `c${round}`, name: "stress", ok: true, summary: "synthetic" };
          const event = makeEvent(seq, sessionId, type, data);
          const before = performance.now();
          store.stream(sessionId).push(event);
          pushTimes.push(performance.now() - before);
          eventsBySession.get(sessionId)!.push(event);
        }
      }
      const stats = store.statsSnapshot();
      assert(stats.written === total, `written=${stats.written}, expected ${total}`);
      assert(stats.failed === 0, `log append failures=${stats.failed}`);
      return { sessions, eventsPerSession: perSession, appendLatencyMs: distribution(pushTimes), stats };
    });

    await measure("runlog.reload-and-validate", total, async () => {
      const reloaded = new RunLogStore(dir);
      const t = performance.now();
      let count = 0;
      for (const [sessionId, expected] of eventsBySession) {
        const result = reloaded.read(sessionId);
        assert(result.corrupt.length === 0, `${sessionId} has ${result.corrupt.length} corrupt records`);
        assert(result.events.length === expected.length, `${sessionId} reload ${result.events.length}/${expected.length}`);
        assert(result.events[0]?.seq === expected[0]?.seq, `${sessionId} first seq mismatch`);
        assert(result.events.at(-1)?.seq === expected.at(-1)?.seq, `${sessionId} last seq mismatch`);
        assert(result.events.every((e, i) => e.seq === expected[i]!.seq && e.type === expected[i]!.type), `${sessionId} event order mismatch`);
        count += result.events.length;
      }
      return { sessions: eventsBySession.size, events: count, readMs: Math.round((performance.now() - t) * 1000) / 1000 };
    });

    await measure("runlog.idempotent-reconcile", total, async () => {
      const replay = new RunLogStore(dir);
      const t = performance.now();
      let written = 0;
      let skipped = 0;
      let conflicts = 0;
      for (const [sessionId, events] of eventsBySession) {
        const result = replay.reconcile(sessionId, events);
        written += result.written;
        skipped += result.skipped;
        conflicts += result.conflicts;
      }
      // planAppend 对每一帧“已存在”的事件都计入 skipped（含每会话首帧），故幂等重放时全部帧均为 skipped。
      const expectedSkips = total;
      assert(written === 0, `reconcile rewrote ${written} already persisted events`);
      assert(conflicts === 0, `reconcile reported ${conflicts} conflicts`);
      assert(skipped === expectedSkips, `reconcile skipped=${skipped}, expected ${expectedSkips}`);
      return { written, skipped, conflicts, elapsedMs: Math.round((performance.now() - t) * 1000) / 1000 };
    });

    await measure("runlog.corrupt-tail-recovery", 1, async () => {
      const sessionId = [...eventsBySession.keys()][0]!;
      const expected = eventsBySession.get(sessionId)!;
      const file = store.fileOf(sessionId);
      fs.appendFileSync(file, '{"seq":999999,"type":"assistant/delta","sessionId":"broken","ts":', "utf8");
      const reloaded = new RunLogStore(dir);
      const journal = reloaded.read(sessionId);
      assert(journal.corrupt.length === 1, `corrupt records=${journal.corrupt.length}, expected 1`);
      assert(journal.events.length === expected.length, `valid events lost after corrupt tail: ${journal.events.length}/${expected.length}`);
      const analysis = analyzeRun(journal.events, sessionId);
      assert(analysis && typeof analysis === "object", "analyzeRun returned no analysis");
      return { sessionId, validEventsPreserved: journal.events.length, corruptIsolated: journal.corrupt.length, analysisKeys: Object.keys(analysis).slice(0, 20) };
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ─────────────────────────── 5. Context compression stress ─────────────────────────── */

function longHistory(count: number, bodyChars: number): { role: "user" | "assistant" | "tool" | "system"; content: string; tool_call_id?: string }[] {
  const messages: { role: "user" | "assistant" | "tool" | "system"; content: string; tool_call_id?: string }[] = [
    { role: "system", content: "You are Loopsoar. Preserve safety invariants and paths like D:/workspace/app.ts." },
  ];
  for (let i = 0; i < count; i++) {
    const role = i % 2 === 0 ? "user" : "assistant";
    const body = `turn=${i} path=D:/project/src/module${i % 31}.ts constraint=keep-api-compatible decision=retain-checkpoint `;
    messages.push({ role, content: `${body}${"分析记录 ".repeat(Math.ceil(bodyChars / 20))}`.slice(0, bodyChars) });
  }
  return messages;
}

async function compressionSuite(): Promise<void> {
  log("\n== 5. Context compression CPU stress ==");
  const messages = longHistory(num("STRESS_COMPRESS_MESSAGES", FULL ? 280 : 100), num("STRESS_COMPRESS_CHARS", FULL ? 5000 : 3000));
  const inputChars = messages.reduce((sum, m) => sum + m.content.length, 0);
  await measure("compress.large-history", inputChars, async () => {
    const time = performance.now();
    const result = compressForLoop(messages, {
      contextWindowTokens: 32_000, triggerRatio: 0.75, targetRatio: 0.5,
      keepRecent: 14, minKeepRecent: 4, summaryItemChars: 240, maxSummaryLines: 60,
    });
    const ms = performance.now() - time;
    assert(result.compressed, "large history was not compressed");
    assert(result.afterTokens < result.beforeTokens, `token count did not decrease (${result.beforeTokens} -> ${result.afterTokens})`);
    assert(result.messages[0]?.role === "system" && result.messages[0].content.includes("You are Loopsoar"), "system message lost");
    // summary 字段是给日志/UI 的人读说明；可回灌的纪要正文在新增的 system 消息里，必须带滚动标记头。
    assert(result.messages[1]?.role === "system" && result.messages[1].content.includes("上下文压缩纪要"), "rolling summary marker missing");
    assert(result.messages[1]!.content.includes("turn=0"), "summary lost the earliest turn");
    assert(!result.stillOverBudget, "large-history result still over budget");
    return { inputMessages: messages.length, inputChars, beforeTokens: result.beforeTokens, afterTokens: result.afterTokens, retainedMessages: result.messages.length, droppedCount: result.droppedCount, summaryChars: result.summaryChars, summaryLines: result.summaryLines, summaryLabel: result.summary, compressionMs: Math.round(ms * 1000) / 1000, tokensPerSec: Math.round(result.beforeTokens / (ms / 1000)) };
  });

  await measure("compress.rolling-waves", num("STRESS_COMPRESS_WAVES", FULL ? 40 : 15), async () => {
    let active = messages;
    let maxSummaryChars = 0;
    let waves = 0;
    const times: number[] = [];
    let skippedWaves = 0;
    let maxAfterTokens = 0;
    const waveCount = num("STRESS_COMPRESS_WAVES", FULL ? 40 : 15);
    for (let wave = 0; wave < waveCount; wave++) {
      for (let i = 0; i < 18; i++) {
        active = [...active, {
          role: i % 2 ? "assistant" : "user",
          content: `wave=${wave} delta=${i} path=D:/workspace/file${i}.ts constraint=keep-checkpoint ${"details ".repeat(180)}`,
        }];
      }
      const time = performance.now();
      const result = compressForLoop(active, {
        contextWindowTokens: 22_000, triggerRatio: 0.72, targetRatio: 0.5,
        keepRecent: 12, minKeepRecent: 4, summaryItemChars: 200, maxSummaryLines: 60,
      });
      times.push(performance.now() - time);
      if (result.compressed) {
        waves += 1;
        maxAfterTokens = Math.max(maxAfterTokens, result.afterTokens);
        assert(result.afterTokens < result.beforeTokens, `wave ${wave} compressed but did not shrink (${result.beforeTokens} -> ${result.afterTokens})`);
        assert(result.afterTokens <= 11_000 + 4_000, `wave ${wave} compressed result still large (${result.afterTokens})`);
        assert(result.messages[1]?.role === "system" && result.messages[1].content.includes("上下文压缩纪要"), `wave ${wave} lost rolling summary`);
      } else {
        skippedWaves += 1;
        assert(!result.stillOverBudget, `wave ${wave} unchanged yet over budget`);
        assert(result.afterTokens === result.beforeTokens, `wave ${wave} unchanged but token count moved`);
      }
      assert(!result.stillOverBudget, `wave ${wave} stillOverBudget`);
      assert(result.messages[0]?.role === "system", `wave ${wave} lost system message`);
      maxSummaryChars = Math.max(maxSummaryChars, result.summaryChars ?? 0);
      active = result.messages;
    }
    // 压缩只在越过触发线时发生（阈值滞回）：增量 18 条/波时约每两波触发一次。要求至少三分之一波次触发，
    // 且活跃消息数始终有界，不能随波次线性增长。
    assert(waves >= Math.ceil(waveCount / 3), `compressed only ${waves}/${waveCount} waves`);
    assert(active.length < 100, `rolling compaction failed to reclaim history (len=${active.length})`);
    return { waves, skippedWaves, waveCount, finalMessages: active.length, maxSummaryChars, maxAfterTokens, latencyMs: distribution(times) };
  });

  await measure("compress.oversized-single-message", 1, async () => {
    const huge = [{ role: "system" as const, content: "system rules" }, { role: "user" as const, content: "A".repeat(600_000) }];
    const result = compressForLoop(huge, { contextWindowTokens: 4096, triggerRatio: 0.75, targetRatio: 0.5, keepRecent: 6, minKeepRecent: 4, summaryItemChars: 200 });
    // 单条超大当前输入没有可压的早期历史：契约是如实返回 unchanged + stillOverBudget（由上层决定截断/拒绝），
    // 不能假装压缩成功，也不能丢掉当前请求。
    assert(result.stillOverBudget === true, "oversized single message did not raise stillOverBudget");
    assert(result.compressed === false, "oversized single message falsely reported compressed");
    assert(result.messages.length === 2 && result.messages[1]!.content.length === 600_000, "oversized current message was lost");
    assert(result.afterTokens === result.beforeTokens, "unchanged result reported different token count");
    return { beforeTokens: result.beforeTokens, afterTokens: result.afterTokens, retainedMessages: result.messages.length, stillOverBudget: Boolean(result.stillOverBudget), summaryChars: 0, summaryLabel: result.summary };
  });
}

async function main(): Promise<void> {
  log(`Loopsoar stress harness — ${FULL ? "FULL" : "STANDARD"} mode, node ${process.version}, temp=${tmpRoot}`);
  const started = performance.now();
  await toolLoopSuite();
  await streamSuite();
  await memorySuite();
  await runLogSuite();
  await compressionSuite();
  const failed = metrics.filter((m) => m.status === "fail");
  const report = {
    mode: FULL ? "full" : "standard",
    timestamp: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    cpu: os.cpus()[0]?.model ?? "unknown",
    cpuCount: os.cpus().length,
    totalMs: Math.round(performance.now() - started),
    metrics,
    failures: failed.map((m) => ({ name: m.name, error: m.error })),
  };
  const outFile = path.join(tmpRoot, `report-${report.mode}.json`);
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2), "utf8");
  log(`\nSummary: ${metrics.length - failed.length}/${metrics.length} passed in ${report.totalMs}ms; saved ${outFile}`);
  console.log(`STRESS_REPORT ${outFile}`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
