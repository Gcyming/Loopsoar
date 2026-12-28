/**
 * 真 bash 探测层：lsh 的「委派目标」。
 *
 * 为什么要有这一层（这是本次改造的核心决定）：
 *   lsh 是纯 TypeScript 写出来的 bash 子集（约 5900 行），它永远追不上 bash 的
 *   引号 / 转义 / here-doc / 进程替换 / 数组 / 作业控制语义 —— 用户的实际体感是
 *   「转义问题严重到基本不可用」。而本机（以及绝大多数开发机）其实**已经装着真 bash**
 *   （Git for Windows 自带），所以正确的关系是：
 *
 *       真 bash 优先（解析与执行都交给它，命令字符串一个字都不改写）
 *       lsh 自研解释器兜底（没装 Git Bash 的机器仍然可用，零外部依赖）
 *
 * 这一层只做三件事：
 *   ① 找到可用的 bash（纯 fs，不起子进程 —— 起进程问版本会让每条命令多 300ms+）；
 *   ② 把「应用自己生成的 Windows 路径」转成 bash 认的 POSIX 路径（用户输入的命令不碰）；
 *   ③ 提供强制兜底开关（`LOOPSOAR_FORCE_LSH` / `LOOPSOAR_BASH=none`），让测试在任何
 *      机器上结果一致。
 *
 * 显式排除 `C:\Windows\System32\bash.exe`：那是 WSL 的转发器，语义与路径映射都与
 * Git Bash 不同（`cd /mnt/c/...`、`\\wsl$\...` 路径），误用会让 Agent 拿到与工作区
 * 完全对不上的路径，比「命令跑不了」更难排查。
 */
import fs from "node:fs";
import path from "node:path";
import { ensureBashShim } from "./bashShim.js";

/** 探测到的真 bash。 */
export interface RealBashProbe {
  /** 绝对路径。 */
  path: string;
  /** 命中来源（日志/诊断用，决定不了行为）。 */
  source: "env" | "git-bin" | "git-usr-bin" | "localappdata" | "path" | "posix";
}

export interface RealBashProbeOptions {
  /** 默认 process.platform；测试注入。 */
  platform?: NodeJS.Platform;
  /** 默认 process.env；测试注入。 */
  env?: Record<string, string | undefined>;
  /** 文件存在性判定；默认 fs.existsSync + statSync().isFile()。测试注入桩。 */
  isFile?: (candidate: string) => boolean;
}

/**
 * `LOOPSOAR_BASH` 里表示「别用真 bash」的取值。
 *
 * 用环境变量而不是编译期开关：同一份安装包，出问题时用户/测试都能一键回到自研解释器，
 * 不需要重新构建。
 */
const BASH_DISABLE_TOKENS = new Set(["none", "off", "false", "0", "no", "disabled"]);

/** 强制走自研解释器的开关值（`LOOPSOAR_FORCE_LSH`）。 */
const TRUTHY_TOKENS = new Set(["1", "true", "yes", "on", "force"]);

/** 缓存：undefined = 还没探测过；null = 探测过了但没有真 bash。 */
let cached: RealBashProbe | null | undefined;

/**
 * 是否被环境变量强制关掉真 bash。
 *
 * 每次调用都重新读 process.env（不缓存）：测试可以在同一个进程里先关后开，
 * 不需要为了切换去 reset 探测缓存。
 */
export function realBashDisabledByEnv(env: Record<string, string | undefined> = process.env): boolean {
  const forceLsh = (env.LOOPSOAR_FORCE_LSH ?? "").trim().toLowerCase();
  if (forceLsh && TRUTHY_TOKENS.has(forceLsh)) return true;
  const bashSetting = (env.LOOPSOAR_BASH ?? "").trim().toLowerCase();
  if (bashSetting && BASH_DISABLE_TOKENS.has(bashSetting)) return true;
  return false;
}

