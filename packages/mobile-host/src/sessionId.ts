/**
 * 会话 ID 净化（单一入口，与 shell/src/main/sessionId.ts 同源）。
 *
 * 为什么需要：sessionId 来自 HTTP/WS 入参，而运行日志会把它直接拼进
 * path.join(dataDir/runs, id + ".jsonl")。".."、"/"、反斜杠一旦进入拼接，
 * 就能把「写运行日志」变成「任意路径写文件」。契约层（SESSION_ID_RE）收紧入参，
 * 这里是落盘前的最后一道：只校验、不修正（fail-closed），绝不把非法输入「净化后」使用。
 */
import { SESSION_ID_RE } from "loopsoar-contracts/schemas";

/** 与契约 SessionIdSchema 的 max(120) 保持一致。 */
const SESSION_ID_MAX_LENGTH = 120;

/**
 * 校验并返回可安全用于文件名的会话 ID；非法返回 null。
 * 规则（与 contracts 的 SessionIdSchema 同源，另显式拒绝 "." 与 ".."）：
 *   - 非空字符串，长度 ≤ 120；
 *   - 首字符必须是字母或数字（因此 "." / ".." / "_x" 天然非法，仍显式判定便于阅读）；
 *   - 其余仅允许 [A-Za-z0-9._-]（不含路径分隔符、空白、中文等）；
 *   - 不得为 "." 或 ".."（防止 path.join 向上逃逸）。
 * 不做 trim / 字符替换：静默修正可能让两个不同输入落进同一个文件名，且掩盖攻击尝试。
 */
export function sanitizeSessionId(id: string | null | undefined): string | null {
  if (typeof id !== "string") return null;
  if (id.length === 0 || id.length > SESSION_ID_MAX_LENGTH) return null;
  if (id === "." || id === "..") return null;
  if (!SESSION_ID_RE.test(id)) return null;
  return id;
}
