/**
 * Loopsoar 外部 CLI 入口（`loopsoar-agent`）。
 *
 * 定位：**一个能独立干活的命令行客户端**，与桌面端共用同一份配置与智能体档案。
 * 参考 t3code 的做法：CLI 不是「打印配置的小工具」，而是同一个控制面的另一种入口。
 *
 * 退出码：0 成功 / 1 任务失败 / 2 用法错误 / 3 配置缺失。
 *
 * 红线：模型密钥只从环境变量读（LOOPSOAR_API_KEY / OPENAI_API_KEY），绝不接受命令行参数传入。
 */
import { ArgsError, flagBool, flagNumber, flagString, parseArgs } from "./args.js";
import { loadCliConfig } from "./config.js";
import { resolveAgent } from "./agents.js";
import { chatLoop, runOnce, EXIT } from "./cmd-run.js";
import { runAgentsCommand } from "./cmd-agents.js";
import { runDoctor } from "./cmd-doctor.js";
import { serveStdio } from "./cmd-serve.js";

/**
 * CLI 版本：**必须与桌面端 APP_VERSION 一致**（`tests/shell/appVersion.spec.ts` 守门）。
 * 曾经它是独立的 0.1.0，结果 `loopsoar-agent --version` 报的版本比桌面还新 —— 用户没法判断配对关系。
 */
const VERSION = "0.0.4-beta.1";

const HELP = [
  "loopsoar-agent — 与 Loopsoar 桌面端共用智能体的命令行客户端",
  "",
  "用法",
  "  loopsoar-agent                        交互式对话（REPL）",
  "  loopsoar-agent run <任务>              一次性执行并输出结果",
  "  loopsoar-agent run -                  从 stdin 读任务（管道友好）",
  "  loopsoar-agent doctor                 自检环境（数据目录 / 模型 / 密钥 / 智能体）",
  "  loopsoar-agent agents list            列出智能体",
  "  loopsoar-agent agents show <id>       查看一个智能体的完整档案",
  "  loopsoar-agent agents use <id>        设为桌面默认智能体",
  "  loopsoar-agent serve                  stdio JSON-RPC 服务（编辑器插件用）",
  "",
  "选项",
  "  --agent <id>        指定智能体（默认取偏好 preferences.agentId）",
  "  --workspace <dir>   工作区根（默认取环境变量或当前目录）",
  "  --data-dir <dir>    数据目录（默认与桌面一致）",
  "  --mode build|plan   执行模式（plan = 只读规划）",
  "  --max-rounds <n>    单轮最大轮数",
  "  --session <id>      续用某个 CLI 会话",
  "  --json              事件按 NDJSON 逐行输出（脚本消费）",
  "  --show-reasoning    把模型的思考过程打到 stderr",
  "  --quiet             只保留最终正文",
  "  --no-color          关闭颜色",
  "  -h, --help          显示帮助",
  "  -v, --version       显示版本",
  "",
  "环境变量",
  "  LOOPSOAR_API_KEY    模型密钥（必填；桌面系统密钥库里的密钥 CLI 不解密）",
  "  LOOPSOAR_DATA_DIR   与桌面共用同一份数据目录",
  "  LOOPSOAR_WORKSPACE  工作区根",
  "  LOOPSOAR_AGENT      默认智能体 id",
  "",
  "示例",
  "  loopsoar-agent run \"把 src/app.ts 的错误处理补全\"",
  "  loopsoar-agent run --agent code-reviewer --json \"审查这个仓库\"",
  "  git diff | loopsoar-agent run --quiet -",
  "",
].join("\n");

/** 读 stdin 全文（`run -` 用）：管道与重定向都走这一条。 */
async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function main(): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (err instanceof ArgsError) {
      process.stderr.write(err.message + "\n");
      return EXIT.usage;
    }
    throw err;
  }
  const { command, positionals, flags } = parsed;

  if (flagBool(flags, "help") || command === "help") {
    process.stdout.write(HELP + "\n");
    return EXIT.ok;
  }
  if (flagBool(flags, "version")) {
    process.stdout.write("loopsoar-agent " + VERSION + "\n");
    return EXIT.ok;
  }

  const shared = {
    json: flagBool(flags, "json"),
    quiet: flagBool(flags, "quiet"),
    showReasoning: flagBool(flags, "show-reasoning"),
    noColor: flagBool(flags, "no-color"),
  };
  const agentId = flagString(flags, "agent");
  const workspace = flagString(flags, "workspace");
  const dataDir = flagString(flags, "data-dir");
  const mode = flagString(flags, "mode") === "plan" ? "plan" : "build";
  const sessionFlag = flagString(flags, "session");
  let maxRounds: number | undefined;
  try {
    maxRounds = flagNumber(flags, "max-rounds");
  } catch (err) {
    process.stderr.write((err instanceof Error ? err.message : String(err)) + "\n");
    return EXIT.usage;
  }

  switch (command) {
    case "run": {
      const first = positionals[0] ?? "";
      const prompt = first === "-" ? await readStdin() : positionals.join(" ").trim();
      if (!prompt) {
        process.stderr.write("用法：loopsoar-agent run <任务>（或用 run - 从 stdin 读）\n");
        return EXIT.usage;
      }
      return runOnce({
        ...shared,
        prompt,
        mode,
        sessionId: sessionFlag ?? "cli-run-" + Date.now().toString(36),
        ...(agentId ? { agentId } : {}),
        ...(workspace ? { workspace } : {}),
        ...(dataDir ? { dataDir } : {}),
        ...(maxRounds !== undefined ? { maxRounds } : {}),
      });
    }
    case "doctor":
      return runDoctor({
        ...shared,
        ...(agentId ? { agentId } : {}),
        ...(workspace ? { workspace } : {}),
        ...(dataDir ? { dataDir } : {}),
      });
    case "agents":
      return runAgentsCommand({
        ...shared,
        action: positionals[0] ?? "list",
        ...(positionals[1] ? { id: positionals[1] } : {}),
        ...(dataDir ? { dataDir } : {}),
      });
    case "serve":
      serveStdio({
        mode,
        ...(agentId ? { agentId } : {}),
        ...(workspace ? { workspace } : {}),
        ...(dataDir ? { dataDir } : {}),
      });
      return EXIT.ok;
    case "":
      // 无子命令 = 交互式对话（对齐「输入命令名即进入工作态」的肌肉记忆）。
      return chatLoop({
        ...shared,
        mode,
        ...(agentId ? { agentId } : {}),
        ...(workspace ? { workspace } : {}),
        ...(dataDir ? { dataDir } : {}),
        ...(sessionFlag ? { sessionId: sessionFlag } : {}),
        ...(maxRounds !== undefined ? { maxRounds } : {}),
      });
    default:
      process.stderr.write("未知命令：" + command + "\n\n用 --help 查看可用命令\n");
      return EXIT.usage;
  }
}

// 顶层错误收敛：任何未捕获异常都要给出「哪一步、怎么修」，而不是甩一段栈。
void main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write("loopsoar-agent 出错：" + message + "\n");
    if (err instanceof Error && err.stack && process.env.LOOPSOAR_DEBUG) {
      process.stderr.write(err.stack + "\n");
    }
    process.exitCode = EXIT.failed;
  });

// 供测试引用（不进 package exports）。
export { loadCliConfig, resolveAgent };
