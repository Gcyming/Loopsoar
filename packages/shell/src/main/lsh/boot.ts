/**
 * lsh 的子进程入口。
 *
 * 为什么要有子进程而不是在主进程里直接跑：命令一旦卡住（`npm i`、死循环脚本），
 * 主进程阻塞就是整个界面卡死。子进程 + 现有终端管线（terminal:data/state/exit）
 * 等于零改造拿到隔离、超时、Ctrl+C 与进程树清理。
 *
 * 进程本身是 Electron 的二进制（`ELECTRON_RUN_AS_NODE=1`），不额外占磁盘：
 * 这就是「比 Git Bash 轻」的具体含义 —— 没有 MSYS 运行时，没有 coreutils 拷贝。
 *
 * 用法：
 *   node lshBoot.js                 交互模式（读 stdin，逐行执行）
 *   node lshBoot.js -c "<command>"  一次性执行（Agent 的 terminal_run 用）
 */
import readline from "node:readline";
import { LshSyntaxError } from "./lexer.js";
import { parseScript } from "./parse.js";
import { LshSession } from "./session.js";

function baseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  // 让子命令里的 `ls` 之类也能认出 UTF-8（Node 侧本来就没问题，这里给外部程序一个提示）
  env.LOOPSOAR_SHELL = "lsh";
  return env;
}

const write = (text: string): void => {
  process.stdout.write(text);
};

/** stderr 必须走独立的写入口：与 stdout 共用一个回调会让 `2>/dev/null` 失效、`2>&1` 重复输出。 */
const writeErr = (text: string): void => {
  process.stderr.write(text);
};

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const cwd = process.env.LOOPSOAR_LSH_CWD || process.cwd();
  const session = new LshSession({ cwd, env: baseEnv(), onOutput: write, onError: writeErr });

  // 一次性模式：Agent 的工具调用
  const commandIndex = args.indexOf("-c");
  if (commandIndex >= 0) {
    const command = args[commandIndex + 1] ?? "";
    const result = await session.run(command);
    // 已经流式写过的不要再写一遍（否则一条命令的输出会出现两次）；stdout 与 stderr 分开判断
    if (!result.streamed) write(result.out);
    if (result.err && !result.streamedErr) writeErr(result.err);
    process.exit(result.exitCode ?? result.code);
  }

  write(`Loopsoar Shell（lsh）— 内置轻量 bash 子集，输入 help 查看支持的命令\n`);
  write(session.prompt());

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false });
  let queue: Promise<void> = Promise.resolve();
  let pending = "";

  const complete = (source: string): boolean => {
    try {
      parseScript(source);
      return true;
    } catch (error) {
      return !(error instanceof LshSyntaxError && error.incomplete);
    }
  };

  rl.on("line", (line) => {
    // Ctrl+C 以 \x03 字节到达（不是 SIGINT）：中止当前命令，不结束会话
    if (line.includes("\x03")) {
      pending = "";
      session.interrupt();
      write("^C\n");
      if (!session.busy) write(session.prompt());
      return;
    }
    pending += line + "\n";
    if (!complete(pending)) {
      write("> ");
      return;
    }
    // 必须把这一行**捕获进闭包**：管道输入会在同一个 tick 里连发多行，
    // 用外部变量存「当前行」会让前一行的执行读到后一行的内容（实测 pwd 被 exit 覆盖）。
    const current = pending;
    pending = "";
    queue = queue.then(async () => {
      const result = await session.run(current);
      if (!result.streamed) write(result.out);
      if (result.err && !result.streamedErr) writeErr(result.err);
      if (result.exitCode !== undefined) {
        process.exit(result.exitCode);
      }
      write(session.prompt());
    });
  });

  rl.on("close", () => {
    if (pending) {
      const current = pending;
      pending = "";
      queue = queue.then(async () => {
        await session.run(current);
      });
    }
    void queue.then(() => process.exit(session.lastCode));
  });
}

void main();
