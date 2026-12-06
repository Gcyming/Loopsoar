/**
 * 执行环境变量治理：白名单 + 敏感名过滤。
 * 零平台分支：POSIX / Windows 两套白名单同时生效（不同宿主自然只命中各自条目）。
 */
import { DEFAULT_PATH_PLACEHOLDER } from "./env_const.js";

export const SENSITIVE_ENV_NAME_RE =
  /(?:API_?KEY|ACCESS_?KEY|AUTH_?TOKEN|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_?KEY)/i;

const ALLOWED_ENV_NAMES = new Set(
  [
    // POSIX
    "PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "TZ", "USER", "LOGNAME", "SHELL",
    // Windows
    "SystemRoot", "windir", "COMSPEC", "PATHEXT", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "TEMP", "TMP", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
  ].map((k) => k.toLowerCase()),
);

export const DEFAULT_EXEC_PATH = DEFAULT_PATH_PLACEHOLDER;

export interface BuildExecEnvOptions {
  base?: Record<string, string | undefined>;
  /** profile / runtime 的初始化变量（如 PS1=""、PYTHONUNBUFFERED=1）。 */
  initEnv?: Record<string, string>;
  /** 调用方显式传入的额外变量（同样过敏感名过滤）。 */
  extra?: Record<string, string | undefined>;
}

/**
 * 构造子进程 env：
 *   1. 只保留白名单键（大小写不敏感），其余一律丢弃；
 *   2. 敏感名 / LOOPSOAR_ 前缀丢弃（含调用方 extra）；
 *   3. 合并 initEnv、extra（后写覆盖）；
 *   4. PATH 缺失时补默认值。
 */
export function buildExecEnv(opts: BuildExecEnvOptions = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const base = opts.base ?? {};
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined) continue;
    if (!ALLOWED_ENV_NAMES.has(key.toLowerCase())) continue;
    if (isSensitiveEnvName(key)) continue;
    out[key] = value;
  }
  for (const [key, value] of Object.entries(opts.initEnv ?? {})) {
    if (!key || isSensitiveEnvName(key)) continue;
    if (value === undefined) continue;
    out[key] = value;
  }
  for (const [key, value] of Object.entries(opts.extra ?? {})) {
    if (!key || value === undefined) continue;
    if (isSensitiveEnvName(key)) continue;
    out[key] = value;
  }
  if (!out.PATH && !out.Path) out.PATH = DEFAULT_EXEC_PATH;
  return out;
}

/** 敏感变量名判定：命中即不传给子进程。 */
export function isSensitiveEnvName(name: string): boolean {
  if (!name) return true;
  if (name.toUpperCase().startsWith("LOOPSOAR_")) return true;
  return SENSITIVE_ENV_NAME_RE.test(name);
}