/** 默认的文件判定：存在且是普通文件（不 exec、不问版本，保证探测是微秒级）。 */
function defaultIsFile(candidate: string): boolean {
  try {
    if (!fs.existsSync(candidate)) return false;
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

/** Windows 系统目录（WSL 转发器所在位置，必须排除）。 */
function windowsRootOf(env: Record<string, string | undefined>): string {
  return env.SystemRoot || env.windir || env.SYSTEMROOT || "C:\\Windows";
}

/**
 * 这个 bash 是不是 WSL 的转发器 / WindowsApps 的商店别名。
 *
 * 判据是路径而不是「跑一次看输出」：探测必须是纯 fs（见文件头）。
 * System32\bash.exe 一定是 WSL；WindowsApps\bash.exe 是商店别名，指向的也是 WSL。
 */
export function isWslBashForwarder(candidate: string, env: Record<string, string | undefined> = process.env): boolean {
  const normalized = path.win32.normalize(candidate).toLowerCase();
  const systemRoot = path.win32.normalize(windowsRootOf(env)).toLowerCase().replace(/[\\/]+$/, "");
  if (normalized === `${systemRoot}\\system32\\bash.exe`) return true;
  // Sysnative 是 32 位进程看 64 位 System32 的别名，指向同一件事
  if (normalized === `${systemRoot}\\sysnative\\bash.exe`) return true;
  if (/[\\/]windowsapps[\\/]bash\.exe$/.test(normalized)) return true;
  return false;
}

/**
 * Windows 路径 → bash（MSYS/Cygwin）路径。**纯函数**。
 *
 * 规则（与 `cygpath -u` 对齐的子集）：
 *   · `C:\a\b`  → `/c/a/b`（盘符小写、反斜杠变正斜杠、尾部斜杠去掉）
 *   · `c:/a/b`  → `/c/a/b`（已经是正斜杠的同样处理，大小写盘符无关）
 *   · `C:`      → `/c`
 *   · `a\b`     → `a/b`（相对路径不挂盘符）
 *   · `\\srv\share\x` → 原样返回（**UNC 不支持自动转换**：MSYS 要把 UNC 写成
 *     `//srv/share/x` 才能访问，而 `\\` 开头在 bash 里是转义字符；这里保持原样，
 *     让调用方一眼看出「没转」，而不是拿到一个看起来正常、实际打不开的路径）
 *   · 已经是 POSIX 绝对路径（`/c/a`、`/usr/bin`）→ 原样（只把反斜杠换掉）
 *   · 含空格的路径**不加引号**：本函数的返回值只会进 argv / env，不经过 shell 解析；
 *     加引号反而会让 `cd` 收到带引号的目录名。
 */
export function toBashPath(winPath: string): string {
  if (typeof winPath !== "string" || winPath.length === 0) return "";
  // UNC：原样返回（见上面的说明，不做半吊子转换）
  if (winPath.startsWith("\\\\") || winPath.startsWith("//")) return winPath;
  const drive = /^([A-Za-z]):(?:[\\/](.*))?$/.exec(winPath);
  if (drive) {
    const letter = (drive[1] ?? "").toLowerCase();
    const rest = (drive[2] ?? "").replace(/\\/g, "/").replace(/\/+$/, "").replace(/^\/+/, "");
    return rest ? `/${letter}/${rest}` : `/${letter}`;
  }
  if (winPath.startsWith("/")) {
    // POSIX 绝对路径：只统一分隔符（`/c/a\b` 这种混写也能救回来）
    return winPath.replace(/\\/g, "/").replace(/\/{2,}/g, "/") || "/";
  }
  // 相对路径（含 `.` / `..`）：反斜杠换正斜杠即可，解析交给 bash 按 cwd 处理
  return winPath.replace(/\\/g, "/");
}

/** 从 bash.exe 的位置推出 Git 根目录（`Git\bin\bash.exe` 与 `Git\usr\bin\bash.exe` 都支持）。 */
function gitRootOf(bashPath: string): string {
  const dir = path.dirname(bashPath);
  if (path.basename(dir).toLowerCase() === "bin" && path.basename(path.dirname(dir)).toLowerCase() === "usr") {
    return path.dirname(path.dirname(dir));
  }
  return path.dirname(dir);
}

/** PATH 里的 bash 候选（按 PATH 顺序），排除 WSL 转发器与商店别名。 */
function findBashOnPath(
  env: Record<string, string | undefined>,
  isFile: (p: string) => boolean,
  platform: NodeJS.Platform,
): string[] {
  const raw = env.PATH ?? env.Path ?? "";
  const pathImpl = platform === "win32" ? path.win32 : path.posix;
  const dirs = raw.split(platform === "win32" ? ";" : ":").filter((dir) => dir.trim().length > 0);
  const found: string[] = [];
  const executable = platform === "win32" ? "bash.exe" : "bash";
  for (const dir of dirs) {
    const candidate = pathImpl.join(dir.trim(), executable);
    if (!isFile(candidate)) continue;
    if (isWslBashForwarder(candidate, env)) continue;
    found.push(preferDirectGitBash(candidate, isFile, platform));
  }
  return found;
}

/**
 * 探测真 bash（**不缓存**，纯函数式；测试可以随意注入环境）。
 *
 * 顺序（命中即返回）：
 *   ① `LOOPSOAR_BASH` 显式指定（存在则用；写了不存在的路径会继续往下找，不静默失败）
 *   ② `C:\Program Files\Git\usr\bin\bash.exe`（直接可执行文件）
 *   ③ `C:\Program Files\Git\bin\bash.exe`（启动器兜底）
 *   ④ `%LOCALAPPDATA%\Programs\Git\usr\bin\bash.exe` → `Git\bin\bash.exe`
 *   ⑤ PATH 里的 bash（排除 System32 的 WSL 转发器与 WindowsApps 别名）
 *   ⑥ 非 Windows：`/bin/bash`、`/usr/bin/bash`、`/usr/local/bin/bash`、`/opt/homebrew/bin/bash`
 *
 * Windows 优先直接文件而不是 `Git\bin\bash.exe`：后者只是启动器，会再拉一个
 * `usr\bin\bash.exe` 子进程。超时/中止用 taskkill /T 清理时，多一层启动器会放大
 * 竞态窗口，内层 shell 可能在父进程先退出后被重挂而成为孤儿。
 */
export function probeRealBash(options: RealBashProbeOptions = {}): RealBashProbe | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const isFile = options.isFile ?? defaultIsFile;

  const explicit = (env.LOOPSOAR_BASH ?? "").trim();
  if (explicit && !BASH_DISABLE_TOKENS.has(explicit.toLowerCase()) && isFile(explicit)) {
    return { path: explicit, source: "env" };
  }

  if (platform !== "win32") {
    for (const candidate of ["/bin/bash", "/usr/bin/bash", "/usr/local/bin/bash", "/opt/homebrew/bin/bash"]) {
      if (isFile(candidate)) return { path: candidate, source: "posix" };
    }
    const [onPath] = findBashOnPath(env, isFile, platform);
    return onPath ? { path: onPath, source: "path" } : null;
  }

  const programFiles = [env.ProgramFiles, env["ProgramFiles(x86)"], "C:\\Program Files", "C:\\Program Files (x86)"];
  const gitRoots = programFiles
    .filter((base): base is string => typeof base === "string" && base.trim().length > 0)
    .map((base) => path.join(base, "Git"));
  for (const root of gitRoots) {
    const candidate = path.join(root, "usr", "bin", "bash.exe");
    if (isFile(candidate)) return { path: candidate, source: "git-usr-bin" };
  }
  for (const root of gitRoots) {
    const candidate = path.join(root, "bin", "bash.exe");
    if (isFile(candidate)) return { path: candidate, source: "git-bin" };
  }

  const localAppData = env.LOCALAPPDATA;
  if (localAppData) {
    const root = path.join(localAppData, "Programs", "Git");
    const direct = path.join(root, "usr", "bin", "bash.exe");
    if (isFile(direct)) return { path: direct, source: "localappdata" };
    const launcher = path.join(root, "bin", "bash.exe");
    if (isFile(launcher)) return { path: launcher, source: "localappdata" };
  }

  const [onPath] = findBashOnPath(env, isFile, platform);
  if (onPath) return { path: onPath, source: "path" };

  return null;
}

/** PATH 命中 `...\Git\bin\bash.exe` 时优先换成同目录树的直接 bash。 */
function preferDirectGitBash(candidate: string, isFile: (path: string) => boolean, platform: NodeJS.Platform): string {
  if (platform !== "win32") return candidate;
  const dir = path.win32.dirname(candidate);
  if (path.win32.basename(dir).toLowerCase() !== "bin") return candidate;
  const direct = path.win32.join(path.win32.dirname(dir), "usr", "bin", "bash.exe");
  return isFile(direct) ? direct : candidate;
}

/**
 * 带缓存的探测入口（进程内只探测一次）。
 *
 * @param options 只有**第一次**调用会用到注入项；后续调用直接返回缓存。
 *   测试用例用它验证「第二次不再探测」，生产代码永远不传参数。
 */
export function resolveRealBash(options?: RealBashProbeOptions): RealBashProbe | null {
  // 强制兜底开关优先于缓存：否则测试先跑一次真探测、再想切兜底就切不动
  if (realBashDisabledByEnv()) return null;
  if (options) {
    if (cached === undefined) cached = probeRealBash(options);
    return cached;
  }
  if (cached === undefined) cached = probeRealBash();
  return cached;
}

/** 清空探测缓存（测试用；也让「装完 Git 不重启应用」在下次调用时生效）。 */
export function resetRealBashProbe(): void {
  cached = undefined;
}

/**
 * 交互提示符（PS1）。
 *
 * 与 `lsh/session.ts:formatPrompt` 保持同一套视觉契约（同一个颜色、同一个 `name cwd $ ` 形状）：
 * 用户在「真 bash」与「自研兜底」之间切换时，看到的提示符不该变。
 * `\[ \]` 是 bash 的「这段不可见」标记，缺了它长命令换行会算错光标位置。
 */
export const LSH_PS1 = "\\[\\e[38;5;180m\\]lsh\\[\\e[0m\\] \\[\\e[38;5;110m\\]\\w\\[\\e[0m\\] $ ";

/** 真 bash 环境构造的注入项（测试可注入平台/宿主环境/目录存在性，生产不传）。 */
export interface BashEnvOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  /** 目录存在性判定；默认 fs.statSync().isDirectory()。测试注入桩。 */
  isDir?: (candidate: string) => boolean;
}

