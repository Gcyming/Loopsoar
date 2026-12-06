/**
 * 展示用格式化：相对时间、字节数、日期（纯函数，便于单测与复用）。
 */

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / N 天前，超过 30 天回落到日期。 */
export function relativeTime(timestamp: number | undefined | null, now: number = Date.now()): string {
  if (timestamp === undefined || timestamp === null || !Number.isFinite(timestamp) || timestamp <= 0) {
    return "";
  }
  const diff = now - timestamp;
  if (diff <= 0) return "刚刚";
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return "刚刚";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + " 分钟前";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + " 小时前";
  const days = Math.floor(hours / 24);
  if (days < 30) return days + " 天前";
  return formatDate(timestamp);
}

/** 日期：同年只给 月-日，跨年补年份。 */
export function formatDate(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const year = date.getFullYear();
  const current = new Date().getFullYear();
  return year === current ? month + "-" + day : year + "-" + month + "-" + day;
}

/** 字节数：B / KB / MB / GB（文件列表与预览共用）。 */
export function formatBytes(bytes: number | undefined | null): string {
  if (bytes === undefined || bytes === null || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return bytes + " B";
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return (value >= 10 ? value.toFixed(0) : value.toFixed(1)) + " " + units[unit];
}

/** 会话条目副标题：轮次 + 相对时间，缺省项自动省略。 */
export function sessionMeta(turn: number, updatedAt?: number, now: number = Date.now()): string {
  const parts: string[] = [];
  parts.push(turn > 0 ? turn + " 轮" : "未开始");
  const time = relativeTime(updatedAt, now);
  if (time) parts.push(time);
  return parts.join(" · ");
}
