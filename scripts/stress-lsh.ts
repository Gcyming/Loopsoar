/**
 * Loopsoar lsh extreme stress harness.
 *
 * Usage:
 *   node node_modules/tsx/dist/cli.mjs scripts/stress-lsh.ts [--full] [--json]
 *
 * Covers the in-process lsh compatibility engine and, when Git Bash is available,
 * the persistent Bash path used by the lsh profile.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { parseScript } from "../packages/shell/src/main/lsh/parse.ts";
import {
  persistentShellCount,
  runPersistentBash,
  shutdownPersistentShells,
} from "../packages/shell/src/main/lsh/persistentBash.ts";
import { LshSession } from "../packages/shell/src/main/lsh/session.ts";
import { resolveLshRuntime } from "../packages/shell/src/main/terminalProfiles.ts";

const FULL = process.argv.includes("--full");
const JSON_ONLY = process.argv.includes("--json");
const reportDir = path.join(process.env.TEMP || process.env.TMP || os.tmpdir(), "loopsoar-stress");
fs.mkdirSync(reportDir, { recursive: true });
const workDir = fs.mkdtempSync(path.join(reportDir, "lsh-"));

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

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function num(name: string, fallback: number): number {
  return Number(process.env[name] || fallback);
}

function rssMb(): number {
  return Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10;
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
      name,
      status: "pass",
      ms,
      ops,
      opsPerSec: ms > 0 ? Math.round(ops / (ms / 1000)) : 0,
      detail: { ...detail, rssMB: rssMb() },
    };
    metrics.push(metric);
    log(
      `  PASS ${name.padEnd(34)} ${String(metric.opsPerSec).padStart(9)} ops/s  ` +
      `${ms.toFixed(1).padStart(9)} ms  ${JSON.stringify(detail)}`,
    );
  } catch (error) {
    const ms = Math.round((performance.now() - started) * 1000) / 1000;
    const message = error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error);
    metrics.push({
      name,
      status: "fail",
      ms,
      ops,
      opsPerSec: 0,
      detail: { rssMB: rssMb() },
      error: message,
    });
    log(`  FAIL ${name}: ${message}`);
  }
}

function session(): LshSession {
  return new LshSession({ cwd: workDir, env: { ...process.env } });
}

async function parseStormSuite(): Promise<void> {
  log("\n== 1. lsh parser storm ==");
  const samples = [
    "echo hello",
    "x=1; y=$((x+2)); printf '%s\\n' \"$y\"",
    "for i in 1 2 3; do if test \"$i\" != 2; then echo $i; fi; done",
    "f() { local a=(x 'y z'); printf '<%s>' \"${a[@]}\"; }; f",
    "printf 'a b\\nc d\\n' | awk '{print $2}'",
    "case x in x) echo hit;; *) echo miss;; esac",
    "cat <<'EOF'\n$literal\nEOF",
    "if true; then { echo a; echo b >&2; } > out 2>&1; fi",
    "declare -A m=([a]=1 [b]=2); echo \"${!m[@]}\"",
    "for ((i=0; i<4; i++)); do echo $i; done",
  ];
  const operations = num("STRESS_LSH_PARSE_OPS", FULL ? 20_000 : 5_000);
  await measure("lsh.parse-storm", operations, async () => {
    const start = performance.now();
    for (let i = 0; i < operations; i++) {
      const parsed = parseScript(samples[i % samples.length]!);
      assert(parsed.list.length > 0, `sample ${i % samples.length} parsed to empty list`);
    }
    return {
      samples: samples.length,
      operations,
      elapsedMs: Math.round((performance.now() - start) * 1000) / 1000,
    };
  });
}

async function stateStormSuite(): Promise<void> {
  log("\n== 2. lsh stateful execution storm ==");
  const rounds = num("STRESS_LSH_EXEC_ROUNDS", FULL ? 2_500 : 800);
  await measure("lsh.state-exec-storm", rounds, async () => {
    const s = session();
    let result = await s.run("n=0; a=()");
    assert(result.code === 0, `initial state command failed: ${result.err}`);
    for (let i = 1; i <= rounds; i++) {
      result = await s.run(
        "n=$((n+1)); a[$((n % 17))]=$n; printf '%s:%s\\n' \"$n\" \"${a[$((n % 17))]}\"",
      );
      assert(result.code === 0, `round ${i} failed: ${result.err}`);
      assert(result.out === `${i}:${i}\n`, `round ${i} output mismatch: ${JSON.stringify(result.out)}`);
    }
    const final = await s.run('printf "%s|%s\\n" "$n" "${#a[@]}"');
    assert(final.out === `${rounds}|${Math.min(rounds, 17)}\n`, `final state mismatch: ${JSON.stringify(final.out)}`);
    assert(s.history.length <= 1_000, `history exceeded cap: ${s.history.length}`);
    assert(s.env.n === String(rounds), `session env did not sync n=${rounds}`);
    return { rounds, history: s.history.length, final: final.out.trim(), rssMB: rssMb() };
  });

  const arithmeticTerms = FULL ? 1_500 : 500;
  await measure("lsh.arithmetic-chain", arithmeticTerms, async () => {
    const terms: string[] = [];
    let expected = 0;
    for (let i = 0; i < arithmeticTerms; i++) {
      const delta = (i % 7) + 1;
      expected += delta;
      terms.push(`x=$((x+${delta}))`);
    }
    const r = await session().run(`x=0; ${terms.join("; ")}; echo $x`);
    assert(r.code === 0, `arithmetic chain failed: ${r.err}`);
    assert(r.out.trim() === String(expected), `arithmetic result ${r.out.trim()} != ${expected}`);
    return { terms: arithmeticTerms, expected };
  });
}

async function readCursorSuite(): Promise<void> {
  log("\n== 3. lsh read cursor storm ==");
  const lineCount = num("STRESS_LSH_READ_LINES", FULL ? 8_000 : 2_500);
  const charsLength = num("STRESS_LSH_READ_CHARS", FULL ? 6_000 : 2_500);
  const lineFile = path.join(workDir, "read-lines.txt");
  const charFile = path.join(workDir, "read-chars.txt");
  const lines: string[] = [];
  for (let i = 0; i < lineCount; i++) lines.push(`line-${i}`);
  fs.writeFileSync(lineFile, lines.join("\n") + "\n", "utf8");
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789".repeat(Math.ceil(charsLength / 36)).slice(0, charsLength);
  fs.writeFileSync(charFile, chars, "utf8");

  await measure("lsh.read-cursor-storm", lineCount + charsLength, async () => {
    const s = session();
    const linesResult = await s.run(
      "n=0; last=; while IFS= read -r line; do n=$((n+1)); last=$line; done < read-lines.txt; " +
      "printf '%s|%s\\n' \"$n\" \"$last\"",
    );
    assert(linesResult.code === 0, `line read loop failed: ${linesResult.err}`);
    assert(
      linesResult.out === `${lineCount}|line-${lineCount - 1}\n`,
      `line read mismatch: ${JSON.stringify(linesResult.out)}`,
    );

    const chunk = FULL ? 37 : 29;
    const chunks = Math.ceil(charsLength / chunk);
    const charsResult = await s.run(
      "n=0; total=0; while IFS= read -r -n " + chunk +
      " part; do n=$((n+1)); total=$((total + ${#part})); done < read-chars.txt; " +
      "printf '%s|%s\\n' \"$n\" \"$total\"",
    );
    assert(charsResult.code === 0, `char read loop failed: ${charsResult.err}`);
    assert(
      charsResult.out === `${chunks}|${charsLength}\n`,
      `char read mismatch: ${JSON.stringify(charsResult.out)}`,
    );
    return { lines: lineCount, chars: charsLength, readCalls: lineCount + chunks };
  });
}

async function expansionStormSuite(): Promise<void> {
  log("\n== 4. lsh expansion / arrays / redirection storm ==");
  const arrayCount = num("STRESS_LSH_ARRAY_ITEMS", FULL ? 700 : 250);
  const assocCount = num("STRESS_LSH_ASSOC_ITEMS", FULL ? 350 : 150);
  const blocks = num("STRESS_LSH_REDIR_BLOCKS", FULL ? 120 : 50);
  const printfWidth = FULL ? 250_000 : 120_000;

  await measure("lsh.array-expansion", arrayCount, async () => {
    const values = Array.from({ length: arrayCount }, (_, i) => `'v${i} x'`);
    const r = await session().run(
      `a=(${values.join(" ")}); printf '%s\\n' "\${a[@]}" | wc -l`,
    );
    assert(r.code === 0, `array expansion failed: ${r.err}`);
    assert(r.out.trim() === String(arrayCount), `array count ${r.out.trim()} != ${arrayCount}`);
    return { items: arrayCount, commandBytes: values.join(" ").length };
  });

  await measure("lsh.assoc-expansion", assocCount, async () => {
    const entries = Array.from({ length: assocCount }, (_, i) => `[k${i}]=v${i}`);
    const r = await session().run(
      `declare -A m=(${entries.join(" ")}); printf '%s|%s\\n' "\${#m[@]}" "\${m[k${assocCount - 1}]}"`,
    );
    assert(r.code === 0, `assoc expansion failed: ${r.err}`);
    assert(r.out === `${assocCount}|v${assocCount - 1}\n`, `assoc mismatch: ${JSON.stringify(r.out)}`);
    return { entries: assocCount };
  });

  await measure("lsh.compound-redirection", blocks, async () => {
    const r = await session().run(
      "rm -f blocks; for i in $(seq 1 " + blocks +
      "); do { printf '%s\\n' \"$i\"; echo err >&2; } >> blocks 2>/dev/null; done; " +
      "wc -l < blocks",
    );
    assert(r.code === 0, `compound redirect failed: ${r.err}`);
    assert(r.out.trim() === String(blocks), `redirect block count ${r.out.trim()} != ${blocks}`);
    return { blocks };
  });

  await measure("lsh.printf-wide-field", printfWidth, async () => {
    const r = await session().run(`printf -v blob '%${printfWidth}s' x; echo \${#blob}`);
    assert(r.code === 0, `wide printf failed: ${r.err}`);
    assert(r.out.trim() === String(printfWidth), `wide printf length ${r.out.trim()} != ${printfWidth}`);
    return { width: printfWidth };
  });

  await measure("lsh.substitution-cap", 1, async () => {
    const width = 5_000_000;
    const r = await session().run(`x=$(printf '%${width}s' a); echo \${#x}`);
    assert(r.code === 0, `substitution cap command failed: ${r.err}`);
    const actual = Number(r.out.trim());
    assert(actual <= 4 * 1024 * 1024, `substitution buffer exceeded 4 MiB cap: ${actual}`);
    assert(actual >= 4 * 1024 * 1024 - 64, `substitution capture unexpectedly short: ${actual}`);
    return { requested: width, captured: actual, cap: 4 * 1024 * 1024 };
  });
}

async function adversarialSuite(): Promise<void> {
  log("\n== 5. lsh adversarial input and recovery ==");
  const hugeBytes = FULL ? 300_000 : 120_000;
  await measure("lsh.large-literal", hugeBytes, async () => {
    const s = session();
    const r = await s.run(`printf '%s' '${"x".repeat(hugeBytes)}'`);
    assert(r.code === 0, `large literal failed: ${r.err}`);
    assert(r.out.length === hugeBytes, `large literal length ${r.out.length} != ${hugeBytes}`);
    const alive = await s.run("echo alive");
    assert(alive.out === "alive\n", "session did not recover after large literal");
    return { inputChars: hugeBytes, outputChars: r.out.length };
  });

  await measure("lsh.deep-nesting", 1, async () => {
    const s = session();
    const results: Record<string, number> = {};
    const depths = [64, 160, 320];
    for (const depth of depths) {
      const script = "( ".repeat(depth) + "echo deep" + " )".repeat(depth);
      let r;
      try {
        r = await s.run(script);
      } catch (error) {
        throw new Error(`depth ${depth} escaped as uncaught: ${String(error)}`);
      }
      results[`group${depth}`] = r.code;
      if (r.code === 0) {
        assert(r.out.includes("deep"), `depth ${depth} lost output`);
      } else {
        assert(r.code === 2 && r.err.includes("LSH_SYNTAX"), `depth ${depth} unexpected result: ${r.err}`);
      }
      const alive = await s.run("echo alive");
      assert(alive.out === "alive\n", `session broken after group depth ${depth}`);
    }

    for (const depth of [16, 64, 160]) {
      const script = "echo " + "$(echo ".repeat(depth) + "x" + ")".repeat(depth);
      let r;
      try {
        r = await s.run(script);
      } catch (error) {
        throw new Error(`substitution depth ${depth} escaped as uncaught: ${String(error)}`);
      }
      results[`subst${depth}`] = r.code;
      assert(r.code === 0 || r.code === 2, `substitution depth ${depth} code=${r.code}`);
      const alive = await s.run("echo alive");
      assert(alive.out === "alive\n", `session broken after substitution depth ${depth}`);
    }
    return { depths: results };
  });

  await measure("lsh.malformed-recovery", 1, async () => {
    const s = session();
    const malformed = [
      "echo '" + "x".repeat(hugeBytes),
      "echo \"" + "y".repeat(hugeBytes),
      "if true; then " + "echo x; ".repeat(2_000),
      "(".repeat(500),
      "echo $(" + "z".repeat(hugeBytes),
      "for x in a b; do echo $x",
      "echo ${unterminated",
      "echo ok; done",
    ];
    const codes: number[] = [];
    for (let i = 0; i < malformed.length; i++) {
      let r;
      try {
        r = await s.run(malformed[i]!);
      } catch (error) {
        throw new Error(`malformed case ${i} escaped as uncaught: ${String(error)}`);
      }
      codes.push(r.code);
      assert(r.code !== 0, `malformed case ${i} unexpectedly succeeded`);
      const alive = await s.run("echo alive");
      assert(alive.out === "alive\n", `session broken after malformed case ${i}`);
    }
    return { cases: malformed.length, codes };
  });

  await measure("lsh.huge-heredoc", hugeBytes, async () => {
    const s = session();
    const body = "h".repeat(hugeBytes);
    const r = await s.run(`cat <<'EOF'\n${body}\nEOF`);
    assert(r.code === 0, `heredoc failed: ${r.err}`);
    assert(r.out.length === hugeBytes + 1, `heredoc output length ${r.out.length} != ${hugeBytes + 1}`);
    return { bodyChars: hugeBytes };
  });
}

async function persistentSuite(): Promise<void> {
  log("\n== 6. lsh persistent Bash concurrency / recovery / bounds ==");
  const runtime = resolveLshRuntime();
  if (runtime.kind !== "bash") {
    await measure("lsh.persistent-unavailable", 1, async () => {
      throw new Error("Git Bash runtime not detected; persistent Bash stress did not run");
    });
    return;
  }

  const sessions = num("STRESS_LSH_PERSIST_SESSIONS", FULL ? 10 : 6);
  const perSession = num("STRESS_LSH_PERSIST_COMMANDS", FULL ? 20 : 8);
  await measure("lsh.persistent.concurrent", sessions * perSession, async () => {
    const tasks: Promise<import("../packages/core/src/tools/registry.ts").ToolResult>[] = [];
    for (let s = 0; s < sessions; s++) {
      for (let i = 1; i <= perSession; i++) {
        tasks.push(
          runPersistentBash({
            sessionId: `stress-${s}`,
            root: workDir,
            cwd: workDir,
            explicitCwd: false,
            command: `n=\${n:-0}; n=$((n+1)); printf 's${s}:%s' "$n"; printf 'warn-${s}-${i}' >&2`,
            timeoutMs: 15_000,
          }),
        );
      }
    }
    const results = await Promise.all(tasks);
    for (let i = 0; i < results.length; i++) {
      const r = results[i]!;
      const sessionId = Math.floor(i / perSession);
      const commandNo = (i % perSession) + 1;
      assert(r.ok, `persistent task ${i} failed: ${r.content.slice(0, 500)}`);
      assert(r.content.includes(`s${sessionId}:${commandNo}`), `persistent task ${i} output mismatch`);
      assert(r.content.includes(`warn-${sessionId}-${commandNo}`), `persistent task ${i} lost stderr`);
    }
    return {
      sessions,
      perSession,
      liveShells: persistentShellCount(),
      runtime: runtime.bashPath ?? "bash",
    };
  });

  await measure("lsh.persistent.pool-bound", sessions, async () => {
    // Touch fresh sessions after the concurrent burst. Idle shells above the
    // pool capacity must be reclaimed instead of accumulating forever.
    for (let i = 0; i < sessions; i++) {
      const r = await runPersistentBash({
        sessionId: `trim-${i}`,
        root: workDir,
        cwd: workDir,
        explicitCwd: false,
        command: "echo trim-ok",
        timeoutMs: 10_000,
      });
      assert(r.ok && r.content.includes("trim-ok"), `trim session ${i} failed`);
    }
    const live = persistentShellCount();
    assert(live <= 4, `persistent shell pool exceeded cap after idle: ${live}`);
    return { liveShells: live, cap: 4 };
  });

  await measure("lsh.persistent.timeout-rebuild", 1, async () => {
    const timeout = await runPersistentBash({
      sessionId: "timeout-session",
      root: workDir,
      cwd: workDir,
      explicitCwd: false,
      command: "export KEEP=1; sleep 5",
      timeoutMs: 250,
    });
    assert(!timeout.ok && timeout.content.includes("超时"), `timeout did not settle: ${timeout.content}`);
    const rebuilt = await runPersistentBash({
      sessionId: "timeout-session",
      root: workDir,
      cwd: workDir,
      explicitCwd: false,
      command: "printf '%s|after-timeout' \"${KEEP:-empty}\"",
      timeoutMs: 10_000,
    });
    assert(rebuilt.ok, `shell did not rebuild after timeout: ${rebuilt.content}`);
    assert(rebuilt.content.includes("empty|after-timeout"), "timed-out shell state leaked into replacement");
    return { timeoutMs: 250, rebuilt: true };
  });

  await measure("lsh.persistent.abort-rebuild", 1, async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180);
    const aborted = await runPersistentBash({
      sessionId: "abort-session",
      root: workDir,
      cwd: workDir,
      explicitCwd: false,
      command: "sleep 5",
      timeoutMs: 10_000,
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));
    assert(!aborted.ok && aborted.content.includes("已取消"), `abort did not settle: ${aborted.content}`);
    const rebuilt = await runPersistentBash({
      sessionId: "abort-session",
      root: workDir,
      cwd: workDir,
      explicitCwd: false,
      command: "echo after-abort",
      timeoutMs: 10_000,
    });
    assert(rebuilt.ok && rebuilt.content.includes("after-abort"), "shell did not rebuild after abort");
    return { abortAfterMs: 180, rebuilt: true };
  });

  await measure("lsh.persistent.output-bound", 1, async () => {
    const chars = FULL ? 2_600_000 : 2_150_000;
    const r = await runPersistentBash({
      sessionId: "output-session",
      root: workDir,
      cwd: workDir,
      explicitCwd: false,
      command: `head -c ${chars} /dev/zero | tr '\\0' x`,
      timeoutMs: 30_000,
    });
    assert(r.ok, `large output command failed: ${r.content.slice(-500)}`);
    assert(r.content.includes(`输出共 ${chars} 字符`), "large output truncation marker missing");
    assert(r.content.includes("仅保留前 1.5MB 与末尾 0.5MB"), "large output cap explanation missing");
    assert(r.content.length < 100_000, `clipped tool result too large: ${r.content.length}`);
    return { generatedChars: chars, resultChars: r.content.length };
  });

  shutdownPersistentShells();
  assert(persistentShellCount() === 0, `shutdown left ${persistentShellCount()} shells`);
}

async function main(): Promise<void> {
  log(
    `Loopsoar lsh stress harness - ${FULL ? "FULL" : "STANDARD"} mode, ` +
    `node ${process.version}, work=${workDir}`,
  );
  const started = performance.now();
  try {
    await parseStormSuite();
    await stateStormSuite();
    await readCursorSuite();
    await expansionStormSuite();
    await adversarialSuite();
    await persistentSuite();
  } finally {
    shutdownPersistentShells();
    try {
      fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch {
      // Windows can keep transient handles open briefly after shell teardown.
    }
  }
  const failed = metrics.filter((metric) => metric.status === "fail");
  const report = {
    mode: FULL ? "full" : "standard",
    timestamp: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    totalMs: Math.round(performance.now() - started),
    metrics,
    failures: failed.map((metric) => ({ name: metric.name, error: metric.error })),
  };
  const reportFile = path.join(reportDir, `report-lsh-${report.mode}.json`);
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2), "utf8");
  log(`\nSummary: ${metrics.length - failed.length}/${metrics.length} passed in ${report.totalMs}ms; saved ${reportFile}`);
  console.log(`STRESS_REPORT ${reportFile}`);
  if (failed.length > 0) process.exitCode = 1;
}

await main();
