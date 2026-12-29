import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ActivityProbe, PhysicalActivityKind } from "./takeover.js";

export interface WindowsActivityProbeOptions {
  readonly parentPid?: number;
  /** 已构建好的探针路径（打包态/测试注入）。 */
  readonly binaryPath?: string;
  readonly sourcePath?: string;
}

function sourceCandidates(explicit?: string): string[] {
  if (explicit) return [explicit];
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../../tools/screen/activity.cs"),
    path.resolve(here, "../tools/screen/activity.cs"),
    path.resolve(process.cwd(), "packages/shell/tools/screen/activity.cs"),
  ];
  const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resources) candidates.push(path.join(resources, "tools", "screen", "activity.cs"));
  return [...new Set(candidates)];
}

function compilerCandidates(): string[] {
  const windir = process.env.WINDIR ?? "C:\\Windows";
  return [
    path.join(windir, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"),
    path.join(windir, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe"),
  ];
}

function compileActivityProbe(sourcePath: string): string | null {
  let source: Buffer;
  try {
    source = fs.readFileSync(sourcePath);
  } catch {
    return null;
  }
  const hash = createHash("sha256").update(source).digest("hex").slice(0, 12);
  const dir = path.join(os.tmpdir(), "loopsoar-screen-activity");
  const output = path.join(dir, `activity-${hash}.exe`);
  if (fs.existsSync(output)) return output;
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    return null;
  }
  for (const compiler of compilerCandidates()) {
    if (!fs.existsSync(compiler)) continue;
    try {
      execFileSync(
        compiler,
        ["/nologo", "/optimize+", `/out:${output}`, sourcePath],
        { windowsHide: true, stdio: "ignore", timeout: 15_000 },
      );
      if (fs.existsSync(output)) return output;
    } catch {
      // 尝试下一套 .NET Framework 编译器。
    }
  }
  return null;
}

/**
 * Windows 本机物理输入活动探针。只报告 mouse/keyboard/wheel 类别，不记录键值、坐标或轨迹。
 * 探针不可用或退出时必须由上层关闭真实输入，不能静默降级。
 */
export class WindowsActivityProbe implements ActivityProbe {
  private child: ChildProcess | null = null;
  private listener: ((kind: PhysicalActivityKind) => void) | null = null;
  private unavailable: (() => void) | null = null;
  private buffer = "";
  private stopping = false;

  constructor(private readonly options: WindowsActivityProbeOptions = {}) {}

  start(
    listener: (kind: PhysicalActivityKind) => void,
    onUnavailable?: () => void,
  ): boolean {
    this.stop();
    if (process.platform !== "win32") return false;
    const binary = this.resolveBinary();
    if (!binary) return false;
    this.listener = listener;
    this.unavailable = onUnavailable ?? null;
    this.stopping = false;
    let child: ChildProcess;
    try {
      child = spawn(binary, ["--parent-pid", String(this.options.parentPid ?? process.pid)], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return false;
    }
    this.child = child;
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string | Buffer) => this.consume(String(chunk)));
    child.once("error", () => this.fail());
    child.once("exit", () => {
      if (this.child === child) this.child = null;
      if (!this.stopping) this.fail();
    });
    return true;
  }

  stop(): void {
    this.stopping = true;
    this.listener = null;
    this.unavailable = null;
    this.buffer = "";
    const child = this.child;
    this.child = null;
    if (child) {
      try {
        child.kill();
      } catch {
        // 进程已退出。
      }
    }
  }

  private resolveBinary(): string | null {
    if (this.options.binaryPath && fs.existsSync(this.options.binaryPath)) {
      return this.options.binaryPath;
    }
    const source = sourceCandidates(this.options.sourcePath).find((candidate) => fs.existsSync(candidate));
    return source ? compileActivityProbe(source) : null;
  }

  private consume(chunk: string): void {
    this.buffer += chunk;
    while (true) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) {
        if (this.buffer.length > 128) this.buffer = "";
        return;
      }
      const kind = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (kind === "mouse" || kind === "keyboard" || kind === "wheel") {
        this.listener?.(kind);
      }
    }
  }

  private fail(): void {
    this.stopping = true;
    const notify = this.unavailable;
    this.listener = null;
    this.unavailable = null;
    const child = this.child;
    this.child = null;
    if (child) {
      try {
        child.kill();
      } catch {
        // 已退出。
      }
    }
    notify?.();
  }
}

export function createWindowsActivityProbe(
  options: WindowsActivityProbeOptions = {},
): ActivityProbe {
  return new WindowsActivityProbe(options);
}
