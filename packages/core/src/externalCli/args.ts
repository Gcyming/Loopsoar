/**
 * 每个外部 CLI 的「怎么调用」：参数拼装（纯函数，可单测）。
 *
 * 原则：**一律走各自的非交互模式**（一次性提示进、事件/文本出），因为 Loopsoar 要的是
 * 「一轮对话」，不是接管对方的 TUI。参数全部来自 `--help` 实测，不靠猜：
 *   · claude  -p + --output-format stream-json（必须配 --verbose，否则 CLI 拒绝）+ --include-partial-messages
 *   · codex   exec <prompt> --json
 *   · opencode run --format json <prompt>（-s 续会话，-m provider/model）
 *   · hermes  -z <prompt>（单次执行，纯文本输出）
 *   · gemini  -p <prompt> --output-format json
 *
 * 提示词一律作为**独立 argv 元素**传给进程，不拼进 shell 字符串：
 * 用户消息里的引号/反引号/换行不会变成命令注入，也不需要自己做转义。
 */
import type { ExternalCliInvocation } from "./types.js";
import { normalizeCliEffort } from "./acp.js";

export interface ExternalCliCommand {
  /** 可执行文件（PATH 名或绝对路径）。 */
  command: string;
  args: string[];
  /** 需要经过 shell 才能启动（Windows 的 .cmd 需要；其余平台为 false）。 */
  viaShell: boolean;
}

export interface BuildArgsOptions {
  /** 平台：Windows 上 npm 全局包装是 .cmd，Node 不允许直接 spawn。 */
  platform?: NodeJS.Platform;
  /** 解析后的可执行绝对路径（壳层用 which 找到的）；缺省用预设 bin。 */
  resolvedBin?: string;
  /** Windows 的命令解释器（壳层从 process.env.ComSpec 取，core 不直接读环境）。 */
  comspec?: string;
}

/**
 * 把 {prompt}/{model}/{cwd} 占位替换进自定义参数模板。
 * 不做 shell 引号处理：占位符替换后仍然是**单个 argv 元素**，由调用方决定是否拆分。
 */
/** 老名字保留：内部统一走 normalizeCliEffort（白名单在 acp.ts 单一产地）。 */
function claudeEffort(raw: string | undefined): string | null {
  return normalizeCliEffort("claude", raw);
}

function expandTemplate(template: readonly string[], invocation: ExternalCliInvocation): string[] {
  return template.map((item) =>
    item
      .replaceAll("{prompt}", invocation.prompt)
      .replaceAll("{model}", invocation.model ?? "")
      .replaceAll("{cwd}", invocation.cwd)
      .replaceAll("{session}", invocation.resumeSessionId ?? ""),
  );
}

/**
 * 构造一次调用的命令。
 *
 * `viaShell` 只在 Windows 且可执行是 .cmd/.bat 时为 true —— 这是 Node 的硬约束：
 * 自 18.20/20.12 起 spawn 不再允许直接执行批处理（CVE-2024-27980 的修复），
 * 必须经由 cmd.exe。此时参数仍逐个传，不做字符串拼接。
 */
export function buildExternalCliCommand(
  invocation: ExternalCliInvocation,
  options: BuildArgsOptions = {},
): ExternalCliCommand {
  const platform = options.platform ?? "win32";
  const bin = options.resolvedBin?.trim() || invocation.customBin?.trim() || "";
  const needsShell = platform === "win32" && /\.(cmd|bat)$/i.test(bin);

  const finish = (command: string, args: string[]): ExternalCliCommand =>
    needsShell
      ? { command: options.comspec?.trim() || "cmd.exe", args: ["/d", "/s", "/c", command, ...args], viaShell: false }
      : { command, args, viaShell: false };

  switch (invocation.kind) {
    case "claude": {
      const args = ["-p", invocation.prompt, "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
      if (invocation.model) args.push("--model", invocation.model);
      // Claude Code 自己就接受 low/medium/high/xhigh/max（实测 --help）。
      const effort = claudeEffort(invocation.reasoningEffort);
      if (effort) args.push("--effort", effort);
      if (invocation.resumeSessionId) args.push("--resume", invocation.resumeSessionId);
      return finish(bin || "claude", args);
    }
    case "codex": {
      const args = ["exec", invocation.prompt, "--json"];
      if (invocation.model) args.push("--model", invocation.model);
      // codex 的续接走 `codex exec resume <id>`；这里用子命令形式保持兼容。
      if (invocation.resumeSessionId) return finish(bin || "codex", ["exec", "resume", invocation.resumeSessionId, invocation.prompt, "--json"]);
      return finish(bin || "codex", args);
    }
    case "opencode": {
      // --thinking 是 opencode 输出思考块的开关：不开就**完全没有 reasoning 事件**，
      // 界面上也就不会有思考历程（用户反馈「没有思考历程」的直接原因）。
      // 注意：推理档位不能走 `-m provider/model#high` —— 实测该模型会回
      // "Variant unavailable"，整轮直接失败，所以这里不传档位（宁可忽略，也不能报错）。
      const args = ["run", "--format", "json", "--thinking"];
      if (invocation.model) args.push("-m", invocation.model);
      if (invocation.resumeSessionId) args.push("-s", invocation.resumeSessionId);
      args.push(invocation.prompt);
      return finish(bin || "opencode", args);
    }
    case "hermes": {
      const args = ["-z", invocation.prompt];
      if (invocation.model) args.push("-m", invocation.model);
      // Hermes 自己接受 none/minimal/low/medium/high/xhigh/max/ultra（实测 --help）。
      const reasoning = normalizeCliEffort("hermes", invocation.reasoningEffort);
      if (reasoning) args.push("--reasoning", reasoning);
      if (invocation.resumeSessionId) args.push("--resume", invocation.resumeSessionId);
      return finish(bin || "hermes", args);
    }
    case "gemini": {
      const args = ["-p", invocation.prompt, "--output-format", "json"];
      if (invocation.model) args.push("--model", invocation.model);
      return finish(bin || "gemini", args);
    }
    case "custom": {
      const template = invocation.customArgs && invocation.customArgs.length > 0 ? invocation.customArgs : ["{prompt}"];
      const expanded = expandTemplate(template, invocation);
      return finish(bin || invocation.customBin || "", expanded);
    }
    default:
      return finish(bin, [invocation.prompt]);
  }
}