/**
 * PATH 单条目的去重键。
 *
 * Windows 上路径大小写不敏感、正反斜杠等价、尾部反斜杠可省略：`C:\Windows\system32`
 * 与 `C:/Windows/System32/` 必须视为同一条目。只拿归一化 key 判重，输出仍保留首次出现的原样字符串。
 */
export function pathEntryKey(entry: string, platform: NodeJS.Platform = process.platform): string {
  let value = entry.trim();
  if (platform !== "win32") {
    // POSIX：去掉尾部分隔符，根目录 "/" 保留
    const stripped = value.replace(/\/+$/, "");
    return stripped || (value.startsWith("/") ? "/" : "");
  }
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).trim();
  // path.win32.normalize("c:") 会补成 "c:."，先单独处理「只有盘符」的形式（与 C:\ 等价）
  if (/^[A-Za-z]:$/.test(value)) return value.toLowerCase();
  const normalized = path.win32.normalize(value.replace(/\//g, "\\"));
  // 盘符根 C:\ 与 C: 等价；其余去掉尾部分隔符
  const stripped = normalized.replace(/\\+$/, "");
  return (stripped || normalized).toLowerCase();
}

/**
 * 合并 PATH 条目：按「前缀目录 → 宿主 PATH」顺序保序去重（首次出现者胜出）。
 * 空条目丢弃；不修改条目原样（只 trim 两端空白），只在比较时使用归一化 key。
 */
export function mergePathEntries(
  prefix: readonly string[],
  hostPath: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const delimiter = platform === "win32" ? ";" : ":";
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const raw of [...prefix, ...hostPath.split(delimiter)]) {
    const entry = raw.trim();
    if (!entry) continue;
    const key = pathEntryKey(entry, platform);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
  }
  return merged;
}

