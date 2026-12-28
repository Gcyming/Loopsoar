/**
 * 外部 CLI 运行时：把一条用户消息交给 Claude Code / Codex / OpenCode / Hermes 之类的子进程，
 * 把它的输出实时转成 Loopsoar 的流事件。
 *
 * 为什么放在壳层而不是 core：这里要做三件纯逻辑层不该碰的事 ——
 *   ① spawn 子进程（含 Windows 的 .cmd 经由 cmd.exe 启动）；
 *   ② 进程树回收（只杀直接子进程会留下孙进程并占着管道，见 terminalSession 的同款结论）；
 *   ③ 超时与 abort。参数拼装和输出解析仍在 core（可单测）。
 *
 * 事件契约：与 ChatService 完全一致（ChunkItem: { content, meta.type }），
 * 所以渲染层的 chat:stream:* 渲染路径、消息持久化、呼吸灯都不需要改一行。
 */
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  buildExternalCliCommand,
  createParseState,
  parseExternalCliLine,
  presetOf,
  type ExternalCliEvent,
  type ExternalCliKind,
} from "loopsoar-core/externalCli";

export interface ExternalCliRunInput {
  kind: ExternalCliKind;
  prompt: string;
  cwd: string;
  model?: string;
  /** 推理档位（由 chatExternal 透传；不支持的 CLI 会忽略）。 */
  reasoningEffort?: string;
  resumeSessionId?: string;
  bin?: string;
  customArgs?: string[];
  /** 单轮上限（默认 10 分钟）：外部 CLI 卡住不能把会话钉死。 */
  timeoutMs?: number;
  /** 每个归一事件（text/reasoning/tool/session/done/error）。 */
  onEvent: (event: ExternalCliEvent) => void;
  /** abort 信号：用户点停止 / 会话被删。 */
  signal?: AbortSignal;
}

export interface ExternalCliRunResult {
  /** 进程是否正常退出（code=0）。 */
  ok: boolean;
  exitCode: number | null;
  /** 外部 CLI 自己的会话 id（下次可用它续接）。 */
  sessionId?: string;
  /** 累积正文（事件里可能没有最终全文）。 */
  text: string;
  /** 失败原因（stderr 摘要 / 退出码 / 超时）。 */
  error?: string;
  aborted: boolean;
}

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * 在 PATH 里找可执行文件（含 Windows 的 .cmd/.exe/.bat 扩展）。
 * 为什么不用 `which` 命令：Windows 上没有它，而 spawnSync 每次调用都是一次进程创建；
 * 直接用 PATH 拼接 + 扩展名探测是纯读操作，设置页每次打开都能承受。
 */
export function resolveExecutable(bin: string): string | null {
  const trimmed = bin.trim();
  if (!trimmed) return null;
  // 已经是绝对/相对路径：存在即用（用户可能填了完整路径）。
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return isExecutableEntry(trimmed) ? path.resolve(trimmed) : null;
  }
  const pathVar = process.env.PATH ?? process.env.Path ?? "";
  const dirs = pathVar.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
      : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, trimmed + ext.toLowerCase());
      if (isExecutableEntry(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * 是不是一个可执行的目录项。
 *
 * Windows 的「应用执行别名」（`%LOCALAPPDATA%\Microsoft\WindowsApps\hermes.exe` 等）是特殊
 * 重解析点：`existsSync`/`statSync` 会 EACCES，只有 `lstatSync` 能看到它是一条符号链接，
 * 但 `spawn` 该路径是能正常启动应用的。漏掉这一条会误判「没装」。
 */
function isExecutableEntry(candidate: string): boolean {
  try {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return true;
  } catch {
    // 执行别名 stat 会失败，继续用 lstat 判断
  }
  try {
    const st = fs.lstatSync(candidate);
    return st.isFile() || st.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * PATH 中所有同名可执行文件（按 PATH 顺序，去重）。
 *
 * 为什么不能只取第一个：Windows 上同名入口可能不止一个 —— 例如 Hermes 更新后
 * 旧的 `Local\hermes\bin\hermes.exe` 会变成点开即退的失效 shim，而真正的
 * 应用执行别名在 `WindowsApps\hermes.exe`。只取第一个就会一直撞在坏入口上。
 */
export function resolveAllExecutables(bin: string): string[] {
  const trimmed = bin.trim();
  if (!trimmed) return [];
  if (trimmed.includes("/") || trimmed.includes("\\")) {
    return isExecutableEntry(trimmed) ? [path.resolve(trimmed)] : [];
  }
  const pathVar = process.env.PATH ?? process.env.Path ?? "";
  const dirs = pathVar.split(path.delimiter).filter(Boolean);
  const exts =
    process.platform === "win32"
      ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
      : [""];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, trimmed + ext.toLowerCase());
      try {
        if (!isExecutableEntry(candidate)) continue;
        const key = process.platform === "win32" ? candidate.toLowerCase() : candidate;
        if (seen.has(key)) break;
        seen.add(key);
        out.push(candidate);
        break;
      } catch {
        // 权限/损坏条目：跳过
      }
    }
  }
  return out;
}

/** Windows 上必须杀整棵树：只杀直接子进程会留下孙进程并占着管道。 */
function killTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === "win32") {
    try {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 5_000 });
    } catch {
      child.kill("SIGKILL");
    }
    return;
  }
  child.kill("SIGKILL");
}

