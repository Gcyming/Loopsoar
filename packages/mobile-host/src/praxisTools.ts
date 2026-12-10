/**
 * 规则验证与格式转换：praxis_check / office_convert。
 *
 * 两者都复用 core，不重写逻辑：
 *   · praxis_check 用 core 的 parseChx + evalChx 做三值求值（真/假/不知道），
 *     数据源只认用户给的文件（CSV / JSONL）——规则读不到结论列，才谈得上"验证"；
 *   · office_convert 把 docx/xlsx 转成 txt/csv/markdown，用已有的零依赖读取器。
 *     手机上没有 LibreOffice，所以不做 pdf/docx 互转，只做"能读成文本"这一档。
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { ToolContext, ToolDefinition, ToolResult } from "loopsoar-core/tools/registry";
import { evalChx, parseChx } from "loopsoar-core/soul";
import { detectDelimiter, isBlankRow, stripBom } from "loopsoar-core/soul";
import { readDocx, readXlsx } from "./docRead.js";

/* ────────────────────────── praxis_check ────────────────────────── */

interface Table {
  headers: string[];
  rows: Record<string, string>[];
}

/** 解析 CSV（引号内的分隔符与换行不拆行）。 */
export function parseCsv(text: string, delimiter: string): Table {
  const rows: string[][] = [];
  let field = "";
  let row: string[] = [];
  let quoted = false;
  const source = stripBom(text);
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i] ?? "";
    if (quoted) {
      if (ch === '"') {
        if (source[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === delimiter) { row.push(field); field = ""; continue; }
    if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; continue; }
    if (ch === "\r") continue;
    field += ch;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  const cleaned = rows.filter((cells) => !isBlankRow(cells));
  const headers = (cleaned.shift() ?? []).map((cell) => cell.trim());
  return {
    headers,
    rows: cleaned.map((cells) => {
      const record: Record<string, string> = {};
      headers.forEach((name, index) => { record[name] = (cells[index] ?? "").trim(); });
      return record;
    }),
  };
}

/** 解析 JSONL：每行一个对象，键并集成表头。 */
export function parseJsonl(text: string): Table {
  const rows: Record<string, string>[] = [];
  const keys = new Set<string>();
  for (const line of stripBom(text).split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const value = JSON.parse(trimmed) as Record<string, unknown>;
      if (!value || typeof value !== "object") continue;
      const record: Record<string, string> = {};
      for (const [key, cell] of Object.entries(value)) {
        keys.add(key);
        record[key] = String(cell ?? "");
      }
      rows.push(record);
    } catch {
      // 坏行跳过
    }
  }
  return { headers: [...keys], rows };
}

export interface PraxisOutcome {
  verified: number;
  refuted: number;
  unknown: number;
  counterExamples: string[];
  samples: number;
}

/**
 * 在整张表上求值一条 CHX 规则。
 *
 * 语义与 PC 一致：目标列（这里取最后一列，或显式指定）是既成结果，其余列变成条件特征。
 * 三值求值让"条件缺失"落进 unknown，而不是被当成反例。
 */
export function evaluateRule(table: Table, rule: string, target?: string): PraxisOutcome {
  const targetColumn = target ?? table.headers[table.headers.length - 1] ?? "";
  const features = table.headers.filter((name) => name !== targetColumn);
  const ast = parseChx(rule);
  /**
   * 闭世界假设：你把整张表给了出来，所以"本行的列值是 A"同时意味着"不是 B/C"。
   *
   * 不这样做的话，条件永远只会是 true 或 unknown——规则不可能被反驳，
   * "验证"就退化成了"看看命中了多少"。三值逻辑留给**真正缺失**的单元格。
   */
  const valueSet = new Map<string, Set<string>>();
  for (const column of features) {
    const values = new Set<string>();
    for (const row of table.rows) {
      const cell = (row[column] ?? "").trim();
      if (cell) values.add(cell);
    }
    valueSet.set(column, values);
  }
  const outcome: PraxisOutcome = { verified: 0, refuted: 0, unknown: 0, counterExamples: [], samples: table.rows.length };
  for (const row of table.rows) {
    const map: Record<string, boolean> = {};
    for (const column of features) {
      const cell = (row[column] ?? "").trim();
      if (!cell) continue; // 单元格空着 = 真的不知道
      for (const candidate of valueSet.get(column) ?? new Set<string>()) {
        map[`is(${column},${candidate})`.replace(/\s+/g, "")] = candidate === cell;
      }
    }
    const verdict = evalChx(ast, map);
    const expected = (row[targetColumn] ?? "").trim().toLowerCase();
    const truthy = expected === "true" || expected === "1" || expected === "是" || expected === "yes";
    if (verdict === null) { outcome.unknown += 1; continue; }
    if (verdict === truthy) outcome.verified += 1;
    else {
      outcome.refuted += 1;
      if (outcome.counterExamples.length < 5) {
        outcome.counterExamples.push(features.map((column) => column + "=" + row[column]).join(", ") + " → " + targetColumn + "=" + expected);
      }
    }
  }
  return outcome;
}

/* ────────────────────────── office_convert ────────────────────────── */

export interface DocToolOptions {
  /** 转换输出必须落在工作区内。 */
  workspaceRoot: () => string;
}

