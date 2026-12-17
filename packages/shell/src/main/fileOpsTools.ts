/**
 * 文件读写的高效契约（借鉴 dsh-ops 的 file-contracts / file-batching 做法）。
 *
 * 两个具体收益，都不是"代码整洁"而是真实的 token 成本：
 *
 *   1. **批量读**：Agent 经常要同时看 5 个文件。旧做法是 5 次 file_read = 5 个来回，
 *      每次都要把「用户消息 + 历史 + 工具定义」重算进提示词。一次读 5 个区间只付一次
 *      往返成本 —— dsh-ops 把它称为「一 shot worker，一份总预算」。
 *
 *   2. **版本校验写**：`file_edit` 必须带 `expectedRevision`（观察到的文件 SHA-256）。
 *      版本对不上就拒绝、不产生任何副作用。这消灭的是最常见的浪费：
 *      读 → 改 → 发现内容已经变了 → 重读 → 重改，一轮对话多花几千 token。
 *
 * 一致性：revision 一律是「完整字节的 SHA-256」，包含 BOM 与换行符。
 * 只读工具不改文件；`file_edit` 失败时文件一个字节都不动（先算后写）。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolRegistry, ToolResult } from "loopsoar-core/tools/registry";

/** 单个区间的行数上限（一次批量读最多 32 个区间，与 dsh-ops 同量级）。 */
const MAX_RANGES = 32;
/** 每个区间返回的行数上限。 */
const MAX_LINES_PER_RANGE = 10_000;
/** 单文件字节上限：再大的文件应该用 offset/limit 分段，而不是整体塞进上下文。 */
const MAX_FILE_BYTES = 32 * 1024 * 1024;

/** 完整字节的 SHA-256（小写十六进制）。 */
export function revisionOf(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

interface RangeRequest {
  path: string;
  offset?: number;
  limit?: number;
}

function resolveInside(root: string, relative: string): { ok: true; target: string } | { ok: false; reason: string } {
  const target = path.resolve(root, relative);
  const rootResolved = path.resolve(root);
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    return { ok: false, reason: "路径越界：只能访问工作区内的文件" };
  }
  return { ok: true, target };
}