export async function runExternalCli(input: ExternalCliRunInput): Promise<ExternalCliRunResult> {
  /** 每一轮只发一次内部 done：提前返回（已中止/找不到入口/启动失败）与正常收尾走同一个出口。 */
  let terminalEmitted = false;
  const emitDone = (finalText?: string): void => {
    if (terminalEmitted) return;
    terminalEmitted = true;
    input.onEvent({ type: "done", ...(finalText ? { finalText } : {}) });
  };
  if (input.signal?.aborted) {
    emitDone();
    return { ok: false, exitCode: null, text: "", error: "用户已停止", aborted: true };
  }
  const preset = presetOf(input.kind);
  const resolvedBin = input.bin?.trim() || (preset?.bin ? resolveExecutable(preset.bin) ?? "" : "");
  if (!resolvedBin) {
    emitDone();
    return {
      ok: false,
      exitCode: null,
      text: "",
      // 没装就明确说「没装 + 怎么装」，而不是让用户对着一条 ENOENT 猜。
      error:
        input.kind === "custom"
          ? "自定义命令未填写：设置 → 智能体 → 连接方式选「自定义命令」并填写可执行文件"
          : `找不到可执行文件 ${preset?.bin ?? input.kind}：先装好并确认终端里能直接运行（${preset?.docs ?? "见官方文档"}）`,
      aborted: false,
    };
  }

  const command = buildExternalCliCommand(
    {
      kind: input.kind,
      prompt: input.prompt,
      cwd: input.cwd,
      ...(input.model ? { model: input.model } : {}),
      ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}),
    ...(input.resumeSessionId ? { resumeSessionId: input.resumeSessionId } : {}),
      ...(input.bin ? { customBin: input.bin } : {}),
      ...(input.customArgs ? { customArgs: input.customArgs } : {}),
    },
    { platform: process.platform, resolvedBin, comspec: process.env.ComSpec },
  );

  const startedAt = Date.now();
  const parseState = createParseState();
  let text = "";
  let finalText: string | undefined;
  let stderrTail = "";
  let aborted = false;

  let child: ChildProcess;
  try {
    child = spawn(command.command, command.args, {
      cwd: input.cwd,
      env: process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    emitDone();
    return {
      ok: false,
      exitCode: null,
      text: "",
      error: err instanceof Error ? err.message : String(err),
      aborted: false,
    };
  }

  /**
   * 中止 = 立刻结算，不等进程退出。
   *
   * 旧实现 killTree 之后仍然 await 子进程的 close：一旦孙进程还占着管道（或 cmd.exe 未被回收），
   * close 永远不来，这一轮就永远不结束 —— 会话被锁、停止键看起来没反应、界面卡在「正在输出」。
   * 现在 abort 先 resolve，进程在后台被回收。
   */
  let settle: ((code: number | null) => void) | null = null;
  const onAbort = (): void => {
    if (aborted) return;
    aborted = true;
    emitDone(text);
    killTree(child);
    settle?.(null);
  };
  input.signal?.addEventListener("abort", onAbort, { once: true });

  const timer = setTimeout(() => {
    if (aborted) return;
    aborted = true;
    emitDone(text);
    killTree(child);
    settle?.(null);
  }, input.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  /**
   * 心跳：外部 CLI（尤其是会联网/跑工具的）可能几十秒没有输出。
   * 不发声的话用户看到的就是「卡死了」——每 20s 推一条人类可读的进度旁注。
   */
  let lastOutputAt = Date.now();
  const heartbeat = setInterval(() => {
    if (aborted) return;
    const idleSec = Math.round((Date.now() - lastOutputAt) / 1000);
    if (idleSec < 20) return;
    input.onEvent({
      type: "progress",
      note: `${preset?.label ?? input.kind} 仍在执行（已 ${Math.round((Date.now() - startedAt) / 1000)}s，最近 ${idleSec}s 无输出）`,
    });
  }, 20_000);

  const handleLine = (line: string): void => {
    if (aborted) return;
    const events = parseExternalCliLine(input.kind, line, parseState);
    for (const event of events) {
      if (aborted) break;
      if (event.type === "text") text += event.text;
      if (event.type === "done" && event.finalText) finalText = event.finalText;
      input.onEvent(event);
    }
  };

  const exitCode = await new Promise<number | null>((resolve) => {
    settle = resolve;
    let stdoutBuffer = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (aborted) return;
      lastOutputAt = Date.now();
      stdoutBuffer += chunk;
      // 按行切分：最后一段可能是不完整行，留到下一次 data 或 exit 再处理。
      let index = stdoutBuffer.indexOf("\n");
      while (index >= 0) {
        handleLine(stdoutBuffer.slice(0, index));
        stdoutBuffer = stdoutBuffer.slice(index + 1);
        index = stdoutBuffer.indexOf("\n");
      }
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      if (aborted) return;
      // 只保留尾部：CLI 出错时真正有用的信息几乎总在最后几行。
      stderrTail = (stderrTail + chunk).slice(-4000);
    });
    child.on("error", (err: Error) => {
      if (aborted) return;
      stderrTail += `\n${err.message}`;
      resolve(null);
    });
    child.on("close", (code: number | null) => {
      if (aborted) return;
      if (stdoutBuffer.trim()) handleLine(stdoutBuffer);
      resolve(code);
    });
  }).finally(() => {
    clearTimeout(timer);
    clearInterval(heartbeat);
    input.signal?.removeEventListener("abort", onAbort);
  });

  emitDone(finalText ?? text);

  const ok = !aborted && exitCode === 0;
  return {
    ok,
    exitCode,
    ...(parseState.sessionId ? { sessionId: parseState.sessionId } : {}),
    text: finalText ?? text,
    ...(ok
      ? {}
      : {
          error: aborted
            ? "外部 CLI 被中止或超时"
            : stderrTail.trim().split("\n").slice(-3).join("\n") || `外部 CLI 退出码 ${exitCode ?? "未知"}`
        }),
    aborted,
  };
}
