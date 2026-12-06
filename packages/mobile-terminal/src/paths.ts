/**
 * cwd 边界与解析：所有执行/终端的 cwd 必须位于 rootDir 内（防符号链接逃逸）。
 */
import fs from "node:fs";
import path from "node:path";

export type CwdErrorCode = "cwd_missing" | "cwd_not_directory" | "cwd_escape";

export class CwdError extends Error {
  constructor(public readonly code: CwdErrorCode, message: string) {
    super(message);
    this.name = "CwdError";
  }
}

/** target 是否在 root 内（root 本身算内）。两者都应是绝对路径。 */
export function isPathWithin(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === "" || (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel));
}

/**
 * 解析请求的 cwd：存在、是目录、realpath 后仍在 rootDir 内；否则抛 CwdError。
 * 未传 requested 时用 fallback（通常为 rootDir 或会话持久 cwd）。
 */
export function resolveCwdWithin(
  rootDir: string,
  requested?: string,
  fallback?: string,
): string {
  const rootReal = fs.realpathSync(path.resolve(rootDir));
  const target = requested ?? fallback ?? rootReal;
  const absolute = path.isAbsolute(target) ? target : path.resolve(rootReal, target);
  let real: string;
  try {
    real = fs.realpathSync(absolute);
  } catch {
    throw new CwdError("cwd_missing", `cwd 不存在：${absolute}`);
  }
  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch {
    throw new CwdError("cwd_missing", `cwd 不可访问：${absolute}`);
  }
  if (!stat.isDirectory()) throw new CwdError("cwd_not_directory", `cwd 不是目录：${absolute}`);
  if (!isPathWithin(rootReal, real)) throw new CwdError("cwd_escape", `cwd 越界（必须在 ${rootReal} 内）：${real}`);
  return real;
}

/** 解析根目录本身（不存在则抛错）。 */
export function resolveRootDir(rootDir: string): string {
  const real = fs.realpathSync(path.resolve(rootDir));
  if (!fs.statSync(real).isDirectory()) throw new Error(`rootDir 不是目录：${rootDir}`);
  return real;
}
