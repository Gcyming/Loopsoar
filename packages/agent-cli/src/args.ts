/**
 * 极简参数解析（零依赖）。
 *
 * 为什么不引 commander/yargs：CLI 只需要「子命令 + 长选项 + 位置参数」三件事，
 * 而这两个库加起来比整个 CLI 还大；手写的解析器还能直接单测（见 tests/cli/args.spec.ts）。
 *
 * 支持的形状：
 *   loopsoar-agent run --agent code-reviewer --json "审查 src/app.ts"
 *   loopsoar-agent run --agent=code-reviewer -q
 *   loopsoar-agent run -            # 从 stdin 读任务
 *   loopsoar-agent run -- --不是选项的文本 --keep-going
 *
 * 约定：`--` 之后一律当位置参数；未知长选项报错（拼错选项必须立刻可见，而不是被当成任务文本）。
 */

export interface ParsedArgs {
  /** 子命令（第一个非选项参数），没有则为空串。 */
  command: string;
  /** 位置参数（子命令之后的非选项参数）。 */
  positionals: string[];
  /** 长选项：--key value / --key=value / --flag（布尔 true）。 */
  flags: Record<string, string | boolean>;
}

export class ArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArgsError";
  }
}

/** 需要取值的选项（其余长选项视为布尔开关）。 */
export const VALUE_FLAGS = new Set([
  "agent",
  "workspace",
  "max-rounds",
  "session",
  "mode",
  "model",
  "provider",
  "port",
  "data-dir",
]);

/** 布尔开关白名单（防止把 `--jsonx` 之类的拼写错误静默接受）。 */
export const BOOL_FLAGS = new Set([
  "json",
  "quiet",
  "verbose",
  "show-reasoning",
  "help",
  "version",
  "no-color",
  "self-check",
]);

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  let command = "";
  let afterSeparator = false;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? "";
    if (afterSeparator) {
      positionals.push(token);
      continue;
    }
    if (token === "--") {
      afterSeparator = true;
      continue;
    }
    // 短选项只支持最常见的几个：-h/-v/-q/-j（保持可记忆，不追求完备）。
    if (token === "-h") {
      flags.help = true;
      continue;
    }
    if (token === "-v") {
      flags.version = true;
      continue;
    }
    if (token === "-q") {
      flags.quiet = true;
      continue;
    }
    if (token === "-j") {
      flags.json = true;
      continue;
    }
    if (!token.startsWith("--")) {
      if (!command) command = token;
      else positionals.push(token);
      continue;
    }

    const body = token.slice(2);
    if (!body) throw new ArgsError("空选项 `--`");
    const eq = body.indexOf("=");
    const rawName = eq >= 0 ? body.slice(0, eq) : body;
    const inlineValue = eq >= 0 ? body.slice(eq + 1) : null;
    const name = rawName.trim();

    if (VALUE_FLAGS.has(name)) {
      if (inlineValue !== null) {
        flags[name] = inlineValue;
        continue;
      }
      const next = argv[index + 1];
      // 下一个 token 是选项时视为「没给值」：宁可报错，也不要把 --json 当成 agent 名。
      if (next === undefined || next.startsWith("--")) {
        throw new ArgsError(`选项 --${name} 需要一个值`);
      }
      flags[name] = next;
      index += 1;
      continue;
    }

    if (BOOL_FLAGS.has(name)) {
      if (inlineValue !== null) {
        flags[name] = inlineValue !== "false" && inlineValue !== "0";
        continue;
      }
      flags[name] = true;
      continue;
    }

    throw new ArgsError(`未知选项 --${name}（用 --help 看可用选项）`);
  }

  return { command, positionals, flags };
}

/** 读字符串选项；缺省返回 undefined（不返回空串，避免调用方判空写错）。 */
export function flagString(flags: ParsedArgs["flags"], name: string): string | undefined {
  const value = flags[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** 读数字选项；非法值抛 ArgsError（拼错 `--max-rounds abc` 必须立刻看见）。 */
export function flagNumber(flags: ParsedArgs["flags"], name: string): number | undefined {
  const value = flagString(flags, name);
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new ArgsError(`选项 --${name} 需要数字，收到 ${JSON.stringify(value)}`);
  return parsed;
}

/** 读布尔开关。 */
export function flagBool(flags: ParsedArgs["flags"], name: string): boolean {
  return flags[name] === true;
}
