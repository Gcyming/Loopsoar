/**
 * Agent 制图工具（纯本地、零外部进程）：CSV/TSV 文本 → 内嵌 CSS 的矢量 SVG。
 *
 * 为什么自带渲染器而不是让模型手写 SVG：
 *   · 手写坐标轴/刻度/图例极易算错，且每次输出都很长；
 *   · 本机不保证有 python/matplotlib 或网络图表服务，纯 TS 保证「工具始终可调」；
 *   · 产物是标准 SVG 矢量图，缩放不失真，CSS 也可直接改主题。
 */
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { sensitivePathReason } from "loopsoar-core/tools/classifier";
import type { ToolRegistry, ToolResult } from "loopsoar-core/tools/registry";
import { encodeMarker } from "./fileTools.js";

const PALETTE = ["#e0a458", "#6fb3d2", "#8fbf7f", "#d98a8a", "#b39ddb", "#f2c94c", "#7fd1c1", "#f2994a"];
const BG = "#12141a";
const MAX_ROWS = 300;
const MAX_SERIES = 8;
const MAX_INPUT_CHARS = 500_000;
const MAX_PIE_SLICES = 12;

export type ChartType = "bar" | "line" | "area" | "pie";

export interface ChartOptions {
  type?: ChartType;
  title?: string;
  data: string;
  xLabel?: string;
  yLabel?: string;
  width?: number;
  height?: number;
}

export interface ChartBuildResult {
  svg: string;
  rows: number;
  series: number;
  /** 被忽略的非数值列名 */
  ignoredColumns: string[];
}

export const CHART_CSS = `
.s-chart{font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif}
.s-title{font-size:16px;font-weight:600;fill:#f2ecdf}
.s-grid{stroke:#2b2f3a;stroke-width:1;stroke-dasharray:3 4}
.s-axis{stroke:#4a4f5e;stroke-width:1}
.s-tick{font-size:11px;fill:#8f96a5}
.s-label{font-size:11.5px;fill:#c7ccd6}
.s-legend{font-size:11.5px;fill:#c7ccd6}
.s-axis-title{font-size:11px;fill:#8f96a5}
.s-center-value{font-size:20px;font-weight:600;fill:#f2ecdf}
.s-center-label{font-size:11px;fill:#8f96a5}
`;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function fmtNum(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e9) return `${round(value / 1e9, 2)}B`;
  if (abs >= 1e6) return `${round(value / 1e6, 2)}M`;
  if (abs >= 1e4) return `${round(value / 1e3, 1)}k`;
  if (abs >= 100) return String(round(value, 0));
  if (abs >= 1) return String(round(value, 2));
  if (abs === 0) return "0";
  return String(Number(value.toPrecision(4)));
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncate(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join("")}…` : text;
}

/** 估算文本宽度（CJK 按字号全宽，拉丁字符约 0.58 字号）。 */
function textWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) width += (ch.codePointAt(0) ?? 0) > 0x2e80 ? fontSize : fontSize * 0.58;
  return width;
}

function toNumber(raw: string): number | null {
  const clean = raw.trim().replace(/[,\s]/g, "").replace(/%$/, "");
  if (!clean) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

/** 解析 CSV/TSV/分号分隔文本（支持引号、转义引号、单元格内换行、BOM）。 */
export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  const delimiter = firstLine.includes("\t")
    ? "\t"
    : (firstLine.includes(";") && !firstLine.includes(",")) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  const pushRow = (): void => {
    row.push(cell);
    cell = "";
    if (row.some((value) => value.trim() !== "")) rows.push(row);
    row = [];
  };

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      pushRow();
    } else if (ch === "\r") {
      if (clean[i + 1] !== "\n") pushRow();
    } else {
      cell += ch;
    }
  }
  if (cell !== "" || row.length > 0) pushRow();
  return rows;
}

function niceTicks(min: number, max: number, target = 5): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) {
    const delta = Math.abs(max) * 0.1 || 1;
    min -= delta;
    max += delta;
  }
  const span = max - min;
  const rawStep = span / target;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 2.5 ? 2.5 : normalized <= 5 ? 5 : 10) * magnitude;
  const start = Math.floor(min / step + 1e-9) * step;
  const end = Math.ceil(max / step - 1e-9) * step;
  const out: number[] = [];
  for (let index = 0; index < 40; index += 1) {
    const value = start + index * step;
    if (value > end + step * 1e-6) break;
    out.push(Math.abs(value) < step * 1e-9 ? 0 : round(value, 10));
  }
  return out.length >= 2 ? out : [min, max];
}

function layoutLegend(
  names: string[],
  colors: string[],
  x0: number,
  y0: number,
  maxX: number,
): { svg: string; rows: number } {
  const parts: string[] = [];
  let row = 0;
  let x = x0;
  names.forEach((name, index) => {
    const label = truncate(name, 16);
    const itemWidth = 14 + textWidth(label, 11.5) + 20;
    if (x > x0 && x + itemWidth > maxX) {
      row += 1;
      x = x0;
    }
    const y = y0 + row * 18;
    parts.push(`<rect x="${x.toFixed(1)}" y="${(y - 9).toFixed(1)}" width="9" height="9" rx="2" fill="${colors[index % colors.length]}"/>`);
    parts.push(`<text class="s-legend" x="${(x + 14).toFixed(1)}" y="${y.toFixed(1)}">${escapeXml(label)}</text>`);
    x += itemWidth;
  });
  return { svg: parts.join(""), rows: row + 1 };
}

function polar(cx: number, cy: number, radius: number, angle: number): [number, number] {
  return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
}

function donutSlice(cx: number, cy: number, inner: number, outer: number, a0: number, a1: number): string {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  const [x0, y0] = polar(cx, cy, outer, a0);
  const [x1, y1] = polar(cx, cy, outer, a1);
  const [x2, y2] = polar(cx, cy, inner, a1);
  const [x3, y3] = polar(cx, cy, inner, a0);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${outer.toFixed(2)} ${outer.toFixed(2)} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)} L${x2.toFixed(2)} ${y2.toFixed(2)} A${inner.toFixed(2)} ${inner.toFixed(2)} 0 ${large} 0 ${x3.toFixed(2)} ${y3.toFixed(2)} Z`;
}

