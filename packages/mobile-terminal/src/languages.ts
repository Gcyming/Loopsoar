/**
 * LanguageRuntime 注册表：node / python3 起步，注册表式扩展 bun、deno、ruby、go…
 * 与 ShellProfile 同引擎：run_code = 写临时文件 → 解释器执行 → 流式事件 → 20k clip + spill → 超时杀进程树。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export interface LanguageRuntime {
  key: string;
  label: string;
  command: string;
  /** 探测参数：exit 0 即存在（如 --version）。 */
  probeArgs: string[];
  /** 解释器执行文件参数模板。 */
  execArgs(filePath: string): string[];
  /** 临时代码文件扩展名（含点，如 .mjs / .py）。 */
  fileExtension: string;
  encoding: "utf-8" | "gbk";
  initEnv?: Record<string, string>;
  suggestion?: string;
  priority: number;
}

export interface LanguageAvailability {
  key: string;
  label: string;
  command: string;
  available: boolean;
  reason?: string;
  suggestion?: string;
}

export const LANGUAGE_PROBE_TIMEOUT_MS = 3_000;
export const LANGUAGE_PROBE_CACHE_TTL_MS = 60_000;

/** 内置运行时；新增语言只需 register()，引擎不改。 */
export const BASE_LANGUAGE_RUNTIMES: readonly LanguageRuntime[] = [
  {
    key: "node",
    label: "Node.js",
    command: "node",
    probeArgs: ["--version"],
    execArgs: (filePath) => [filePath],
    fileExtension: ".mjs",
    encoding: "utf-8",
    initEnv: { NODE_NO_WARNINGS: "1" },
    suggestion: "请安装 Node.js，或改用 python3",
    priority: 10,
  },
  {
    key: "python3",
    label: "Python 3",
    command: "python3",
    probeArgs: ["--version"],
    execArgs: (filePath) => [filePath],
    fileExtension: ".py",
    encoding: "utf-8",
    initEnv: {
      PYTHONUNBUFFERED: "1",
      PYTHONIOENCODING: "utf-8",
      PYTHONDONTWRITEBYTECODE: "1",
    },
    suggestion: "请安装 python3，或改用 node",
    priority: 20,
  },
];

export type LanguageProbe = (runtime: LanguageRuntime) => Promise<{ ok: boolean; reason?: string }>;

/** 解释器入口的启动方式：可能直接 spawn，也可能经 sh 启动（入口脚本没有执行位时）。 */
export interface RuntimeInvocation {
  /** 真正要 spawn 的可执行文件。 */
  command: string;
  args: string[];
  /** true 表示 command 是 sh，args[0] 是解释器入口的真实路径。 */
  viaShell: boolean;
  /** 在 PATH 上解析到的入口绝对路径；解析不到时缺省。 */
  resolvedPath?: string;
}

/** 从 PATH 里找入口文件；command 自带路径分隔符时按路径处理。 */
export function resolveCommandPath(
  command: string,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (!command) return undefined;
  if (command.includes("/") || command.includes("\\")) return command;
  const rawPath = env.PATH ?? env.Path ?? "";
  const sep = process.platform === "win32" ? ";" : ":";
  const exts = process.platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of rawPath.split(sep)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // 继续找下一个目录
      }
    }
  }
  return undefined;
}