export function createPraxisAndOfficeTools(opts: DocToolOptions): ToolDefinition[] {
  const praxis: ToolDefinition = {
    name: "praxis_check",
    description:
      "在**你给的文件**上验证一条 CHX 规则是否成立。数据源：.csv 或 .jsonl（首行/键作表头）。" +
      "条件写成 is(列,值)，目标列（默认最后一列）当作既成结果；返回命中/反驳/无法判定与具体反例行。" +
      "只读；不会替你从数据里编出结论。",
    permissions: { read: true },
    schema: z.object({ path: z.string().min(1).max(1000), rule: z.string().min(3).max(500), target: z.string().max(120).optional() }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z
        .object({ path: z.string().min(1).max(1000), rule: z.string().min(3).max(500), target: z.string().max(120).optional() })
        .safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：" + (parsed.error.issues[0]?.message ?? ""), error: "invalid_params" };
      const file = path.resolve(parsed.data.path);
      const root = path.resolve(opts.workspaceRoot());
      if (file !== root && !file.startsWith(root + path.sep)) {
        return { ok: false, content: "[拒绝] 只能读工作区内的文件", error: "outside_workspace" };
      }
      if (!fs.existsSync(file)) return { ok: false, content: "[错误] 文件不存在：" + file, error: "not_found" };
      const text = fs.readFileSync(file, "utf8");
      const ext = path.extname(file).toLowerCase();
      const table = ext === ".jsonl" ? parseJsonl(text) : parseCsv(text, detectDelimiter(text.split("\n")[0] ?? ""));
      if (table.rows.length === 0) return { ok: false, content: "[错误] 没有数据行", error: "empty" };
      let outcome: PraxisOutcome;
      try {
        outcome = evaluateRule(table, parsed.data.rule, parsed.data.target);
      } catch (err) {
        return { ok: false, content: "[规则无法解析] " + (err instanceof Error ? err.message : String(err)), error: "bad_rule" };
      }
      const head = "样本 " + outcome.samples + " · 命中 " + outcome.verified + " · 反驳 " + outcome.refuted + " · 无法判定 " + outcome.unknown;
      const tail = outcome.counterExamples.length > 0 ? "\n反例：\n" + outcome.counterExamples.join("\n") : "";
      return { ok: true, content: head + tail };
    },
  };

  const convert: ToolDefinition = {
    name: "office_convert",
    description:
      "把文档转成纯文本：.docx → .txt/.md，.xlsx → .csv/.txt。输出必须落在工作区内，不覆盖已存在文件（除非 overwrite）。" +
      "手机上没有 LibreOffice，所以不做 pdf↔docx 这类版式转换。",
    permissions: { read: true, write: true },
    schema: z.object({ path: z.string().min(1).max(1000), to: z.enum(["txt", "md", "csv"]), output: z.string().max(1000).optional(), overwrite: z.boolean().optional() }).strict(),
    async execute(ctx: ToolContext): Promise<ToolResult> {
      const parsed = z
        .object({ path: z.string().min(1).max(1000), to: z.enum(["txt", "md", "csv"]), output: z.string().max(1000).optional(), overwrite: z.boolean().optional() })
        .safeParse(ctx.params);
      if (!parsed.success) return { ok: false, content: "参数错误：" + (parsed.error.issues[0]?.message ?? ""), error: "invalid_params" };
      const file = path.resolve(parsed.data.path);
      const root = path.resolve(opts.workspaceRoot());
      if (file !== root && !file.startsWith(root + path.sep)) {
        return { ok: false, content: "[拒绝] 只能转换工作区内的文件", error: "outside_workspace" };
      }
      if (!fs.existsSync(file)) return { ok: false, content: "[错误] 文件不存在：" + file, error: "not_found" };
      const ext = path.extname(file).toLowerCase();
      if (ext !== ".docx" && ext !== ".xlsx") {
        return { ok: false, content: "[错误] 只支持 .docx / .xlsx（收到 " + (ext || "无扩展名") + "）", error: "wrong_type" };
      }
      let body: string;
      try {
        const buffer = fs.readFileSync(file);
        if (ext === ".docx") {
          body = readDocx(buffer, 200_000).text;
        } else {
          // readXlsx 已经是"制表符分隔 + ### 工作表标题"的文本；转 csv 时把制表符换成逗号，
          // 并去掉标题行（CSV 不该有 ### 行）。
          const text = readXlsx(buffer, 200_000).text;
          body = parsed.data.to === "csv"
            ? text.split("\n").filter((line) => !line.startsWith("### ")).map((line) => line.split("\t").map((cell) => (/[",\n]/.test(cell) ? '"' + cell.replace(/"/g, '""') + '"' : cell)).join(",")).join("\n")
            : text;
        }
      } catch (err) {
        return { ok: false, content: "[错误] 解析失败：" + (err instanceof Error ? err.message : String(err)), error: "parse_failed" };
      }
      const base = parsed.data.output ?? path.join(path.dirname(file), path.basename(file, ext) + "." + parsed.data.to);
      const output = path.resolve(base);
      if (output !== root && !output.startsWith(root + path.sep)) {
        return { ok: false, content: "[拒绝] 输出必须在工作区内", error: "outside_workspace" };
      }
      if (fs.existsSync(output) && parsed.data.overwrite !== true) {
        return { ok: false, content: "[已存在] " + output + " 已存在；确认覆盖请传 overwrite: true", error: "exists" };
      }
      try {
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.writeFileSync(output, body);
      } catch (err) {
        return { ok: false, content: "[错误] 写入失败：" + (err instanceof Error ? err.message : String(err)), error: "write_failed" };
      }
      return { ok: true, content: "已转换 → " + output + "（" + body.length + " 字符）" };
    },
  };

  return [praxis, convert];
}
