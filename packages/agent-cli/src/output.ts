/**
 * 输出层：同一份事件流，两种消费者。
 *
 *   · 人类模式（默认）：正文直接写 stdout，工具/思考写 stderr —— 这样
 *     `loopsoar-agent run "..." > answer.md` 拿到的就是干净的答案，而不是混着进度日志；
 *   · 机器模式（--json / --quiet）：每行一条 JSON（NDJSON），供脚本/编辑器插件消费。
 *
 * 为什么不用 TTY 检测自动切换：管道里也想看见进度的人很多，而 `--json` 是显式契约。
 * 颜色只在 TTY + 未设 NO_COLOR 时启用（重定向到文件时不该出现 ANSI 转义）。
 */
import type { ChunkItem } from "loopsoar-services/events";

export interface OutputOptions {
  json: boolean;
  quiet: boolean;
  showReasoning: boolean;
  noColor: boolean;
}

const ANSI = {
  dim: "\u001b[2m",
  bold: "\u001b[1m",
  accent: "\u001b[38;5;173m",
  ok: "\u001b[32m",
  warn: "\u001b[33m",
  err: "\u001b[31m",
  reset: "\u001b[0m",
};

export function createWriter(options: OutputOptions): {
  paint: (color: keyof typeof ANSI, text: string) => string;
  /** 事件入口：一次 run 的每个 ChunkItem 都过这里。 */
  event: (item: ChunkItem) => void;
  /** 人类可读的一行进度（走 stderr，不污染 stdout 的答案）。 */
  status: (text: string) => void;
  /** 最终结果块（人类模式）。 */
  summary: (text: string) => void;
} {
  const color = !options.noColor && !process.env.NO_COLOR && Boolean(process.stdout.isTTY);
  const paint = (key: keyof typeof ANSI, text: string): string => (color ? `${ANSI[key]}${text}${ANSI.reset}` : text);

  const event = (item: ChunkItem): void => {
    const type = String(item.meta?.type ?? "chunk");
    if (options.json) {
      // NDJSON：字段扁平、单行，方便 `jq -c` 逐行处理。
      process.stdout.write(
        JSON.stringify({
          type,
          content: item.content,
          ...(item.meta && Object.keys(item.meta).length > 0 ? { meta: item.meta } : {}),
        }) + "\n",
      );
      return;
    }
    switch (type) {
      case "chunk":
        process.stdout.write(item.content);
        return;
      case "reasoning":
        if (options.showReasoning && !options.quiet) process.stderr.write(paint("dim", item.content));
        return;
      case "tool_start": {
        if (options.quiet) return;
        const name = String(item.meta?.name ?? item.meta?.toolName ?? item.content ?? "tool");
        process.stderr.write("\n" + paint("accent", `▸ ${name}`) + "\n");
        return;
      }
      case "tool": {
        if (options.quiet) return;
        const ok = item.meta?.ok !== false;
        const head = String(item.content ?? "").split("\n")[0]?.slice(0, 160) ?? "";
        process.stderr.write(paint(ok ? "dim" : "err", `  ${ok ? "✓" : "✗"} ${head}`) + "\n");
        return;
      }
      case "progress": {
        if (options.quiet) return;
        const raw = String(item.content ?? "");
        // progress 里绝大多数是机器遥测（器魂判定、上下文占用、压缩统计），
        // 直接把 JSON 打到 stderr 只会把终端刷满。只显示「人类可读」的纯文本提示。
        if (raw.trim().startsWith("{")) return;
        const line = raw.trim().slice(0, 120);
        if (line) process.stderr.write(paint("dim", `  · ${line}`) + "\n");
        return;
      }
      case "error":
        process.stderr.write("\n" + paint("err", String(item.content ?? "错误")) + "\n");
        return;
      default:
        return;
    }
  };

  return {
    paint,
    event,
    status: (text) => {
      if (options.quiet || options.json) return;
      process.stderr.write(paint("dim", text) + "\n");
    },
    summary: (text) => {
      if (options.quiet || options.json) return;
      process.stderr.write("\n" + paint("dim", text) + "\n");
    },
  };
}
