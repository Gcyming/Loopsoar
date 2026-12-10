/**
 * 文档读取工具：pdf_read / docx_read / xlsx_read / office_read。
 *
 * 对齐 PC 的同名工具，但实现是零依赖的（见 docRead.ts）：手机上每引一个解析库都是几 MB，
 * 而这三类文件的公共部分（ZIP+XML / PDF 内容流）用 Node 自带的 zlib 就够。
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "loopsoar-core/tools/registry";
import { readDocument } from "./docRead.js";

const MAX_CHARS = 40_000;
const MAX_BYTES = 40 * 1024 * 1024;

interface ReadParams {
  path: string;
  maxChars?: number;
}

const schema = z.object({
  path: z.string().min(1).max(1000).describe("工作区内的文件路径（.pdf / .docx / .xlsx）"),
  maxChars: z.number().int().min(500).max(MAX_CHARS).optional().describe("最多返回多少字符（默认 20000）"),
}).strict();

function run(ctx: ToolContext, expected: "docx" | "xlsx" | "pdf" | "any"): ToolResult {
  const parsed = schema.safeParse(ctx.params);
  if (!parsed.success) {
    return { ok: false, content: "参数错误：" + (parsed.error.issues[0]?.message ?? "不合法"), error: "invalid_params" };
  }
  const file = path.resolve(parsed.data.path);
  if (!fs.existsSync(file)) return { ok: false, content: "[错误] 文件不存在：" + file, error: "not_found" };
  const stat = fs.statSync(file);
  if (!stat.isFile()) return { ok: false, content: "[错误] 不是文件：" + file, error: "not_file" };
  if (stat.size > MAX_BYTES) {
    return { ok: false, content: "[错误] 文件过大（" + stat.size + " 字节，上限 " + MAX_BYTES + "）", error: "too_large" };
  }
  const ext = path.extname(file).toLowerCase();
  if (expected !== "any" && ext !== "." + expected) {
    return { ok: false, content: "[错误] 这个工具只读 ." + expected + "（收到 " + (ext || "无扩展名") + "）", error: "wrong_type" };
  }
  try {
    const result = readDocument(file, parsed.data.maxChars ?? 20_000);
    if (!result.text.trim()) {
      return {
        ok: true,
        content: "[空文本] " + path.basename(file) + " 没有可提取的文本层（扫描件？需要 OCR）。" + (result.note ?? ""),
      };
    }
    return { ok: true, content: result.text + (result.note ? "\n（" + result.note + "）" : "") };
  } catch (err) {
    return { ok: false, content: "[错误] 解析失败：" + (err instanceof Error ? err.message : String(err)), error: "parse_failed" };
  }
}

export function createDocTools(): ToolDefinition[] {
  const make = (name: string, description: string, kind: "docx" | "xlsx" | "pdf" | "any", permissions: { read: boolean }): ToolDefinition => ({
    name,
    description,
    permissions,
    schema,
    async execute(ctx: ToolContext): Promise<ToolResult> {
      return run(ctx, kind);
    },
  });
  return [
    make("pdf_read", "读取 PDF 的文本层（零依赖）：按内容流抽文字，适合读文档/论文；不还原版面、不做 OCR，扫描件会提示无文本。", "pdf", { read: true }),
    make("docx_read", "读取 Word (.docx) 的正文文本（零依赖，按段落）。不还原样式/表格布局。", "docx", { read: true }),
    make("xlsx_read", "读取 Excel (.xlsx) 的单元格文本（零依赖，按工作表/行）。只取值，不算公式。", "xlsx", { read: true }),
    make("office_read", "按扩展名自动读取 .pdf / .docx / .xlsx（不确定格式时用它）。", "any", { read: true }),
  ];
}