/** 把 CSV 数据渲染为完整 SVG 文本（纯函数，可单测）。所有校验失败都抛出可读错误。 */
export function renderChartSvg(options: ChartOptions): ChartBuildResult {
  const type: ChartType = options.type ?? "bar";
  if (!["bar", "line", "area", "pie"].includes(type)) throw new Error(`不支持的图表类型：${String(type)}（可选 bar/line/area/pie）`);
  if (!options.data || options.data.length > MAX_INPUT_CHARS) throw new Error(`数据为空或超过 ${MAX_INPUT_CHARS} 字符上限`);
  const W = Math.round(clamp(options.width ?? 880, 320, 1600));
  const H = Math.round(clamp(options.height ?? 480, 240, 1200));

  const rows = parseCsv(options.data);
  if (rows.length < 2) throw new Error("数据至少需要「表头行 + 一行数据」（CSV/TSV 文本）");
  const header = rows[0].map((value) => value.trim());
  if (header.length < 2) throw new Error("CSV 至少需要两列：第 1 列是类别/标签，其余列是数值系列");
  const dataRows = rows.slice(1);
  if (dataRows.length > MAX_ROWS) throw new Error(`数据行过多（${dataRows.length} 行，上限 ${MAX_ROWS} 行；请先在 CSV 中聚合或抽样）`);

  const numericCols: number[] = [];
  const ignoredColumns: string[] = [];
  for (let ci = 1; ci < header.length; ci += 1) {
    const hasNumber = dataRows.some((row) => toNumber(row[ci] ?? "") !== null);
    if (hasNumber) numericCols.push(ci);
    else ignoredColumns.push(header[ci] || `第${ci + 1}列`);
  }
  if (numericCols.length === 0) throw new Error("没有可用的数值列：第 2 列起至少需要一列数字");
  if (numericCols.length > MAX_SERIES) throw new Error(`数值系列过多（${numericCols.length} 列，上限 ${MAX_SERIES} 列）`);

  const categories: string[] = [];
  const values: number[][] = numericCols.map(() => []);
  dataRows.forEach((row, ri) => {
    categories.push((row[0] ?? "").trim() || `#${ri + 1}`);
    numericCols.forEach((ci, si) => {
      const raw = (row[ci] ?? "").trim();
      const n = raw === "" ? 0 : toNumber(raw);
      if (n === null) throw new Error(`第 ${ri + 2} 行「${header[ci] || `第${ci + 1}列`}」不是数值：${raw}`);
      values[si].push(n);
    });
  });
  const seriesNames = numericCols.map((ci, si) => header[ci] || `系列${si + 1}`);
  const colors = seriesNames.map((_, index) => PALETTE[index % PALETTE.length]);
  const escTitle = escapeXml(options.title ?? "");

  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escTitle || "chart"}" class="s-chart">`);
  if (options.title) parts.push(`<title>${escTitle}</title>`);
  parts.push(`<style>${CHART_CSS}</style>`);
  parts.push(`<rect width="${W}" height="${H}" rx="10" fill="${BG}"/>`);

  const pad = 18;
  let cursorY = pad;
  if (options.title) {
    parts.push(`<text class="s-title" x="${pad}" y="${cursorY + 16}">${escTitle}</text>`);
    cursorY += 30;
  }

  if (type === "pie") {
    // 环形饼图：只取第一个数值列；超过 12 项时把尾部合并为「其他」。
    const rawSlices = categories.map((name, index) => ({ name, value: values[0][index] ?? 0 }));
    if (rawSlices.some((slice) => slice.value < 0)) throw new Error("饼图不支持负数，请改用柱状图/折线图");
    let slices = rawSlices;
    if (rawSlices.length > MAX_PIE_SLICES) {
      const head = rawSlices.slice(0, MAX_PIE_SLICES - 1);
      const rest = rawSlices.slice(MAX_PIE_SLICES - 1);
      slices = [...head, { name: "其他", value: rest.reduce((sum, slice) => sum + slice.value, 0) }];
    }
    const total = slices.reduce((sum, slice) => sum + slice.value, 0);
    if (!(total > 0)) throw new Error("饼图所有数值之和必须大于 0");

    const legendW = Math.min(220, Math.max(120, (W - 140) * 0.42));
    const legendX = W - pad - legendW;
    const top = cursorY + 6;
    const bottom = H - 20;
    const chartW = legendX - pad - 14;
    const cx = pad + chartW / 2;
    const cy = (top + bottom) / 2;
    const R = Math.max(20, Math.min(chartW, bottom - top) * 0.45);
    const inner = R * 0.55;

    if (slices.length === 1) {
      parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${R.toFixed(1)}" fill="${PALETTE[0]}"/>`);
      parts.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${inner.toFixed(1)}" fill="${BG}"/>`);
    } else {
      let angle = -Math.PI / 2;
      slices.forEach((slice, index) => {
        const sweep = (slice.value / total) * Math.PI * 2;
        const next = angle + sweep;
        parts.push(
          `<path d="${donutSlice(cx, cy, inner, R, angle, next)}" fill="${PALETTE[index % PALETTE.length]}" stroke="${BG}" stroke-width="1.5"/>`,
        );
        angle = next;
      });
    }
    const centerLabel = truncate(header[numericCols[0]] || "合计", 12);
    parts.push(`<text class="s-center-value" x="${cx.toFixed(1)}" y="${(cy + 2).toFixed(1)}" text-anchor="middle">${escapeXml(fmtNum(total))}</text>`);
    parts.push(`<text class="s-center-label" x="${cx.toFixed(1)}" y="${(cy + 19).toFixed(1)}" text-anchor="middle">${escapeXml(centerLabel)}</text>`);

    const legendTop = Math.max(top, cy - (slices.length * 18) / 2);
    const lineH = Math.min(18, Math.max(12, (bottom - top) / Math.max(1, slices.length)));
    slices.forEach((slice, index) => {
      const y = legendTop + index * lineH + 8;
      const pct = ((slice.value / total) * 100).toFixed(1);
      parts.push(`<rect x="${legendX.toFixed(1)}" y="${(y - 9).toFixed(1)}" width="9" height="9" rx="2" fill="${PALETTE[index % PALETTE.length]}"/>`);
      parts.push(
        `<text class="s-legend" x="${(legendX + 14).toFixed(1)}" y="${y.toFixed(1)}">${escapeXml(truncate(slice.name, 14))} · ${escapeXml(fmtNum(slice.value))} (${pct}%)</text>`,
      );
    });

    parts.push("</svg>");
    return { svg: parts.join(""), rows: dataRows.length, series: 1, ignoredColumns };
  }

  // 直角坐标系：柱状 / 折线 / 面积
  if (seriesNames.length > 1) {
    const lg = layoutLegend(seriesNames, colors, pad, cursorY + 12, W - pad);
    parts.push(lg.svg);
    cursorY += lg.rows * 18 + 6;
  } else if (seriesNames.length === 1) {
    cursorY += 4;
  }

  const n = categories.length;
  const longestLabel = categories.reduce((max, item) => Math.max(max, Array.from(item).length), 0);
  const rotateLabels = n > 8 || longestLabel > 8;
  const plotLeft = 72;
  const plotRight = W - 28;
  const plotTop = cursorY + 10;
  const plotBottom = H - (rotateLabels ? 92 : 52) - (options.xLabel ? 18 : 0);
  if (plotBottom - plotTop < 60) throw new Error("画布高度不足：请增大 height 或减少图例/标签");

  const allValues = values.flat();
  let vMin = Math.min(...allValues);
  let vMax = Math.max(...allValues);
  if (type === "bar" || type === "area") {
    vMin = Math.min(vMin, 0);
    vMax = Math.max(vMax, 0);
  }
  if (vMin === vMax) {
    const delta = Math.abs(vMax) * 0.1 || 1;
    vMin -= delta;
    vMax += delta;
  }
  const ticks = niceTicks(vMin, vMax, 5);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;
  const band = plotWidth / n;
  const yScale = (value: number): number => plotBottom - ((value - lo) / (hi - lo)) * plotHeight;
  const xCenter = (index: number): number => plotLeft + band * (index + 0.5);

  ticks.forEach((tick) => {
    const y = yScale(tick);
    parts.push(`<line class="s-grid" x1="${plotLeft}" y1="${y.toFixed(1)}" x2="${plotRight}" y2="${y.toFixed(1)}"/>`);
    parts.push(`<text class="s-tick" x="${plotLeft - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${escapeXml(fmtNum(tick))}</text>`);
  });
  parts.push(`<line class="s-axis" x1="${plotLeft}" y1="${plotBottom}" x2="${plotRight}" y2="${plotBottom}"/>`);

  if (options.yLabel) {
    const y = (plotTop + plotBottom) / 2;
    parts.push(
      `<text class="s-axis-title" x="18" y="${y.toFixed(1)}" text-anchor="middle" transform="rotate(-90 18 ${y.toFixed(1)})">${escapeXml(truncate(options.yLabel, 24))}</text>`,
    );
  }
  if (options.xLabel) {
    parts.push(
      `<text class="s-axis-title" x="${((plotLeft + plotRight) / 2).toFixed(1)}" y="${(H - 10).toFixed(1)}" text-anchor="middle">${escapeXml(truncate(options.xLabel, 40))}</text>`,
    );
  }

  const labelEvery = Math.max(1, Math.ceil(n / 36));
  categories.forEach((category, index) => {
    if (index % labelEvery !== 0) return;
    const x = xCenter(index);
    const label = truncate(category, rotateLabels ? 14 : 12);
    if (rotateLabels) {
      parts.push(
        `<text class="s-label" x="${x.toFixed(1)}" y="${(plotBottom + 14).toFixed(1)}" text-anchor="end" transform="rotate(-32 ${x.toFixed(1)} ${(plotBottom + 14).toFixed(1)})">${escapeXml(label)}</text>`,
      );
    } else {
      parts.push(`<text class="s-label" x="${x.toFixed(1)}" y="${(plotBottom + 18).toFixed(1)}" text-anchor="middle">${escapeXml(label)}</text>`);
    }
  });

  if (type === "bar") {
    const zeroY = yScale(clamp(0, lo, hi));
    const groupWidth = band * 0.72;
    const gap = seriesNames.length > 1 ? 2 : 0;
    const barWidth = Math.max(1, (groupWidth - gap * (seriesNames.length - 1)) / seriesNames.length);
    values.forEach((series, si) => {
      const color = colors[si % colors.length];
      series.forEach((value, index) => {
        const x = xCenter(index) - groupWidth / 2 + si * (barWidth + gap);
        const yValue = yScale(value);
        const topY = Math.min(yValue, zeroY);
        const height = Math.max(0.5, Math.abs(yValue - zeroY));
        parts.push(
          `<rect x="${x.toFixed(1)}" y="${topY.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${height.toFixed(1)}" rx="${Math.min(3, barWidth / 2).toFixed(1)}" fill="${color}" opacity="0.9"/>`,
        );
      });
    });
  } else {
    const baseY = type === "area" ? yScale(clamp(0, lo, hi)) : plotBottom;
    values.forEach((series, si) => {
      const color = colors[si % colors.length];
      const points = series.map((value, index) => [xCenter(index), yScale(value)] as const);
      const linePath = points
        .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`)
        .join(" ");
      if (type === "area") {
        const areaPath = `${linePath} L${points[points.length - 1][0].toFixed(1)} ${baseY.toFixed(1)} L${points[0][0].toFixed(1)} ${baseY.toFixed(1)} Z`;
        parts.push(`<path d="${areaPath}" fill="${color}" opacity="0.16"/>`);
      }
      parts.push(`<path d="${linePath}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`);
      if (n <= 40) {
        points.forEach(([x, y]) => {
          parts.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" fill="${color}" stroke="${BG}" stroke-width="1.5"/>`);
        });
      }
    });
  }

  parts.push("</svg>");
  return { svg: parts.join(""), rows: dataRows.length, series: seriesNames.length, ignoredColumns };
}

