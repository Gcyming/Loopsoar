/**
 * 终端历史持久化（<dataDir>/shell-history.json）。
 *
 * 为什么单独一个文件：内置 shell 的 history 内建要能跨应用重启保留，
 * 但它不该进会话 journal（那不是「内核事实」，是用户的操作习惯）。
 */
import fs from "node:fs";
import path from "node:path";

const MAX_LINES = 500;

export function readHistoryFile(dataDir: string, name: string): string[] {
  try {
    const raw = fs.readFileSync(path.join(dataDir, name), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((line): line is string => typeof line === "string").slice(-MAX_LINES);
  } catch {
    return [];
  }
}

export function writeHistoryFile(dataDir: string, name: string, lines: string[]): void {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const file = path.join(dataDir, name);
    const tmp = file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(lines.slice(-MAX_LINES)), "utf8");
    fs.renameSync(tmp, file);
  } catch {
    // 历史写失败不影响 shell 使用
  }
}
