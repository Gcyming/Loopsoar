import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolRegistry } from "../../packages/core/src/tools/registry.ts";
import { parseCsv, registerChartTools, renderChartSvg } from "../../packages/shell/src/main/chartTools.ts";

const DATA = "月份,销售额,利润\n1月,120,30\n2月,150,40\n3月,90,20";

describe("chart_render：CSV → SVG 矢量图表", () => {
  let dir = "";
  let registry: ToolRegistry;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "chart-"));
    registry = new ToolRegistry();
    registerChartTools(registry, () => dir);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("parseCsv 支持引号、转义引号、TSV、分号与 BOM", () => {
    expect(parseCsv("\uFEFFa,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv('a,b\n"x,y","he said ""hi"""')).toEqual([["a", "b"], ["x,y", 'he said "hi"']]);
    expect(parseCsv("a\tb\n1\t2")).toEqual([["a", "b"], ["1", "2"]]);
    expect(parseCsv("a;b\n1;2")).toEqual([["a", "b"], ["1", "2"]]);
  });

  it("bar 生成内嵌 CSS 的 SVG 且含标题/图例/柱子", () => {
    const out = renderChartSvg({ type: "bar", data: DATA, title: "销售趋势", xLabel: "月份", yLabel: "金额" });
    expect(out.svg).toContain("<svg");
    expect(out.svg).toContain("<style>");
    expect(out.svg).toContain("销售趋势");
    expect(out.svg).toContain("<rect");
    expect(out.svg).toContain("销售额");
    expect(out.svg).toContain("利润");
    expect(out.rows).toBe(3);
    expect(out.series).toBe(2);
    expect(out.svg).toContain("金额");
  });

  it("line / area / pie 均能渲染", () => {
    for (const type of ["line", "area", "pie"] as const) {
      const out = renderChartSvg({ type, data: DATA });
      expect(out.svg).toContain("<svg");
      expect(out.svg).toContain("</svg>");
    }
    expect(renderChartSvg({ type: "pie", data: DATA }).svg).toContain("销售额");
    expect(renderChartSvg({ type: "line", data: DATA }).svg).toContain("<circle");
  });

  it("饼图把超过 12 类合并为「其他」", () => {
    const rows = ["类别,值", ...Array.from({ length: 16 }, (_, i) => `C${i},${i + 1}`)].join("\n");
    const svg = renderChartSvg({ type: "pie", data: rows }).svg;
    expect(svg).toContain("其他");
  });

  it("非数值列被忽略，数值列全空时报错", () => {
    const out = renderChartSvg({ type: "bar", data: "x,v,note\na,1,hi\nb,2,yo" });
    expect(out.ignoredColumns).toEqual(["note"]);
    expect(() => renderChartSvg({ type: "bar", data: "x,note\na,hi" })).toThrow(/没有可用的数值列/);
  });

  it("非法数据给出可读错误", () => {
    expect(() => renderChartSvg({ type: "bar", data: "only-one-line" })).toThrow(/表头行/);
    expect(() => renderChartSvg({ type: "bar", data: "x,v\na,oops\nb,2" })).toThrow(/不是数值/);
    expect(() => renderChartSvg({ type: "pie", data: "x,v\na,-1" })).toThrow(/负数/);
    expect(() => renderChartSvg({ type: "bar", data: "x,v\n" + Array.from({ length: 301 }, (_, i) => `r${i},${i}`).join("\n") })).toThrow(/数据行过多/);
  });

  it("chart_render 写入工作区并返回 diff 标记；越界路径被拒", async () => {
    const tool = registry.get("chart_render")!;
    expect(tool.permissions.write).toBe(true);
    const ok = await tool.execute({ agentId: "test", sessionId: "s", params: { path: "charts/sales", type: "bar", data: DATA, title: "T" }, platform: {} });
    expect(ok.ok).toBe(true);
    expect(ok.content).toContain("已生成矢量图表");
    expect(ok.content).toContain("[__loops_diff__]");
    expect(fs.existsSync(path.join(dir, "charts", "sales.svg"))).toBe(true);
    expect(fs.readFileSync(path.join(dir, "charts", "sales.svg"), "utf8")).toContain("<svg");

    const bad = await tool.execute({ agentId: "test", params: { path: "../escape.svg", data: DATA }, platform: {} });
    expect(bad.ok).toBe(false);
    expect(bad.content).toContain("路径越界");
  });
});