export function registerFileOpsTools(registry: ToolRegistry, workspaceRoot: (sessionId?: string) => string): void {
  registry.register({
    name: "file_read_many",
    description:
      "一次读取多个文件的多个区间（1-32 个）。每个文件返回自己的 revision（SHA-256）、字节数、总行数与是否读全，" +
      "用于把「看 5 个文件」压成一次调用。二进制文件请改用 document/pdf/office 工具。",
    permissions: { read: true },
    schema: z.object({
      files: z
        .array(
          z.object({
            path: z.string().min(1).max(1000),
            offset: z.number().int().min(1).max(1_000_000).optional(),
            limit: z.number().int().min(1).max(MAX_LINES_PER_RANGE).optional(),
          }),
        )
        .min(1)
        .max(MAX_RANGES),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as { files?: RangeRequest[] };
      const requests = Array.isArray(params.files) ? params.files : [];
      if (requests.length === 0) return { ok: false, content: "[错误] files 不能为空" };
      const root = workspaceRoot(ctx.sessionId) || process.cwd();
      const blocks: string[] = [];
      let anyOk = false;
      for (const request of requests) {
        const resolved = resolveInside(root, request.path);
        if (!resolved.ok) {
          blocks.push(`## ${request.path}\n[错误] ${resolved.reason}`);
          continue;
        }
        try {
          const stat = fs.statSync(resolved.target);
          if (stat.size > MAX_FILE_BYTES) {
            blocks.push(`## ${request.path}\n[错误] 文件太大（${stat.size} 字节），请用 offset/limit 分段读`);
            continue;
          }
          const buffer = fs.readFileSync(resolved.target);
          // 二进制检测：NUL 字节在文本里不该出现（与 lsh 的 cat 同一判定）
          if (buffer.includes(0)) {
            blocks.push(`## ${request.path}\n[错误] 这是二进制文件（${buffer.length} 字节），file_read_many 只读文本`);
            continue;
          }
          const revision = revisionOf(buffer);
          const lines = buffer.toString("utf8").split(/\r?\n/);
          if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
          const offset = request.offset ?? 1;
          const limit = request.limit ?? 200;
          const slice = lines.slice(offset - 1, offset - 1 + limit);
          const complete = offset === 1 && slice.length === lines.length;
          const next = offset - 1 + slice.length < lines.length ? offset + slice.length : null;
          const numbered = slice.map((text, index) => `${String(offset + index).padStart(5)}  ${text}`).join("\n");
          blocks.push(
            [
              `## ${request.path}`,
              `revision: ${revision}`,
              `bytes: ${buffer.length}｜lineCount: ${lines.length}｜range: ${offset}-${offset + slice.length - 1}` +
                `${complete ? "｜complete" : `｜nextOffset: ${next}`}`,
              numbered,
            ].join("\n"),
          );
          anyOk = true;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code ?? "读取失败";
          blocks.push(`## ${request.path}\n[错误] ${code === "ENOENT" ? "文件不存在" : code}`);
        }
      }
      return { ok: anyOk, content: blocks.join("\n\n") };
    },
  });

  registry.register({
    name: "file_edit",
    description:
      "按版本校验修改文件：必须提供读到的 expectedRevision（SHA-256）；版本不匹配则拒绝且不写入。" +
      "每次替换的 oldText 必须在文件中唯一出现。用于避免「读到旧内容→覆盖新改动」的静默丢失。",
    permissions: { write: true },
    schema: z.object({
      path: z.string().min(1).max(1000),
      expectedRevision: z.string().min(8).max(128),
      edits: z
        .array(z.object({ oldText: z.string().min(1), newText: z.string() }))
        .min(1)
        .max(100),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as {
        path?: string;
        expectedRevision?: string;
        edits?: { oldText: string; newText: string }[];
      };
      if (!params.path) return { ok: false, content: "[错误] 缺少 path" };
      if (!params.expectedRevision) return { ok: false, content: "[错误] 缺少 expectedRevision（先用 file_read_many 读到）" };
      const edits = params.edits ?? [];
      if (edits.length === 0) return { ok: false, content: "[错误] edits 不能为空" };

      const root = workspaceRoot(ctx.sessionId) || process.cwd();
      const resolved = resolveInside(root, params.path);
      if (!resolved.ok) return { ok: false, content: `[错误] ${resolved.reason}` };

      let original: Buffer;
      try {
        original = fs.readFileSync(resolved.target);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? "读取失败";
        return { ok: false, content: `[错误] ${code === "ENOENT" ? "文件不存在" : code}` };
      }
      const before = revisionOf(original);
      if (before !== params.expectedRevision) {
        return {
          ok: false,
          content:
            `[错误] REVISION_CONFLICT：文件在读过之后已变化，未做任何修改。\n` +
            `当前 revision: ${before}\n请重新读取后再编辑。`,
        };
      }

      let text = original.toString("utf8");
      // 先全部校验再落盘：任何一个 oldText 不唯一就整批失败，绝不留半成品。
      for (const [index, edit] of edits.entries()) {
        const first = text.indexOf(edit.oldText);
        if (first < 0) return { ok: false, content: `[错误] 第 ${index + 1} 处 oldText 在文件中不存在（未写入任何内容）` };
        if (text.indexOf(edit.oldText, first + edit.oldText.length) >= 0) {
          return { ok: false, content: `[错误] 第 ${index + 1} 处 oldText 出现多次，需补足上下文使其唯一（未写入任何内容）` };
        }
        text = text.slice(0, first) + edit.newText + text.slice(first + edit.oldText.length);
      }

      try {
        fs.writeFileSync(resolved.target, text, "utf8");
      } catch (error) {
        return { ok: false, content: `[错误] 写入失败：${error instanceof Error ? error.message : String(error)}` };
      }
      const after = revisionOf(Buffer.from(text, "utf8"));
      return {
        ok: true,
        content: `已修改 ${params.path}（${edits.length} 处）\nrevisionBefore: ${before}\nrevision: ${after}`,
      };
    },
  });
}