function resolveInside(root: string, relative: string): { ok: true; target: string; rel: string } | { ok: false; reason: string } {
  const target = path.resolve(root, relative);
  const rootResolved = path.resolve(root);
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    return { ok: false, reason: "路径越界：图表只能写入工作区内" };
  }
  return { ok: true, target, rel: path.relative(rootResolved, target).replace(/\\/g, "/") || path.basename(target) };
}

const CHART_TYPE_LABEL: Record<ChartType, string> = {
  bar: "柱状图",
  line: "折线图",
  area: "面积图",
  pie: "环形饼图",
};

export function registerChartTools(registry: ToolRegistry, workspaceRoot: (sessionId?: string) => string): void {
  registry.register({
    name: "chart_render",
    description:
      "用 CSV/TSV 数据生成矢量图表（SVG，内嵌 CSS，零外部依赖，本机始终可用）并写入工作区，返回产物卡。type 可选 bar 柱状图 / line 折线图 / area 面积图 / pie 环形饼图；data 首行为表头，第 1 列为类别，其余数值列为系列（最多 8 列、300 行）；饼图取第一个数值列，超过 12 项自动合并为「其他」。需要纯 CSS/HTML 页面时可用 file_write 生成，需要数据文件时可用 file_write 写 CSV。",
    permissions: { write: true },
    schema: z.object({
      path: z.string().min(1).max(1000),
      type: z.enum(["bar", "line", "area", "pie"]).optional(),
      data: z.string().min(1).max(MAX_INPUT_CHARS),
      title: z.string().max(200).optional(),
      xLabel: z.string().max(100).optional(),
      yLabel: z.string().max(100).optional(),
      width: z.number().int().min(320).max(1600).optional(),
      height: z.number().int().min(240).max(1200).optional(),
    }),
    execute: async (ctx): Promise<ToolResult> => {
      const params = (ctx.params ?? {}) as Partial<ChartOptions> & { path?: string };
      if (!params.path) return { ok: false, content: "[错误] 缺少 path（输出 SVG 路径，例如 charts/sales.svg）" };
      if (typeof params.data !== "string" || !params.data.trim()) return { ok: false, content: "[错误] 缺少 data（CSV/TSV 文本）" };
      const root = workspaceRoot(ctx.sessionId) || process.cwd();
      const rawPath = params.path.endsWith(".svg") ? params.path : `${params.path}.svg`;
      const resolved = resolveInside(root, rawPath);
      if (!resolved.ok) return { ok: false, content: `[错误] ${resolved.reason}` };
      const guard = sensitivePathReason(resolved.rel);
      if (guard) return { ok: false, content: `[错误] 受保护路径不允许写入：${resolved.rel}` };

      try {
        const type = params.type ?? "bar";
        const built = renderChartSvg({
          type,
          data: params.data,
          title: params.title,
          xLabel: params.xLabel,
          yLabel: params.yLabel,
          width: params.width,
          height: params.height,
        });
        fs.mkdirSync(path.dirname(resolved.target), { recursive: true });
        const old = fs.existsSync(resolved.target) ? fs.readFileSync(resolved.target, "utf8") : "";
        fs.writeFileSync(resolved.target, built.svg, "utf8");
        const ignored = built.ignoredColumns.length
          ? `｜已忽略非数值列：${built.ignoredColumns.join("、")}`
          : "";
        const summary =
          `已生成矢量图表（${CHART_TYPE_LABEL[type]}）：${resolved.rel}\n` +
          `数据：${built.rows} 行 × ${built.series} 个系列｜输出：SVG + 内嵌 CSS${ignored}`;
        return { ok: true, content: `${summary}\n${encodeMarker({ path: resolved.rel, oldText: old, newText: built.svg })}` };
      } catch (err) {
        return { ok: false, content: `[错误] ${err instanceof Error ? err.message : String(err)}` };
      }
    },
  });
}
