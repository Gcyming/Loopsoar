/**
 * 更新错误分类（纯函数，不 import electron）。
 *
 * electron-updater 的原始报错包含 HttpError、GitHub XML、net::ERR、文件系统码等技术细节，
 * 直接展示到设置页既不可读也不可操作。这里统一转成用户能采取行动的文案，详细原文只写日志。
 */
export type UpdateErrorCode =
  | "cancelled"
  | "network"
  | "not-found"
  | "rate-limit"
  | "checksum"
  | "disk-space"
  | "permission"
  | "invalid-source"
  | "blocked"
  | "installer-launch"
  | "unknown";

export interface UpdateErrorInfo {
  code: UpdateErrorCode;
  message: string;
  retryable: boolean;
}

function clip(text: string, max = 180): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > max ? oneLine.slice(0, max) + "…" : oneLine;
}

function readErrorText(error: unknown, seen: WeakSet<object>, depth: number): string {
  if (typeof error === "string") return error;
  if (error === null || error === undefined) return "";
  if (typeof error !== "object") {
    try {
      return String(error);
    } catch {
      return "[unprintable]";
    }
  }
  if (seen.has(error)) return "[circular]";
  if (depth >= 6) return "[nested error]";
  seen.add(error);
  const record = error as Record<string, unknown>;
  const parts: string[] = [];
  const read = (key: string): unknown => {
    try {
      return record[key];
    } catch {
      return undefined;
    }
  };
  for (const key of ["name", "message", "code", "statusCode", "status", "description"]) {
    const value = read(key);
    if (typeof value === "string" || typeof value === "number") parts.push(String(value));
  }
  const cause = read("cause");
  if (cause !== undefined) parts.push(readErrorText(cause, seen, depth + 1));
  if (parts.length === 0) {
    try {
      parts.push(String(error));
    } catch {
      parts.push("[unprintable]");
    }
  }
  return parts.filter(Boolean).join(" | ");
}

/** 提取错误链里可用于分类的字段；只供分类与日志，不直接展示。 */
export function updateErrorRawText(error: unknown): string {
  return readErrorText(error, new WeakSet<object>(), 0);
}

export function classifyUpdateError(error: unknown): UpdateErrorInfo {
  const raw = updateErrorRawText(error);
  const text = raw.toLowerCase();
  if (text.includes("cancellationerror") || text.includes("cancelled") || text.includes("canceled")) {
    return { code: "cancelled", message: "更新已取消", retryable: true };
  }
  if (
    text.includes("sha512") ||
    text.includes("checksum") ||
    text.includes("integrity") ||
    text.includes("校验")
  ) {
    return { code: "checksum", message: "更新包完整性校验失败，请重新下载", retryable: true };
  }
  if (
    text.includes("enospc") ||
    text.includes("no space left") ||
    text.includes("disk full") ||
    text.includes("磁盘空间")
  ) {
    return { code: "disk-space", message: "磁盘空间不足，无法下载或保存更新", retryable: true };
  }
  if (
    text.includes("eacces") ||
    text.includes("eperm") ||
    text.includes("ebusy") ||
    text.includes("access denied") ||
    text.includes("permission denied")
  ) {
    return { code: "permission", message: "无法写入更新缓存，请检查权限或关闭占用程序", retryable: true };
  }
  if (
    text.includes("429") ||
    text.includes("rate limit") ||
    text.includes("too many requests") ||
    text.includes("403") ||
    text.includes("forbidden")
  ) {
    return { code: "rate-limit", message: "更新服务暂时限流，请稍后重试", retryable: true };
  }
  if (
    text.includes("404") ||
    text.includes("channel_file_not_found") ||
    text.includes("latest_version_not_found") ||
    text.includes("no published versions") ||
    text.includes("not found")
  ) {
    return { code: "not-found", message: "更新源暂无可用版本，请稍后重试", retryable: true };
  }
  if (
    text.includes("enotfound") ||
    text.includes("econnrefused") ||
    text.includes("econnreset") ||
    text.includes("etimedout") ||
    text.includes("err_internet_disconnected") ||
    text.includes("net::err") ||
    text.includes("socket hang up") ||
    text.includes("timed out") ||
    text.includes("network") ||
    text.includes("fetch failed")
  ) {
    return { code: "network", message: "无法连接更新服务器，请检查网络或代理设置", retryable: true };
  }
  if (
    text.includes("app-update.yml") &&
    (text.includes("enoent") || text.includes("no such file"))
  ) {
    return { code: "invalid-source", message: "更新配置缺失，请重新安装应用或检查更新源配置", retryable: false };
  }
  if (
    text.includes("invalid_version") ||
    text.includes("invalid_release_feed") ||
    text.includes("err_updater_invalid_update_info") ||
    text.includes("yaml") ||
    text.includes("unexpected token")
  ) {
    return { code: "invalid-source", message: "更新元数据格式异常，请稍后重试", retryable: true };
  }
  if (/\b5\d{2}\b/.test(text) || text.includes("internal server error") || text.includes("bad gateway")) {
    return { code: "network", message: "更新服务器暂时不可用，请稍后重试", retryable: true };
  }
  return {
    code: "unknown",
    message: raw ? `更新失败：${clip(raw)}` : "更新失败，请稍后重试",
    retryable: true,
  };
}
