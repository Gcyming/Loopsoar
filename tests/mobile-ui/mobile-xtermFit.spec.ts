import { describe, expect, it } from "vitest";
import {
  MAX_TERMINAL_DIMENSION,
  computeTerminalFit,
} from "loopsoar-mobile-ui/hooks/terminalFit";

const CELL_W = 1280 / 151.85; // 复现值：monospace 14px 实测 ≈8.4297
const CELL_H = 17;

describe("computeTerminalFit：内容盒计算（P6 终端 fit 振荡回归）", () => {
  it("1280px 容器含 16px padding：列数按 1264px 内容宽算，不溢出", () => {
    const fit = computeTerminalFit(1280, 800, 16, 12, CELL_W, CELL_H);
    const contentWidth = 1280 - 16;
    expect(fit.cols).toBe(Math.floor(contentWidth / CELL_W));
    expect(fit.cols).toBe(149); // 旧算法 151 列（1273px）会超出 1264px
    expect(fit.cols * CELL_W).toBeLessThanOrEqual(contentWidth);
    expect(fit.rows).toBe(Math.floor((800 - 12) / CELL_H));
    expect(fit.rows).toBe(46);
    expect(fit.rows * CELL_H).toBeLessThanOrEqual(800 - 12);
  });

  it("忽略 padding 时才是旧的溢出算法（151 列），修复后不会再用这个结果", () => {
    const broken = computeTerminalFit(1280, 800, 0, 0, CELL_W, CELL_H);
    expect(broken.cols).toBe(151);
    expect(broken.cols * CELL_W).toBeGreaterThan(1280 - 16);
  });

  it("任意宽度都满足「cols×cellWidth ≤ 内容宽」不变量（150/151 列振荡的根因）", () => {
    for (const width of [1280, 1265, 1024, 800, 375, 320]) {
      for (const paddingX of [0, 16, 24]) {
        const { cols } = computeTerminalFit(width, 600, paddingX, 12, CELL_W, CELL_H);
        expect(cols * CELL_W).toBeLessThanOrEqual(Math.max(0, width - paddingX) + 1e-9);
        expect(cols).toBeGreaterThanOrEqual(1);
      }
    }
  });

  it("极小/伪尺寸：至少 1 列 1 行，不产出 0/NaN", () => {
    expect(computeTerminalFit(5, 5, 16, 12, CELL_W, CELL_H)).toEqual({ cols: 1, rows: 1 });
    expect(computeTerminalFit(0, 0, 16, 12, CELL_W, CELL_H)).toEqual({ cols: 1, rows: 1 });
    expect(computeTerminalFit(-10, -10, 16, 12, CELL_W, CELL_H)).toEqual({ cols: 1, rows: 1 });
    expect(computeTerminalFit(Number.NaN, Number.NaN, 0, 0, CELL_W, CELL_H)).toEqual({ cols: 1, rows: 1 });
  });

  it("cell 尺寸非法按 1px 处理，行列受 1000 上限约束", () => {
    const fit = computeTerminalFit(5000, 5000, 0, 0, 0, Number.NaN);
    expect(fit).toEqual({ cols: MAX_TERMINAL_DIMENSION, rows: MAX_TERMINAL_DIMENSION });
    const negative = computeTerminalFit(100, 100, 0, 0, -8, -17);
    expect(negative.cols).toBe(100);
    expect(negative.rows).toBe(100);
  });

  it("高度同样扣 padding；padding 大于可用尺寸时退化到 1 行", () => {
    const fit = computeTerminalFit(800, 100, 0, 40, CELL_W, CELL_H);
    expect(fit.rows).toBe(Math.floor((100 - 40) / CELL_H));
    expect(computeTerminalFit(800, 30, 0, 40, CELL_W, CELL_H).rows).toBe(1);
  });
});