/** POSIX 下入口文件是否带执行位；Windows 恒为 true。 */
function hasExecBit(file: string): boolean {
  if (process.platform === "win32") return true;
  try {
    return (fs.statSync(file).mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** Android / 桌面 POSIX 上都可靠存在的 shell 候选。 */
const POSIX_SHELL_CANDIDATES = ["/system/bin/sh", "/bin/sh", "/usr/bin/sh"] as const;

function pickPosixShell(): string {
  for (const candidate of POSIX_SHELL_CANDIDATES) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // 下一个
    }
  }
  return "sh";
}

/**
 * 组装解释器的启动方式。
 *
 * 为什么需要这一层：APK 里的 assets 解压（Java FileOutputStream）不保留执行位，
 * Android 上 <runtime>/bin/python3 只是可读的脚本。直接 spawn 会得到 EACCES，
 * 而「sh 读脚本」不受执行位影响：sh <abs> args…。
 * 桌面 / 已经带 x 位的环境仍然走原来的直接 spawn，行为不变。
 */
export function resolveRuntimeInvocation(
  runtime: Pick<LanguageRuntime, "command">,
  args: string[],
  env: Record<string, string | undefined> = process.env,
): RuntimeInvocation {
  const resolvedPath = resolveCommandPath(runtime.command, env);
  if (process.platform === "win32" || !resolvedPath) {
    return { command: runtime.command, args, viaShell: false, ...(resolvedPath ? { resolvedPath } : {}) };
  }
  if (hasExecBit(resolvedPath)) {
    return { command: resolvedPath, args, viaShell: false, resolvedPath };
  }
  return { command: pickPosixShell(), args: [resolvedPath, ...args], viaShell: true, resolvedPath };
}

export interface LanguageRuntimeRegistryOptions {
  baseEnv?: Record<string, string | undefined>;
  runtimes?: readonly LanguageRuntime[];
  probe?: LanguageProbe;
  cacheTtlMs?: number;
  now?: () => number;
}

async function defaultLanguageProbe(
  runtime: LanguageRuntime,
  env: Record<string, string | undefined>,
): Promise<{ ok: boolean; reason?: string }> {
  return new Promise((resolve) => {
    let stderr = "";
    let child: ReturnType<typeof spawn>;
    // 入口可能是不带执行位的脚本（Android assets）：交给 resolveRuntimeInvocation 决定怎么启动。
    const invocation = resolveRuntimeInvocation(runtime, runtime.probeArgs, env);
    try {
      child = spawn(invocation.command, invocation.args, {
        env: env as NodeJS.ProcessEnv,
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
        timeout: LANGUAGE_PROBE_TIMEOUT_MS,
      });
    } catch (err) {
      resolve({ ok: false, reason: err instanceof Error ? err.message : String(err) });
      return;
    }
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 2_000) stderr += chunk.toString("utf8");
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      resolve({ ok: false, reason: err.code ? `${err.code}` : err.message });
    });
    child.on("close", (code, signal) => {
      if (code === 0) {
        resolve({ ok: true });
        return;
      }
      if (signal) {
        resolve({ ok: false, reason: "探测超时或被杀" });
        return;
      }
      resolve({ ok: false, reason: `退出码 ${code}${stderr.trim() ? "：" + stderr.trim().slice(0, 200) : ""}` });
    });
  });
}

export class LanguageRuntimeRegistry {
  private readonly runtimes: LanguageRuntime[];
  private readonly baseEnv: Record<string, string | undefined>;
  private readonly probe: LanguageProbe;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, { at: number; result: LanguageAvailability }>();

  constructor(opts: LanguageRuntimeRegistryOptions = {}) {
    this.baseEnv = opts.baseEnv ?? (process.env as Record<string, string | undefined>);
    this.cacheTtlMs = opts.cacheTtlMs ?? LANGUAGE_PROBE_CACHE_TTL_MS;
    this.now = opts.now ?? Date.now;
    this.runtimes = (opts.runtimes ?? BASE_LANGUAGE_RUNTIMES).map((r) => ({ ...r }));
    this.probe = opts.probe ?? ((runtime) => defaultLanguageProbe(runtime, this.baseEnv));
  }

  /** 注册（或覆盖同 key）一个运行时；引擎不感知具体语言。 */
  register(runtime: LanguageRuntime): void {
    const index = this.runtimes.findIndex((r) => r.key === runtime.key);
    if (index >= 0) this.runtimes[index] = { ...runtime };
    else this.runtimes.push({ ...runtime });
    this.cache.delete(runtime.key);
  }

  unregister(key: string): boolean {
    const index = this.runtimes.findIndex((r) => r.key === key);
    if (index < 0) return false;
    this.runtimes.splice(index, 1);
    this.cache.delete(key);
    return true;
  }

  list(): LanguageRuntime[] {
    return this.runtimes.slice();
  }

  get(key: string): LanguageRuntime | undefined {
    return this.runtimes.find((r) => r.key === key);
  }

  async detect(key: string): Promise<LanguageAvailability> {
    const runtime = this.get(key);
    if (!runtime) {
      return { key, label: key, command: "", available: false, reason: `未注册的运行时：${key}`, suggestion: this.availableKeys() };
    }
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < this.cacheTtlMs) return cached.result;
    const result = await this.probe(runtime);
    const availability: LanguageAvailability = {
      key: runtime.key,
      label: runtime.label,
      command: runtime.command,
      available: result.ok,
      ...(result.ok ? {} : { reason: result.reason ?? "不可用", suggestion: runtime.suggestion }),
    };
    this.cache.set(key, { at: this.now(), result: availability });
    return availability;
  }

  async detectAll(): Promise<LanguageAvailability[]> {
    return Promise.all(this.runtimes.map((r) => this.detect(r.key)));
  }

  async available(): Promise<LanguageRuntime[]> {
    const list = await this.detectAll();
    const keys = new Set(list.filter((x) => x.available).map((x) => x.key));
    return this.runtimes.filter((r) => keys.has(r.key)).sort((a, b) => a.priority - b.priority);
  }

  private availableKeys(): string {
    return this.runtimes.length ? `可用运行时：${this.runtimes.map((r) => r.key).join(", ")}` : "当前无已注册运行时";
  }

  clearCache(): void {
    this.cache.clear();
  }
}

export function createLanguageRuntimeRegistry(opts: LanguageRuntimeRegistryOptions = {}): LanguageRuntimeRegistry {
  return new LanguageRuntimeRegistry(opts);
}