/**
 * 真 bash 子进程的追加环境（覆盖/追加在 `buildTerminalEnv()` 之上）。
 *
 * 为什么显式补 PATH：我们**不用** `bash -l`（实测 `-lc` 首次 1080ms、`--noprofile --norc -c`
 * 只要 60~130ms，且 `-l` 会加载用户 profile，可能打印无关输出、也可能被用户的
 * `.bash_profile` 拖到几秒）。不用 `-l` 就必须自己保证 `/usr/bin` 在 PATH 里，
 * 否则 `ls`/`sed` 这些 coreutils 就找不到了。
 *
 * 关于去重：宿主 PATH 自身就常含重复段（系统/用户 PATH 被上层合并多次，本机实测 93 条里
 * 只有 42 条唯一）；以前 `[...prefix, hostPath]` 把整条 host PATH 当单个元素拼，重复原样带进
 * 每条命令。现在按规范化 key 保序去重。编码/尺寸默认值只在宿主未显式设置时补齐。
 */
export function bashEnvExtras(bashPath: string, options: BashEnvOptions = {}): Record<string, string> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const isDir = options.isDir ?? safeIsDir;
  const gitRoot = platform === "win32" ? gitRootOf(bashPath) : "";
  /**
   * 只有 Windows（Git for Windows）才需要补这两段：MSYS 自带 coreutils 在 `<Git>\usr\bin`，
   * mingw64 下的原生程序在 `<Git>\mingw64\bin`。POSIX 上 bash 自带 /usr/bin，不需要动 PATH
   * （也避免把 `/usr/bin` 重复塞进去）。
   */
  const prefix =
    platform === "win32"
      ? [path.join(gitRoot, "usr", "bin"), path.join(gitRoot, "mingw64", "bin")].filter(isDir)
      : [];
  const hostPath = env.PATH ?? env.Path ?? env.path ?? "";
  const delimiter = platform === "win32" ? ";" : ":";
  const merged = mergePathEntries(prefix, hostPath, platform).join(delimiter);
  const extras: Record<string, string> = {
    PATH: merged,
    TERM: "xterm-256color",
    // 下游据此判断「这条命令是谁解析的」（终端面板 / 诊断 / Agent 报告都会读）
    LOOPSOAR_SHELL: "bash",
    PS1: LSH_PS1,
  };
  if (platform === "win32") {
    if (!(env.MSYSTEM ?? "").trim()) {
      if (isDir(path.join(gitRoot, "mingw64"))) extras.MSYSTEM = "MINGW64";
      else if (isDir(path.join(gitRoot, "mingw32"))) extras.MSYSTEM = "MINGW32";
    }
    // shim 通过 BASH_ENV 注入（仅补 bash 选项、PATH 去重、stty/python3/uname 兜底）。
    // 路径转换交给 MSYS 运行时自己完成：之前在这里设 MSYS_NO_PATHCONV / MSYS2_ARG_CONV_EXCL
    // 会屏蔽 argv/env 的自动转换，再靠手写规则去猜，导致 /tmp 两套视图、PYTHONPATH 失效、
    // node -e 代码被改写等问题。
    const shim = ensureBashShim(bashPath);
    if (shim) {
      extras.BASH_ENV = shim;
      extras.PAGER = "cat";
      extras.GIT_PAGER = "cat";
      extras.MANPAGER = "cat";
      extras.GIT_TERMINAL_PROMPT = "0";
      // 非交互环境里需要编辑器的 git 操作（rebase -i / merge 等）直接采用默认，不挂起等编辑
      extras.GIT_EDITOR = "true";
      extras.GIT_SEQUENCE_EDITOR = "true";
      extras.GIT_MERGE_AUTOEDIT = "no";
      extras.LESS = "-FRX";
    }
    /**
     * 语言环境默认值：LANG / LC_ALL 都为空时 Git Bash 的 locale 行为随安装/启动方式变化。
     * 只在宿主两个变量都为空时补 LANG=C.UTF-8（Git Bash 的 locale -a 里有 C.utf8，可用且无告警）；
     * 不设 LC_ALL（它会压过用户显式设置的 LANG/LC_COLLATE，改变 sort 排序），也不覆盖用户显式设置。
     */
    if (!(env.LANG ?? "").trim() && !(env.LC_ALL ?? "").trim()) extras.LANG = "C.UTF-8";
    // 无 PTY 的 lsh 子进程：给依赖终端尺寸的程序（以及 stty 兜底）一个合理默认
    if (!(env.COLUMNS ?? "").trim()) extras.COLUMNS = "120";
    if (!(env.LINES ?? "").trim()) extras.LINES = "30";
    // Windows 上 Python 默认编码是 GBK（中文输出乱码 / 读写 UTF-8 报错），强制 UTF-8 模式
    if (env.PYTHONUTF8 === undefined) extras.PYTHONUTF8 = "1";
    if (env.PYTHONIOENCODING === undefined) extras.PYTHONIOENCODING = "utf-8";
  }
  return extras;
}

function safeIsDir(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isDirectory();
  } catch {
    return false;
  }
}

/** 给「显式指定 cwd」的调用方：应用生成的 Windows 路径要转成 bash 路径再进环境变量。 */
export function bashCwdExtras(cwd: string): Record<string, string> {
  return { LOOPSOAR_LSH_CWD: toBashPath(cwd) };
}

/**
 * 这个可执行文件是不是 bash。
 *
 * 用途：决定要不要把「应用生成的 Windows 路径」（cwd）转换成 bash 路径再放进环境变量。
 * 不能按 profile 判断 —— gitbash 档和 lsh 档当前可能指向同一个 bash.exe，
 * 而 cmd/powershell 收到 `/c/...` 反而是错的。
 */
export function isBashCommand(command: string): boolean {
  const base = path.basename(command).toLowerCase();
  return base === "bash" || base === "bash.exe";
}
