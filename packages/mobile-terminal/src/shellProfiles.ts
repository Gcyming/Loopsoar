/**
 * ShellProfile 注册表：9 个 shell 的 spawn 模板 / 引号规则 / 行尾 / 编码 / 探测 / 替代建议。
 * 数据驱动、零平台硬编码：是否可用只由「PATH 上探测是否成功」决定。
 */
import { spawn } from "node:child_process";

export type ShellKey =
  /** Loopsoar 内置 shell：跑在 Node 进程里，零外部依赖（见 packages/mobile-shell）。 */
  | "loopsoar"
  | "bash"
  | "sh"
  | "dash"
  | "zsh"
  | "ksh"
  | "fish"
  | "cmd"
  | "powershell"
  | "pwsh";

export type ShellKind = "posix" | "fish" | "windows";
export type ShellSyntax = "posix" | "fish" | "cmd" | "powershell";

export interface ShellProfile {
  key: ShellKey;
  label: string;
  kind: ShellKind;
  /** 可执行名或绝对路径（探测与 spawn 同源）。 */
  command: string;
  /** 探测参数：执行后 exit 0 即视为存在。 */
  probeArgs: string[];
  /** 一次性命令参数模板。 */
  execArgs(command: string): string[];
  /** 持久终端参数（v1 管道模式）。 */
  persistentArgs: string[];
  /** 持久模式就绪后写入 stdin 的首条初始化命令（PS 家族统一输出编码为 UTF-8）。 */
  initInput?: string;
  lineEnding: "lf" | "crlf";
  encoding: "utf-8" | "gbk";
  /** Windows 家族需要逐字命令行（windowsVerbatimArguments）。 */
  verbatim?: boolean;
  shellSyntax: ShellSyntax;
  initEnv?: Record<string, string>;
  /** 不可用时的替代建议（UI 直接展示）。 */
  suggestion?: string;
  /** 默认 shell 选择优先级：数字小者优先。 */
  priority: number;
  /**
   * 内置 shell（由应用自身实现，不对应任何可执行文件）。
   *
   * 为什么要有这个标记：ExecEngine（agent 的 ops_bash）必须 spawn 真进程，
   * 一旦它把内置档当默认就变成「spawn loopsoar ENOENT」——这是真实踩到的坑。
   * 有标记后，defaultProfile() 会跳过它，只有交互式终端才用它。
   */
  builtin?: boolean;
}

export interface ShellAvailability {
  key: ShellKey;
  label: string;
  command: string;
  available: boolean;
  reason?: string;
  suggestion?: string;
}

/** 内置 shell 的档位 key：任何平台、任何设备都可用（不 spawn 进程）。 */
export const BUILTIN_SHELL_KEY = "loopsoar" as const;

export const PROBE_TIMEOUT_MS = 3_000;
export const PROBE_CACHE_TTL_MS = 60_000;

const PS1_SUPPRESS = { PS1: "", PS2: "", HISTFILE: "/dev/null" } as const;

/** PowerShell 家族：一次性与持久模式都先把控制台输出编码统一为 UTF-8（zh-CN 默认 GBK 会乱码）。 */
const PS_UTF8_PREAMBLE = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8";

/**
 * 内置 shell 定义清单；宿主可用 overrides 覆盖单个字段（测试 mock 依赖此能力）。
 *
 * 第一个条目 loopsoar 不是系统 shell，而是 packages/mobile-shell 实现的**进程内** shell。
 * 为什么把它排第一：Android 上 bash/dash/fish 全都不存在，探测只会得到一堆 ⛔；
 * 而内置 shell 永远可用、永远同一套行为，priority 0 让它成为默认选择。
 */
