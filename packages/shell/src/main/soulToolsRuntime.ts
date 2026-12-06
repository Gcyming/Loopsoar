/**
 * praxis_check 的装配（把"读文件 + 解析工作根 + 抓网页表格"这段样板从组合根移出）。
 *
 * 组合根有体量棘轮：它只该写"把谁装给谁"，不该写路径拼接与页面抓取规则。
 */
import type { ToolRegistry } from "loopsoar-core/tools/registry";
import type { LoopsoarPlatform } from "loopsoar-core/platform";
import { registerSoulTools } from "./soulTools.js";
import type { SoulLedgerStore } from "./soulLedger.js";

/**
 * 从活动标签页抓第一张表，转成 CSV。
 *
 * 为什么在前端跑：表格的**结构**（thead/tbody/合并单元格）只有 DOM 知道，主进程拿不到。
 * 只取第一个 table，取不到就返回 null——宁可说"没有表"，也不要把 div 拼成假表
 * （那是伪造外生数据，比"没找到"坏得多）。
 */
const EXTRACT_TABLE_JS = `(() => {
  const table = document.querySelector("table");
  if (!table) return null;
  const rows = [...table.querySelectorAll("tr")].slice(0, 2001).map((tr) =>
    [...tr.querySelectorAll("th,td")].map((cell) => (cell.textContent || "").replace(/\\s+/g, " ").trim()),
  );
  return rows.length > 0 ? rows : null;
})()`;

/** 把二维数组转成 CSV（含引号转义；第一行当表头）。 */
export function tableToCsv(rows: string[][]): string {
  return rows
    .filter((row) => row.length > 0)
    .map((row) => row.map((cell) => (/[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell)).join(","))
    .join("\n");
}

export interface SoulToolsWiring {
  registry: ToolRegistry;
  platform: Pick<LoopsoarPlatform, "fs">;
  /** 会话工作根（相对路径按它解析，与 file_read 一致）。 */
  resolveSessionRoot: (sessionId?: string) => string;
  /** 成长账（规则历史 + 反预测）。 */
  ledger?: SoulLedgerStore;
  /** 在活动标签页执行 JS（抓网页表格用）；缺失时 kind=page 返回可读错误。 */
  executeInActiveTab?: (code: string) => Promise<unknown>;
}

export function registerSoulToolsFor(env: SoulToolsWiring): void {
  registerSoulTools(env.registry, {
    readFile: async (sessionId, rawPath) => {
      const root = env.resolveSessionRoot(sessionId);
      // 绝对路径原样交给平台层：越界仍由沙箱判定，这里只负责"相对路径落到会话根"。
      const absolute = rawPath.startsWith("/") || /^[A-Za-z]:[\\/]/.test(rawPath) ? rawPath : `${root}/${rawPath}`;
      return env.platform.fs.readFileUtf8(absolute);
    },
    ...(env.ledger ? { ledger: env.ledger } : {}),
    ...(env.executeInActiveTab
      ? {
          readPageTable: async () => {
            const raw = await env.executeInActiveTab!(EXTRACT_TABLE_JS);
            if (!Array.isArray(raw) || raw.length === 0) return null;
            // 页面返回值不可信：逐格过滤成字符串，否则 tableToCsv 会在 join 时抛错。
            const rows = (raw as unknown[][]).map((row) =>
              Array.isArray(row) ? row.map((cell) => (typeof cell === "string" ? cell : String(cell ?? ""))) : [],
            );
            return rows.length > 0 ? tableToCsv(rows) : null;
          },
        }
      : {}),
  });
}
