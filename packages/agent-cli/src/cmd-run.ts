/**
 * `run` 与 `chat`：真正跑一轮（或持续多轮）。
 *
 * 设计取舍（对齐 t3code / Claude Code 这类 CLI 的肌肉记忆）：
 *   · `run <prompt>` —— 一次性，管道友好（`| jq`、`> out.md`），退出码表达成败；
 *   · `chat` —— REPL，多轮共享同一会话；`/quit` `/clear` `/agent <id>` `/new` 是内置命令；
 *   · 两者共用同一份 runtime（装配在 runtime.ts），所以工具/规则/智能体行为完全一致。
 */
import { createInterface } from "node:readline";
import type { ChatStreamResult } from "loopsoar-services/chat";
import { loadCliConfig } from "./config.js";
import { resolveAgent } from "./agents.js";
import { createRuntime, type CliRuntime } from "./runtime.js";
import { createWriter, type OutputOptions } from "./output.js";

export interface RunOptions extends OutputOptions {
  prompt: string;
  agentId?: string;
  workspace?: string;
  dataDir?: string;
  mode: "build" | "plan";
  sessionId: string;
  maxRounds?: number;
}

/** 退出码：0 成功；1 运行失败；3 配置缺失（脚本据此区分「环境没配好」与「任务失败」）。 */
export const EXIT = { ok: 0, failed: 1, usage: 2, config: 3 } as const;

function summarize(result: ChatStreamResult): string {
  const seconds = (result.usage.wallClockMs / 1000).toFixed(1);
  const parts = [
    String(result.status),
    result.usage.rounds + " 轮 / " + result.usage.toolCalls + " 次工具",
    seconds + "s",
    result.usage.totalTokens > 0 ? result.usage.totalTokens + " tokens" : "",
  ].filter(Boolean);
  return parts.join(" · ");
}

export async function runOnce(options: RunOptions): Promise<number> {
  const config = loadCliConfig({ dataDir: options.dataDir, workspaceRoot: options.workspace });
  const resolved = resolveAgent(config, options.agentId);
  if (!resolved.agent) {
    process.stderr.write(`${resolved.error ?? "智能体解析失败"}\n`);
    return EXIT.config;
  }
  const created = createRuntime({
    config,
    agent: resolved.agent,
    sessionId: options.sessionId,
    mode: options.mode,
    ...(options.maxRounds !== undefined ? { maxRounds: options.maxRounds } : {}),
  });
  if ("error" in created) {
    process.stderr.write(`${created.error}\n`);
    return EXIT.config;
  }
  const writer = createWriter(options);
  const result = await created.runtime.run(options.prompt, (item) => writer.event(item));
  if (!options.json) {
    // 正文可能不以换行结尾：补一个，避免 shell 提示符黏在答案后面。
    process.stdout.write("\n");
    writer.summary(summarize(result));
  }
  // 只有 done 算成功；budget/aborted/no-progress/silent 都是「没跑完」，脚本必须能区分。
  return result.status === "done" ? EXIT.ok : EXIT.failed;
}

export interface ChatOptions extends Omit<RunOptions, "prompt" | "sessionId"> {
  sessionId?: string;
}

/** 交互式 REPL：多轮共享一个会话；输入 `/` 开头是内置命令。 */
export async function chatLoop(options: ChatOptions): Promise<number> {
  const config = loadCliConfig({ dataDir: options.dataDir, workspaceRoot: options.workspace });
  let agentId = options.agentId;
  let sessionId = options.sessionId ?? `cli-${Date.now().toString(36)}`;
  const writer = createWriter(options);

  const build = (): { runtime: CliRuntime } | { error: string } => {
    const resolved = resolveAgent(config, agentId);
    if (!resolved.agent) return { error: resolved.error ?? "智能体解析失败" };
    return createRuntime({
      config,
      agent: resolved.agent,
      sessionId,
      mode: options.mode,
      ...(options.maxRounds !== undefined ? { maxRounds: options.maxRounds } : {}),
    });
  };

  let created = build();
  if ("error" in created) {
    process.stderr.write(`${created.error}\n`);
    return EXIT.config;
  }
  let runtime = created.runtime;

  process.stderr.write(
    `${writer.paint("bold", "Loopsoar CLI")} · 会话 ${sessionId}\n` +
      `${writer.paint("dim", "/quit 退出 · /new 新会话 · /agent <id> 换智能体 · /history 看历史")}\n\n`,
  );

  /**
   * 用 for-await 逐行读取，而不是 rl.question：
   * question 的「close 也 resolve」写法在管道输入（stdin 结束）时会与下一轮 question 竞争，
   * 直接抛 "readline was closed"。for-await 天然处理 EOF，退出路径只有一条。
   */
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  rl.setPrompt(writer.paint("accent", "› "));
  /**
   * 安全打印提示符：管道输入（stdin 已 EOF）时 readline 可能已 close，
   * 直接 rl.prompt() 会抛 "readline was closed" —— 这只影响提示符，不该打断整段会话。
   */
  let inputClosed = false;
  rl.on("close", () => {
    inputClosed = true;
  });
  const prompt = (): void => {
    if (inputClosed) return;
    try {
      rl.prompt();
    } catch {
      // 输入流已关闭：忽略（管道/重定向时 stdin 会先 EOF）
      inputClosed = true;
    }
  };
  prompt();

  let done = false;
  for await (const rawLine of rl) {
    const text = rawLine.trim();
    if (text) {
      // 单轮动作收在一个立即执行函数里：这样「处理完继续下一行」就是 return，
      // 提示符只在真正回到读取状态时打印一次（不会在处理中途闪现）。
      await (async (): Promise<void> => {
        if (text === "/quit" || text === "/exit") {
          done = true;
          return;
        }
        if (text === "/history") {
          const rows = runtime.history();
          if (rows.length === 0) process.stderr.write(writer.paint("dim", "（本会话还没有历史）") + "\n");
          for (const row of rows) {
            process.stderr.write(writer.paint("dim", `${row.role}: ${row.content.slice(0, 200)}`) + "\n");
          }
          return;
        }
        if (text === "/new") {
          sessionId = `cli-${Date.now().toString(36)}`;
          const rebuilt = build();
          if ("error" in rebuilt) {
            process.stderr.write(`${rebuilt.error}\n`);
            return;
          }
          runtime = rebuilt.runtime;
          process.stderr.write(writer.paint("dim", `新会话 ${sessionId}`) + "\n");
          return;
        }
        if (text.startsWith("/agent ")) {
          const id = text.slice("/agent ".length).trim();
          agentId = id;
          const rebuilt = build();
          if ("error" in rebuilt) {
            process.stderr.write(writer.paint("err", rebuilt.error) + "\n");
            agentId = options.agentId;
            return;
          }
          runtime = rebuilt.runtime;
          process.stderr.write(writer.paint("dim", `已切换到智能体 ${id}`) + "\n");
          return;
        }
        try {
          const result = await runtime.run(text, (item) => writer.event(item));
          process.stdout.write("\n");
          writer.summary(summarize(result));
        } catch (err) {
          process.stderr.write(writer.paint("err", err instanceof Error ? err.message : String(err)) + "\n");
        }
      })();
    }
    if (done) break;
    prompt();
  }
  rl.close();
  return EXIT.ok;
}