export const BASE_SHELL_PROFILES: readonly ShellProfile[] = [
  {
    key: "loopsoar",
    label: "Loopsoar Shell",
    kind: "posix",
    // 不是可执行文件：探测恒为 available（见 detect() 对内置档的特判）
    command: "loopsoar",
    probeArgs: [],
    execArgs: (command) => ["-c", command],
    persistentArgs: [],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    suggestion: "内置 shell 由应用自身提供，永远可用",
    priority: 100,
    builtin: true,
  },
  {
    key: "bash",
    label: "Bash",
    kind: "posix",
    command: "bash",
    probeArgs: ["--noprofile", "--norc", "-c", "exit 0"],
    execArgs: (command) => ["--noprofile", "--norc", "-c", command],
    persistentArgs: ["--noprofile", "--norc", "-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    initEnv: { ...PS1_SUPPRESS },
    suggestion: "可改用 sh 或 dash",
    priority: 10,
  },
  {
    key: "zsh",
    label: "Zsh",
    kind: "posix",
    command: "zsh",
    probeArgs: ["-f", "-c", "exit 0"],
    execArgs: (command) => ["-f", "-c", command],
    persistentArgs: ["-f", "-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    initEnv: { ...PS1_SUPPRESS },
    suggestion: "可改用 bash",
    priority: 30,
  },
  {
    key: "dash",
    label: "Dash",
    kind: "posix",
    command: "dash",
    probeArgs: ["-c", "exit 0"],
    execArgs: (command) => ["-c", command],
    persistentArgs: ["-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    initEnv: { ...PS1_SUPPRESS },
    suggestion: "可改用 sh 或 bash",
    priority: 35,
  },
  {
    key: "sh",
    label: "POSIX sh",
    kind: "posix",
    command: "sh",
    probeArgs: ["-c", "exit 0"],
    execArgs: (command) => ["-c", command],
    persistentArgs: ["-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    initEnv: { ...PS1_SUPPRESS },
    suggestion: "可改用 bash",
    priority: 40,
  },
  {
    key: "fish",
    label: "Fish",
    kind: "fish",
    command: "fish",
    probeArgs: ["--no-config", "-c", "exit 0"],
    execArgs: (command) => ["--no-config", "-c", command],
    persistentArgs: ["--no-config", "-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "fish",
    initEnv: { fish_greeting: "" },
    suggestion: "可改用 bash 或 zsh",
    priority: 45,
  },
  {
    key: "ksh",
    label: "Ksh",
    kind: "posix",
    command: "ksh",
    probeArgs: ["-c", "exit 0"],
    execArgs: (command) => ["-c", command],
    persistentArgs: ["-i"],
    lineEnding: "lf",
    encoding: "utf-8",
    shellSyntax: "posix",
    initEnv: { ...PS1_SUPPRESS },
    suggestion: "可改用 bash 或 dash",
    priority: 50,
  },
  {
    key: "pwsh",
    label: "PowerShell 7+",
    kind: "windows",
    command: "pwsh",
    probeArgs: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "exit 0"],
    execArgs: (command) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `${PS_UTF8_PREAMBLE}; ${command}`],
    persistentArgs: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
    lineEnding: "crlf",
    encoding: "utf-8",
    shellSyntax: "powershell",
    initInput: `${PS_UTF8_PREAMBLE}\r\n`,
    initEnv: { POWERSHELL_TELEMETRY_OPTOUT: "1" },
    suggestion: "可改用 Windows PowerShell 5.1 或 cmd",
    priority: 15,
  },
  {
    key: "cmd",
    label: "Cmd",
    kind: "windows",
    command: "cmd.exe",
    probeArgs: ["/d", "/s", "/c", "exit 0"],
    execArgs: (command) => ["/d", "/s", "/c", quoteCmdArgs(command)],
    persistentArgs: ["/d", "/q", "/k"],
    lineEnding: "crlf",
    encoding: "gbk",
    verbatim: true,
    shellSyntax: "cmd",
    initEnv: {},
    suggestion: "Windows 宿主请确认 COMSPEC 或 cmd.exe 在 PATH 上",
    priority: 20,
  },
  {
    key: "powershell",
    label: "Windows PowerShell 5.1",
    kind: "windows",
    command: "powershell",
    probeArgs: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "exit 0"],
    execArgs: (command) => ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", `${PS_UTF8_PREAMBLE}; ${command}`],
    persistentArgs: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "-"],
    lineEnding: "crlf",
    encoding: "utf-8",
    shellSyntax: "powershell",
    initInput: `${PS_UTF8_PREAMBLE}\r\n`,
    initEnv: {},
    suggestion: "可改用 pwsh 7+ 或 cmd",
    priority: 25,
  },
];

export const PROFILE_KEYS: readonly ShellKey[] = BASE_SHELL_PROFILES.map((p) => p.key);

/** POSIX 单参数引号：'a b' → 'a b'，内部单引号 → '\''。 */
export function quotePosixArg(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** cmd 参数引号：整体加双引号，内部双引号转义为 \"。 */
export function quoteCmdArgs(value: string): string {
  return `"${value.replace(/"/g, '\\"')}"`;
}

export interface ProbeResult {
  ok: boolean;
  reason?: string;
}

export type ShellProbe = (profile: ShellProfile) => Promise<ProbeResult>;

export interface ShellProfileRegistryOptions {
  baseEnv?: Record<string, string | undefined>;
  overrides?: Partial<Record<ShellKey, Partial<ShellProfile>>>;
  /** 整体替换探测实现（测试用；默认真 spawn）。 */
  probe?: ShellProbe;
  cacheTtlMs?: number;
  now?: () => number;
}

/** 默认探测：spawn(profile.command, profile.probeArgs)，exit 0 即存在；不抛错。 */
async function defaultShellProbe(
  profile: ShellProfile,
  env: Record<string, string | undefined>,
): Promise<ProbeResult> {
  return new Promise((resolve) => {
    let stderr = "";
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(profile.command, profile.probeArgs, {
        env: env as NodeJS.ProcessEnv,
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
        windowsVerbatimArguments: profile.verbatim === true,
        timeout: PROBE_TIMEOUT_MS,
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
        resolve({ ok: false, reason: `探测超时或被杀（${PROBE_TIMEOUT_MS}ms）` });
        return;
      }
      const detail = stderr.trim() ? `：${stderr.trim().slice(0, 200)}` : "";
      resolve({ ok: false, reason: `退出码 ${code}${detail}` });
    });
  });
}

/**
 * ShellProfileRegistry：探测结果缓存（默认 60s），可用者注册进清单；
 * 缺失者保留在清单中并携带 unavailable + suggestion，供 UI 提示替代方案。
 */
export class ShellProfileRegistry {
  private readonly definitions: ShellProfile[];
  private readonly baseEnv: Record<string, string | undefined>;
  private readonly probe: ShellProbe;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<ShellKey, { at: number; result: ShellAvailability }>();

  constructor(opts: ShellProfileRegistryOptions = {}) {
    this.baseEnv = opts.baseEnv ?? (process.env as Record<string, string | undefined>);
    this.cacheTtlMs = opts.cacheTtlMs ?? PROBE_CACHE_TTL_MS;
    this.now = opts.now ?? Date.now;
    this.definitions = BASE_SHELL_PROFILES.map((def) => ({
      ...def,
      ...(opts.overrides?.[def.key] ?? {}),
    }));
    this.probe = opts.probe ?? ((profile) => defaultShellProbe(profile, this.baseEnv));
  }

  /** 当前定义清单（含未探测者）。 */
  list(): ShellProfile[] {
    return this.definitions.slice();
  }

  get(key: ShellKey): ShellProfile {
    const found = this.definitions.find((p) => p.key === key);
    if (!found) throw new Error(`未知 shell profile：${key}`);
    return found;
  }

  /** 单 profile 探测（带缓存）；从不抛错。 */
  async detect(key: ShellKey): Promise<ShellAvailability> {
    const cached = this.cache.get(key);
    if (cached && this.now() - cached.at < this.cacheTtlMs) return cached.result;
    const profile = this.get(key);
    // 内置 shell 不 spawn 任何进程：探测恒为可用，理由写在 reason-free 的成功分支里。
    // 这里必须特判而不是让 defaultShellProbe 去 spawn "loopsoar"——
    // 那会在 PATH 上找不到而误报不可用，正好把最该可用的一个档标成 ⛔。
    if (profile.key === BUILTIN_SHELL_KEY) {
      const builtin: ShellAvailability = {
        key: profile.key,
        label: profile.label,
        command: profile.command,
        available: true,
      };
      this.cache.set(key, { at: this.now(), result: builtin });
      return builtin;
    }
    const result = await this.probe(profile);
    const availability: ShellAvailability = {
      key: profile.key,
      label: profile.label,
      command: profile.command,
      available: result.ok,
      ...(result.ok ? {} : { reason: result.reason ?? "不可用", suggestion: profile.suggestion }),
    };
    this.cache.set(key, { at: this.now(), result: availability });
    return availability;
  }

  /** 全量探测（并发；每项独立失败）。 */
  async detectAll(): Promise<ShellAvailability[]> {
    return Promise.all(this.definitions.map((p) => this.detect(p.key)));
  }

  /** 仅可用 profile（按 priority 排序）。 */
  async available(): Promise<ShellProfile[]> {
    const list = await this.detectAll();
    const keys = new Set(list.filter((x) => x.available).map((x) => x.key));
    return this.definitions.filter((p) => keys.has(p.key)).sort((a, b) => a.priority - b.priority);
  }

  /**
   * 默认 shell：baseEnv.SHELL 的 basename 命中且可用者优先；否则 priority 最小且可用者。
   * 一个都不可用返回 null（调用方给 UI 明确错误，不静默回退到硬编码 shell）。
   */
  async defaultProfile(): Promise<ShellProfile | null> {
    // 内置档不参与默认选择：它没有对应的可执行文件，
    // ExecEngine/TerminalManager 拿到它去 spawn 只会得到 ENOENT。
    // 交互式终端由 ShellTerminalManager 直接按名字用，不经过这里。
    const avail = (await this.available()).filter((profile) => profile.builtin !== true);
    if (avail.length === 0) return null;
    const shellEnv = this.baseEnv.SHELL ?? this.baseEnv.ComSpec ?? this.baseEnv.COMSPEC;
    if (shellEnv) {
      const base = shellEnv.replace(/\\/g, "/").split("/").pop()?.replace(/\.exe$/i, "").toLowerCase();
      const matched = avail.find((p) => p.command.replace(/\\/g, "/").split("/").pop()?.replace(/\.exe$/i, "").toLowerCase() === base);
      if (matched) return matched;
    }
    return avail[0];
  }

  clearCache(): void {
    this.cache.clear();
  }
}

export function createShellProfileRegistry(opts: ShellProfileRegistryOptions = {}): ShellProfileRegistry {
  return new ShellProfileRegistry(opts);
}
